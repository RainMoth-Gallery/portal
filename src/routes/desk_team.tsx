/** @jsxImportSource hono/jsx */
// The front desk with a team on shift: desk home, Start/Join, Leave/Hand over/Close,
// and per-person messages and must-read guides.
import type { Context, Hono } from 'hono';
import type { AppEnv, Person } from '../env';
import { render, form, msg, withMsg } from '../lib/page';
import { TabletShell, Flash, Tip, Steps, MoneyInput, Done, Pill, PinPad } from '../views/ui';
import { hashPin, verifyPin } from '../lib/crypto';
import { getPerson } from '../lib/auth';
import { buildRoster, currentSlot } from '../lib/roster';
import { today, nowParts, prettyDate, prettyTime, prettyStamp, isoIn } from '../lib/time';
import { toCents, money } from '../lib/money';
import { tinBalance, addCash, eftposSince, cashSalesSince, recordCount, tinHasHistory } from '../lib/cash';
import { audit } from '../lib/audit';
import { sendEmail, sendTemplate, recipientsFor } from '../lib/email';
import { tipHidden } from './auth';
import { ContactsList } from './contacts';
import { MessageList, postMessage, editMessage, deleteMessage, markDone, unreadMessages, mustReadCount, guidesFor, guideBody, ackGuide } from './shared';

type C = Context<AppEnv>;
type Log = { id: number; date: string; slot: string | null; person_id: number; device_id: number; started_at: string; ended_at: string | null; joined_as: string; cash_counted_cents: number | null; cash_expected_cents: number | null; eftpos_slip_cents: number | null; eftpos_expected_cents: number | null; diff_note: string | null; checklist_open: string | null; float_counted_cents: number | null };

const first = (p: { name: string }) => p.name.split(' ')[0];

/** Simple line icons for the desk tiles (drawn in the tile's text colour). */
const ICONS: Record<string, string> = {
  dollar: 'M12 2v20M17 6.5c-1-1.6-2.8-2.5-5-2.5-3 0-5 1.6-5 4s2 3.3 5 4 5 1.7 5 4.2-2.2 4-5 4c-2.4 0-4.3-1-5.3-2.7',
  smile: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zM8 14.5c1 1.4 2.4 2 4 2s3-.6 4-2M9 9.5h.01M15 9.5h.01',
  plus: 'M12 4v16M4 12h16',
  home: 'M3 11l9-8 9 8M5 9.5V21h5v-6h4v6h5V9.5',
  lock: 'M6 11h12v10H6zM8.5 11V7.5a3.5 3.5 0 0 1 7 0V11',
  mail: 'M3 5h18v14H3zM3 6l9 7 9-7',
  help: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zM9.2 9a3 3 0 0 1 5.8 1c0 2-3 2.6-3 4.5M12 17.5h.01',
};
const Icon = ({ name }: { name: string }) => (
  <svg class="tile-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d={ICONS[name]} /></svg>
);


// ---------- Volunteer tablet PINs ----------
const PIN_TRIES = 5;
const PIN_LOCK_MINUTES = 15;

async function pinRow(c: C, personId: number) {
  return c.env.DB.prepare('SELECT pin_hash, pin_fails, pin_locked_until FROM people WHERE id = ?').bind(personId).first<{ pin_hash: string | null; pin_fails: number; pin_locked_until: string | null }>();
}

const lockedMsg = (p: Person) => `Too many wrong tries. ${first(p)}'s PIN is locked for ${PIN_LOCK_MINUTES} minutes. A committee member can clear it on ${first(p)}'s page under People.`;

function newPinProblem(pin?: string, pin2?: string): string | null {
  if (!/^\d{4}$/.test(pin ?? '')) return 'The PIN must be exactly 4 numbers.';
  if (pin !== pin2) return 'The two PINs don’t match. Please type them again.';
  if (/^(\d)\1{3}$/.test(pin!) || ['1234', '4321', '0123', '9876'].includes(pin!)) return 'That PIN is too easy to guess. Please choose another.';
  return null;
}

async function savePin(c: C, personId: number, pin: string, action: string) {
  await c.env.DB.prepare('UPDATE people SET pin_hash = ?, pin_fails = 0, pin_locked_until = NULL WHERE id = ?').bind(await hashPin(pin), personId).run();
  await audit(c.env.DB, { personId, deviceId: c.get('device')?.id, action, entity: 'person', entityId: personId });
}

/** Check a person's own PIN. 5 wrong tries locks that person's PIN for 15 minutes. */
async function checkOwnPin(c: C, person: Person, pin: string): Promise<'ok' | string> {
  const db = c.env.DB;
  const row = await pinRow(c, person.id);
  if (!row?.pin_hash) return 'No PIN is set yet.';
  const nowIso = new Date().toISOString().replace('T', ' ').slice(0, 19);
  if (row.pin_locked_until && row.pin_locked_until > nowIso) return lockedMsg(person);
  if (c.get('demo') ? /^\d{4}$/.test(pin) : await verifyPin(pin, row.pin_hash)) {
    if (row.pin_fails) await db.prepare('UPDATE people SET pin_fails = 0, pin_locked_until = NULL WHERE id = ?').bind(person.id).run();
    return 'ok';
  }
  const fails = (row.pin_fails ?? 0) + 1;
  const lock = fails >= PIN_TRIES;
  await db.prepare('UPDATE people SET pin_fails = ?, pin_locked_until = ? WHERE id = ?').bind(lock ? 0 : fails, lock ? isoIn(PIN_LOCK_MINUTES) : null, person.id).run();
  await audit(db, { personId: person.id, deviceId: c.get('device')?.id, action: 'pin.fail', entity: 'person', entityId: person.id });
  return lock ? lockedMsg(person) : `That PIN isn’t right. ${PIN_TRIES - fails} ${PIN_TRIES - fails === 1 ? 'try' : 'tries'} left.`;
}

const pinFields = { type: 'password', inputmode: 'numeric', pattern: '[0-9]{4}', maxlength: 4, required: true, autocomplete: 'off', 'data-bwignore': 'true', 'data-1p-ignore': true, 'data-lpignore': 'true', style: 'font-size:28px;letter-spacing:8px;text-align:center;max-width:220px' } as const;

/** The page straight after choosing a name: enter your PIN, or set one if you don't have one yet. */
async function pinStep(c: C, person: Person, slot: string, error?: string) {
  const row = await pinRow(c, person.id);
  const back = <a class="btn-link center" href="/desk/who">Not {first(person)}? Go back</a>;
  if (!row?.pin_hash) {
    return render(c, 'Set your PIN', (
      <TabletShell title="Set your PIN" right={person.name}>
        <div class="tablet-center"><div class="stack-lg" style="width:min(560px,100%)">
          <div class="stack">
            <h1 style="font-size:34px">{first(person)}, choose a 4-number PIN</h1>
            <p style="font-size:19px">You'll enter it each time you start or join a shift on this tablet. Keep it to yourself.</p>
          </div>
          <Flash msg={error ?? null} kind="warn" />
          <form method="post" action="/desk/who/set" class="stack">
            <input type="hidden" name="person" value={person.id} /><input type="hidden" name="slot" value={slot} />
            <label class="field" style="font-size:20px">New PIN<input name="pin" {...pinFields} /></label>
            <label class="field" style="font-size:20px">Type it again<input name="pin2" {...pinFields} /></label>
            <button class="btn btn-primary btn-big">Save PIN and continue</button>
          </form>
          {back}
        </div></div>
      </TabletShell>
    ));
  }
  return render(c, 'Your PIN', (
    <TabletShell title="Your PIN" right={person.name}>
      <PinPad action="/desk/who/pin" title={`${first(person)}, enter your PIN`} sub="Your own 4-number tablet PIN." error={error ?? null} demo={c.get('demo')} hidden={{ person: person.id, slot }}>
        <div class="stack" style="margin-top:20px">
          <form method="post" action="/desk/who/change"><input type="hidden" name="person" value={person.id} /><input type="hidden" name="slot" value={slot} /><button class="btn">Change my PIN</button></form>
          <p class="small muted">Forgotten it? A committee member can clear it on your page under People, then you choose a new one here.</p>
          {back}
        </div>
      </PinPad>
    </TabletShell>
  ));
}

function changePinPage(c: C, person: Person, slot: string, error?: string) {
  return render(c, 'Change my PIN', (
    <TabletShell title="Change my PIN" right={person.name}>
      <div class="tablet-center"><div class="stack-lg" style="width:min(560px,100%)">
        <h1 style="font-size:34px">Change {first(person)}'s PIN</h1>
        <Flash msg={error ?? null} kind="warn" />
        <form method="post" action="/desk/who/change" class="stack">
          <input type="hidden" name="person" value={person.id} /><input type="hidden" name="slot" value={slot} />
          <label class="field" style="font-size:20px">Current PIN<input name="current" {...pinFields} /></label>
          <label class="field" style="font-size:20px">New PIN<input name="pin" {...pinFields} /></label>
          <label class="field" style="font-size:20px">Type the new PIN again<input name="pin2" {...pinFields} /></label>
          <button class="btn btn-primary btn-big">Save PIN and continue</button>
        </form>
        <a class="btn-link center" href="/desk/who">Cancel</a>
      </div></div>
    </TabletShell>
  ));
}

/** Sales and Visitors need someone on shift, so every sale and visitor is recorded against a shift. */
export const requireShift = async (c: C, next: () => Promise<void>) => {
  if (!c.get('onShift').length) return c.redirect(withMsg('/desk/who', 'Start or join the shift first. Sales and Visitors appear once someone is on shift.'));
  // The opening checklist must be finished before the desk is used.
  if (await unfinishedOpening(c)) return c.redirect('/desk');
  await next();
};

/** Someone tapped Start but hasn't finished the opening checklist on this tablet. Returns where they got to. */
export async function unfinishedOpening(c: C): Promise<{ logId: number; name: string; next: number; total: number } | null> {
  const dev = c.get('device');
  if (!dev) return null;
  const total = c.get('settings').checklists.open.length;
  const rows = (await c.env.DB.prepare(`SELECT l.id, l.checklist_open, p.name FROM shift_logs l JOIN people p ON p.id = l.person_id WHERE l.device_id = ? AND l.ended_at IS NULL AND l.joined_as = 'open' ORDER BY l.id DESC`).bind(dev.id).all<{ id: number; checklist_open: string | null; name: string }>()).results ?? [];
  for (const r of rows) {
    const done = JSON.parse(r.checklist_open ?? '[]') as number[];
    let next = 1;
    while (next <= total && done.includes(next)) next++;
    if (next <= total) return { logId: r.id, name: r.name, next, total };
  }
  return null;
}

/** "On shift: Joan, Peter" for the top bar. */
export const teamLabel = (c: C) => {
  const team = c.get('onShift');
  return team.length ? <>On shift: <b style="font-weight:600">{team.map(first).join(', ')}</b></> : <>Nobody on shift</>;
};

async function openLog(c: C, logId: number): Promise<Log | null> {
  return c.env.DB.prepare('SELECT * FROM shift_logs WHERE id = ? AND device_id = ? AND ended_at IS NULL').bind(logId, c.get('device')!.id).first<Log>();
}

async function openLogFor(c: C, personId: number): Promise<Log | null> {
  return c.env.DB.prepare('SELECT * FROM shift_logs WHERE person_id = ? AND device_id = ? AND ended_at IS NULL ORDER BY id DESC LIMIT 1').bind(personId, c.get('device')!.id).first<Log>();
}

/**
 * Is the gallery open today? Yes if someone has done the opening checklist since the last Close,
 * or if anyone is on shift right now. Also returns when it opened (for the day's card machine total).
 */
export async function galleryState(c: C): Promise<{ open: boolean; openedAt: string | null }> {
  const db = c.env.DB;
  const date = today(c.get('settings').gallery.timezone);
  const o = await db.prepare(`SELECT MAX(started_at) AS t FROM shift_logs WHERE date = ? AND joined_as = 'open' AND COALESCE(end_kind, '') != 'cancelled'`).bind(date).first<{ t: string | null }>();
  const cl = await db.prepare(`SELECT MAX(ended_at) AS t FROM shift_logs WHERE date = ? AND end_kind = 'close'`).bind(date).first<{ t: string | null }>();
  const opened = !!o?.t && (!cl?.t || o.t > cl.t);
  const anyone = c.get('onShift').length > 0;
  let openedAt = opened ? o!.t : null;
  if (!openedAt && anyone) {
    const e = await db.prepare(`SELECT MIN(started_at) AS t FROM shift_logs WHERE device_id = ? AND ended_at IS NULL`).bind(c.get('device')!.id).first<{ t: string | null }>();
    openedAt = e?.t ?? null;
  }
  return { open: opened || anyone, openedAt };
}

async function newLog(c: C, personId: number, joinedAs: 'open' | 'join' | 'handover', slot?: string | null): Promise<number> {
  const s = c.get('settings');
  const n = nowParts(s.gallery.timezone);
  const sl = slot || currentSlot(s, n.date, n.minutes)?.id || null;
  const r = await c.env.DB.prepare(`INSERT INTO shift_logs (date, slot, person_id, device_id, started_at, joined_as) VALUES (?, ?, ?, ?, datetime('now'), ?)`).bind(n.date, sl, personId, c.get('device')!.id, joinedAs).run();
  await audit(c.env.DB, { personId, deviceId: c.get('device')!.id, action: `shift.${joinedAs}`, entity: 'shift_log', entityId: r.meta.last_row_id, after: { date: n.date, slot: sl } });
  return Number(r.meta.last_row_id);
}

async function openNotes(c: C) {
  return (await c.env.DB.prepare(`SELECT m.id, p.name, m.body, m.created_at FROM messages m JOIN people p ON p.id = m.author_id WHERE m.audience IN ('shift','volunteers') AND m.deleted_at IS NULL AND m.done_at IS NULL ORDER BY m.created_at DESC LIMIT 8`).all<{ id: number; name: string; body: string; created_at: string }>()).results ?? [];
}
async function markRead(c: C, ids: number[], personId: number) {
  for (const id of ids) await c.env.DB.prepare('INSERT OR IGNORE INTO message_reads (message_id, person_id) VALUES (?, ?)').bind(id, personId).run();
}

/** A count of the tin by one person (start, leave or hand over). Emails the treasurer if it's well out. */
async function countTin(c: C, person: Person, counted: number, when: string): Promise<number> {
  const s = c.get('settings');
  const hadHistory = await tinHasHistory(c.env.DB);
  const diff = await recordCount(c.env.DB, { counted, note: `${when} count by ${person.name}`, personId: person.id, deviceId: c.get('device')!.id });
  if (hadHistory && Math.abs(diff) > s.money.cash_difference_flag_cents) {
    await sendEmail(c.env, s, await recipientsFor(c.env.DB, s.alerts.banking), `Cash tin different: ${when.toLowerCase()} count by ${person.name}`,
      `${person.name} counted ${money(counted)} (${when.toLowerCase()}). The portal expected ${money(counted - diff)}: ${diff > 0 ? 'more' : 'less'} by ${money(Math.abs(diff))}. The tin total has been updated to what was counted.`);
  }
  return diff;
}

async function flagCommittee(c: C, person: Person, note: string) {
  const s = c.get('settings');
  await c.env.DB.prepare(`INSERT INTO messages (audience, body, author_id) VALUES ('committee', ?, ?)`).bind(note, person.id).run();
  await sendTemplate(c.env, s, await recipientsFor(c.env.DB, s.alerts.committee_messages), 'committee_flag', { name: person.name, body: note });
}

const NameButtons = ({ people, name, selected, multi = false }: { people: Person[]; name: string; selected?: number | null; multi?: boolean }) => (
  <div class="choices" style={`grid-template-columns:repeat(${Math.min(4, Math.max(1, people.length))},minmax(0,1fr))`}>
    {people.map((p) => (
      <label class="choice"><input type={multi ? 'checkbox' : 'radio'} name={name} value={p.id} checked={selected === p.id} required={!multi} /><span>{p.name}</span></label>
    ))}
  </div>
);

/** Optional cash tin count used by Leave and Hand over. */
const OptionalCount = ({ expected }: { expected: number }) => (
  <details class="card stack">
    <summary style="min-height:44px;display:flex;align-items:center;font-weight:500">Count the cash tin before I go (optional)</summary>
    <div class="stack" style="margin-top:10px">
      <p class="small">It should have about <b>{money(expected)}</b>. Your count is recorded under your name, so you're clear of anything that happens after you leave.</p>
      <MoneyInput name="cash" label="Cash I counted" />
    </div>
  </details>
);

export function teamRoutes(desk: Hono<AppEnv>) {
  // ---------- Desk home ----------
  desk.get('/', async (c) => {
    // Opening not finished: the only thing to do is finish it (or cancel starting).
    const unfinished = await unfinishedOpening(c);
    if (unfinished) {
      return render(c, 'Finish opening up', (
        <TabletShell title="Desk home" home={false} right={teamLabel(c)}>
          <div class="tablet-center"><div class="stack-lg" style="width:min(640px,100%)">
            <h1 style="font-size:34px">The gallery isn't open yet</h1>
            <p style="font-size:20px">{first({ name: unfinished.name })} started opening up but hasn't finished the checklist ({unfinished.next - 1} of {unfinished.total} steps done). Sales and visitors can be recorded once it's finished.</p>
            <a class="big-tile olive who-tile" href={`/desk/start?log=${unfinished.logId}&step=${unfinished.next}`}><b>Finish opening up</b><small>Carry on from step {unfinished.next}</small><span class="tile-cta" aria-hidden="true">Press here to continue</span></a>
            <form method="post" action={`/desk/start/cancel?log=${unfinished.logId}`}><button class="btn btn-big" style="width:100%">Cancel. {first({ name: unfinished.name })} isn't opening up after all</button></form>
          </div></div>
        </TabletShell>
      ));
    }
    const s = c.get('settings');
    const db = c.env.DB;
    const date = today(s.gallery.timezone);
    const [day] = await buildRoster(db, s, date, date);
    const team = c.get('onShift');
    const state = await galleryState(c);
    const unread = (await Promise.all(team.map(async (p) => ({ p, n: await unreadMessages(db, p.id) })))).filter((x) => x.n > 0);
    const must = (await Promise.all(team.map(async (p) => ({ p, n: await mustReadCount(db, p.id) })))).filter((x) => x.n > 0);
    // A sale left unfinished on this tablet (kept for later)
    const draft = await db.prepare('SELECT lines FROM sale_drafts WHERE device_id = ?').bind(c.get('device')!.id).first<{ lines: string }>();
    const pending = (() => { try { const v = JSON.parse(draft?.lines ?? '{}'); const lines = Array.isArray(v) ? v : v.lines ?? []; return lines.length ? lines.reduce((t: number, l: any) => t + l.priceCents * l.qty, 0) - (v.voucher?.cents ?? 0) : null; } catch { return null; } })();
    const logs = team.length ? (await db.prepare(`SELECT person_id, started_at FROM shift_logs WHERE device_id = ? AND ended_at IS NULL`).bind(c.get('device')!.id).all<{ person_id: number; started_at: string }>()).results ?? [] : [];
    return render(c, 'Desk home', (
      <TabletShell title="Desk home" home={false} right={<><span class="dot" aria-hidden="true" /> All saved</>}>
        <div class="tablet-body">
          <main class="tablet-main desk-home">
            <h1 class="sr-only">Desk home</h1>
            <Flash msg={msg(c)} />
            {team.length && pending != null ? <a class="notice notice-warn row" href="/desk/sales" style="text-decoration:none;justify-content:space-between"><span>A sale is waiting to be finished: <b>{money(pending)}</b></span><b>Open it</b></a> : null}
            {team.length ? (
              <div class="grid2 home-row1">
                <a class="big-tile olive" href="/desk/sales"><Icon name="dollar" /><span><b>Sales</b><small>Item number or quick buttons · cash, EFTPOS or voucher</small></span></a>
                <a class="big-tile mustard" href="/desk/visitors"><Icon name="smile" /><span><b>Visitors</b><small>Tap for every group that comes in</small></span></a>
              </div>
            ) : null}
            <div class={`grid3 home-row2${team.length ? '' : ' alone'}`} style={`--cols:${team.length ? 4 : 2}`}>
              {state.open
                ? <a class="big-tile" href="/desk/who"><Icon name="plus" /><span><b>Join shift</b><small>The gallery is open. Add yourself</small></span></a>
                : <a class="big-tile olive" href="/desk/who"><Icon name="home" /><span><b>Start shift</b><small>Handover notes and opening up</small></span><span class="tile-cta" aria-hidden="true">Press here to start</span></a>}
              {team.length ? <a class="big-tile" href="/desk/end"><Icon name="lock" /><span><b>End shift</b><small>Leave, hand over or close</small></span></a> : null}
              {team.length ? <a class="big-tile" href="/desk/messages"><Icon name="mail" /><span><b>Messages</b><small>{unread.length ? unread.map((x) => `${first(x.p)} ${x.n}`).join(' · ') + ' new' : 'Shift notes and committee'}</small></span></a> : null}
              <a class="big-tile" href="/desk/guides"><Icon name="help" /><span><b>How do I…?</b><small>{must.length ? must.map((x) => `${first(x.p)}: ${x.n} must‑read`).join(' · ') : 'Guides'}</small></span>{team.length ? null : <span class="tile-cta" aria-hidden="true">Press here for guides</span>}</a>
            </div>
            {team.length ? (
              <nav class="grid3 home-tasks" aria-label="More tasks">
                <a class="btn" href="/desk/collections">Collections</a>
                <a class="btn" href="/desk/workshops">Workshops</a>
                <a class="btn btn-primary" href="/desk/report">Report a problem</a>
                <a class="btn" href="/desk/petty-cash">Petty cash</a>
                <a class="btn" href="/desk/mailing-list">Friends of the Rain Moth</a>
              </nav>
            ) : null}
            <Tip id="desk-start" title="Tap Start or Join when you arrive" text="Everyone on shift taps their name, so your hours count. The first person in does the opening checklist; anyone after that just joins." hidden={tipHidden(c, 'desk-start')} back="/desk" />
          </main>
          <aside class="tablet-aside">
            <div><span class="muted">Today</span><h2 style="font-size:24px;font-weight:600">{prettyDate(date, true)}</h2></div>
            <span class="eyebrow" style="color:var(--olive)">On shift now</span>
            {team.length === 0 ? <p class="aside-line" style="padding:0">Nobody yet.</p> : team.map((p) => {
              const l = logs.find((x) => x.person_id === p.id);
              return <div class="cart-line aside-line"><b>{p.name}</b><span class="muted">since {l ? prettyStamp(l.started_at, s.gallery.timezone).replace(/^\w+, \d+ \w+, /, '') : ''}</span></div>;
            })}
            {day?.whatsOn.length ? <><span class="eyebrow" style="color:var(--olive)">What's on today</span>{day.whatsOn.map((t) => <div class="whats-on">{t}</div>)}</> : null}
            <span class="eyebrow" style="color:var(--olive)">Rostered today</span>
            {day?.closed ? <div class="notice notice-info">Gallery closed{day.closureReason ? `: ${day.closureReason}` : ''}</div> : null}
            {(day?.slots ?? []).map((x) => (
              <div class="cart-line aside-line"><span>{x.people.map((p) => first(p)).join(', ') || 'Nobody yet'}</span><span class="muted">{prettyTime(x.start)} – {prettyTime(x.end)}</span></div>
            ))}
            <div class="grow" />
            <a class="btn" href="/desk/contacts">Contacts</a>
            <a class="btn" href="/desk/committee-tasks"><span aria-hidden="true">🔒︎</span> Committee &amp; treasurer</a>
          </aside>
        </div>
      </TabletShell>
    ));
  });

  // ---------- Contacts and committee tasks ----------
  desk.get('/contacts', (c) => render(c, 'Contacts', (
    <TabletShell title="Contacts" right={teamLabel(c)}>
      <div class="tablet-main" style="max-width:900px;margin:0 auto;width:100%"><ContactsList c={c} base="/desk/contacts" tablet /></div>
    </TabletShell>
  )));

  desk.get('/committee-tasks', (c) => render(c, 'Committee & treasurer', (
    <TabletShell title="Committee & treasurer" right={teamLabel(c)}>
      <div class="tablet-center"><div class="stack" style="width:min(720px,100%)">
        <h1>Committee and treasurer</h1>
        <p class="muted">Each of these asks for your PIN.</p>
        <a class="big-tile" href="/desk/dropoff" style="min-height:110px"><b>Artist drop-off</b><small>Committee. Record artwork an artist has brought in</small></a>
        <a class="big-tile" href="/desk/fix-sale" style="min-height:110px"><b>Fix a sale</b><small>Committee. Refund or correct a sale</small></a>
        <a class="big-tile" href="/desk/banking" style="min-height:110px"><b>Cash for banking</b><small>Treasurer. Take cash out of the tin to bank it</small></a>
        <a class="btn-link center" href="/desk">Back to desk home</a>
      </div></div>
    </TabletShell>
  )));

  // ---------- Start or Join ----------
  desk.get('/who', async (c) => {
    const s = c.get('settings');
    const db = c.env.DB;
    const date = today(s.gallery.timezone);
    const state = await galleryState(c);
    const [day] = await buildRoster(db, s, date, date);
    const team = c.get('onShift');
    const onIds = new Set(team.map((p) => p.id));
    const rostered = (day?.slots ?? []).flatMap((x) => x.people.map((p) => ({ ...p, slot: x }))).filter((r, i, a) => a.findIndex((z) => z.id === r.id) === i);
    const waiting = rostered.filter((r) => !onIds.has(r.id)); // rostered today and not yet on shift
    const all = (await db.prepare('SELECT id, name FROM people WHERE active = 1 ORDER BY name').all<{ id: number; name: string }>()).results ?? [];
    const others = all.filter((p) => !onIds.has(p.id) && !waiting.some((w) => w.id === p.id));
    const joining = state.open;
    const action = joining ? 'Join the shift' : 'Start my shift';

    // One column, read top to bottom: the question, then the names, then (only if needed) everyone else.
    const heading = waiting.length === 1 ? `Are you ${first(waiting[0])}?` : 'Who are you?';
    const sub = joining
      ? 'The gallery is already open, so there is no checklist.'
      : waiting.length
        ? 'Next you will be walked through opening the gallery.'
        : day?.closed
          ? `The gallery is meant to be closed today${day.closureReason ? ` (${day.closureReason})` : ''}. Choose your name to open it anyway.`
          : 'Nobody is rostered today. Choose your name to open the gallery.';
    return render(c, joining ? 'Join shift' : 'Start shift', (
      <TabletShell title={joining ? 'Join shift' : 'Start shift'} right={prettyDate(date, true)}>
        <div class="tablet-center"><div class="stack-lg" style="width:min(680px,100%)">
          <div class="stack">
            <h1 style="font-size:36px">{heading}</h1>
            <p style="font-size:20px">{sub}</p>
            {team.length ? <p class="muted">Already on shift: {team.map((p) => p.name).join(', ')}</p> : null}
          </div>
          <Flash msg={msg(c)} kind="info" />
          {waiting.map((r) => (
            <form method="post" action="/desk/who"><input type="hidden" name="person" value={r.id} /><input type="hidden" name="slot" value={r.slot.slot} />
              <button class="big-tile olive who-tile"><b>{waiting.length === 1 ? `Yes, I'm ${first(r)}` : r.name}</b><small>Rostered {prettyTime(r.slot.start)} to {prettyTime(r.slot.end)}</small><span class="tile-cta" aria-hidden="true">{action}</span></button>
            </form>
          ))}
          {others.length ? (
            <form method="post" action="/desk/who" class={waiting.length ? 'panel stack' : 'stack'}>
              <label class="field" style="font-size:20px">{waiting.length ? (waiting.length === 1 ? 'No, I’m someone else' : 'Someone else? Choose your name') : 'Your name'}
                <select name="person" required style="min-height:64px;font-size:20px"><option value="">Choose your name</option>{others.map((p) => <option value={p.id}>{p.name}</option>)}</select>
              </label>
              <button class={`btn btn-big ${waiting.length ? '' : 'btn-primary'}`}>{action}</button>
            </form>
          ) : null}
          <a class="btn-link center" href="/desk">Cancel</a>
        </div></div>
      </TabletShell>
    ));
  });

  // After choosing their name, each volunteer enters their own 4-digit tablet PIN.
  // No PIN yet: they set one here. "Change my PIN" is on the same page.
  desk.post('/who', async (c) => {
    const f = await form(c);
    const person = await getPerson(c.env.DB, Number(f.person));
    if (!person?.active) return c.redirect('/desk/who');
    if (await openLogFor(c, person.id)) return c.redirect(withMsg('/desk', `${first(person)}, you're already on shift.`));
    return pinStep(c, person, f.slot ?? '');
  });

  desk.post('/who/pin', async (c) => {
    const f = await form(c);
    const person = await getPerson(c.env.DB, Number(f.person));
    if (!person?.active) return c.redirect('/desk/who');
    const check = await checkOwnPin(c, person, f.pin ?? '');
    if (check !== 'ok') return pinStep(c, person, f.slot ?? '', check);
    return beginShift(c, person, f.slot);
  });

  desk.post('/who/set', async (c) => {
    const f = await form(c);
    const person = await getPerson(c.env.DB, Number(f.person));
    if (!person?.active) return c.redirect('/desk/who');
    const row = await pinRow(c, person.id);
    if (row?.pin_hash) return pinStep(c, person, f.slot ?? '');
    const bad = newPinProblem(f.pin, f.pin2);
    if (bad) return pinStep(c, person, f.slot ?? '', bad);
    await savePin(c, person.id, f.pin!, 'person.pin_set');
    return beginShift(c, person, f.slot);
  });

  desk.post('/who/change', async (c) => {
    const f = await form(c);
    const person = await getPerson(c.env.DB, Number(f.person));
    if (!person?.active) return c.redirect('/desk/who');
    if (!f.current) return changePinPage(c, person, f.slot ?? '');
    const check = await checkOwnPin(c, person, f.current);
    if (check !== 'ok') return changePinPage(c, person, f.slot ?? '', check === 'locked' ? lockedMsg(person) : 'Your current PIN isn’t right.');
    const bad = newPinProblem(f.pin, f.pin2);
    if (bad) return changePinPage(c, person, f.slot ?? '', bad);
    await savePin(c, person.id, f.pin!, 'person.pin_change');
    return beginShift(c, person, f.slot);
  });

  /** Start or join the shift once the PIN is checked. */
  const beginShift = async (c: C, person: Person, slot: string | undefined) => {
    if (await openLogFor(c, person.id)) return c.redirect(withMsg('/desk', `${first(person)}, you're already on shift.`));
    const state = await galleryState(c);
    if (state.open) {
      const id = await newLog(c, person.id, 'join', slot);
      return c.redirect(`/desk/joined?log=${id}`);
    }
    const id = await newLog(c, person.id, 'open', slot);
    return c.redirect(`/desk/start?log=${id}&step=1`);
  };

  // Joined: show the handover notes and mark them read for this person
  desk.get('/joined', async (c) => {
    const s = c.get('settings');
    const log = await openLog(c, Number(c.req.query('log')));
    if (!log) return c.redirect('/desk');
    const p = (await getPerson(c.env.DB, log.person_id))!;
    const notes = await openNotes(c);
    await markRead(c, notes.map((n) => n.id), p.id);
    return render(c, 'Joined', (
      <TabletShell title="Join shift" right={teamLabel(c)}>
        <div class="tablet-center"><div class="stack" style="width:min(640px,100%)">
          <h1>Welcome, {first(p)}</h1>
          <p class="muted">You're on shift. Here's what the last shift left for you:</p>
          {notes.length ? notes.map((n) => <div class="panel"><small class="muted">{n.name} · {prettyStamp(n.created_at, s.gallery.timezone)}</small><p style="white-space:pre-line">{n.body}</p></div>) : <p class="muted">No notes waiting.</p>}
          <a class="btn btn-primary btn-big" href="/desk">Go to desk home</a>
        </div></div>
      </TabletShell>
    ));
  });

  // ---------- Opening checklist (first person in) ----------
  desk.get('/start', async (c) => {
    const s = c.get('settings');
    const log = await openLog(c, Number(c.req.query('log')));
    if (!log) return c.redirect('/desk/who');
    const p = (await getPerson(c.env.DB, log.person_id))!;
    const steps = s.checklists.open;
    const total = steps.length;
    const step = Math.min(Math.max(1, Number(c.req.query('step') ?? 1)), total + 1);
    const q = `log=${log.id}`;
    if (step > total) {
      return render(c, 'Gallery open', <TabletShell title="Start shift" right={teamLabel(c)}><Done title="The gallery is open" text={`Have a lovely shift, ${first(p)}.`}><a class="btn btn-primary btn-big" href="/desk">Back to desk home</a></Done></TabletShell>);
    }
    const st = steps[step - 1];
    const notes = step === 1 ? await openNotes(c) : [];
    if (step === 1) await markRead(c, notes.map((n) => n.id), p.id);
    const balance = await tinBalance(c.env.DB);
    const firstCount = !(await tinHasHistory(c.env.DB));
    return render(c, 'Start shift', (
      <TabletShell title={`Step ${step} of ${total}`} right={teamLabel(c)}>
        <div class="tablet-center"><div>
          <Steps total={total} at={step} />
          <h1>{st.title}</h1>
          <p style="font-size:18px">{st.text}</p>
          {st.photo ? <img src={st.photo} alt="" style="border-radius:12px;max-height:280px;object-fit:cover" /> : null}
          {step === 1 ? (notes.length ? notes.map((n) => <div class="panel"><small class="muted">{n.name} · {prettyStamp(n.created_at, s.gallery.timezone)}</small><p style="white-space:pre-line">{n.body}</p></div>) : <p class="muted">No notes from the last shift.</p>) : null}
          <form method="post" action={`/desk/start?${q}&step=${step}`} class="stack">
            {st.ask === 'float' ? <MoneyInput name="float" label="Cash counted in the tin" required hint={firstCount ? 'This is the first count. Just write what is in the tin. The portal starts from this.' : `Should be about ${money(balance)}. Doesn't match? Just write what you counted.`} /> : null}
            <button class="btn btn-primary btn-big">{step === 1 ? 'Got it' : step === total ? 'Done, we’re open' : 'Done, next'}</button>
            {step > 1 ? <a class="btn-link center" href={`/desk/start?${q}&step=${step - 1}`}>Previous step</a> : null}
          </form>
        </div></div>
      </TabletShell>
    ));
  });

  // Tapped Start by mistake: take them off the shift (nothing else has happened yet).
  desk.post('/start/cancel', async (c) => {
    const log = await openLog(c, Number(c.req.query('log')));
    if (log && log.joined_as === 'open') {
      await c.env.DB.prepare(`UPDATE shift_logs SET ended_at = datetime('now'), end_kind = 'cancelled' WHERE id = ?`).bind(log.id).run();
      await audit(c.env.DB, { personId: log.person_id, deviceId: c.get('device')!.id, action: 'shift.start_cancelled', entity: 'shift_log', entityId: log.id });
    }
    return c.redirect('/desk');
  });

  desk.post('/start', async (c) => {
    const s = c.get('settings');
    const f = await form(c);
    const step = Number(c.req.query('step') ?? 1);
    const log = await openLog(c, Number(c.req.query('log')));
    if (!log) return c.redirect('/desk');
    const done = JSON.parse(log.checklist_open ?? '[]') as number[];
    if (!done.includes(step)) done.push(step);
    const fl = toCents(f.float);
    await c.env.DB.prepare('UPDATE shift_logs SET checklist_open = ?, float_counted_cents = COALESCE(?, float_counted_cents) WHERE id = ?').bind(JSON.stringify(done), fl, log.id).run();
    if (fl != null && fl >= 0) await countTin(c, (await getPerson(c.env.DB, log.person_id))!, fl, 'Start-of-shift');
    return c.redirect(`/desk/start?log=${log.id}&step=${Math.min(step + 1, s.checklists.open.length + 1)}`);
  });

  // ---------- End shift: who, then Leave / Hand over / Close ----------
  desk.get('/end', async (c) => {
    const team = c.get('onShift');
    if (!team.length) return c.redirect(withMsg('/desk', 'Nobody is on shift.'));
    const pick = Number(c.req.query('p') ?? (team.length === 1 ? team[0].id : 0));
    const person = team.find((x) => x.id === pick);
    if (!person) {
      return render(c, 'End shift', (
        <TabletShell title="End shift" right={teamLabel(c)}>
          <div class="tablet-center"><form method="get" class="stack" style="width:min(640px,100%)">
            <h1>Who's finishing?</h1>
            <NameButtons people={team} name="p" />
            <button class="btn btn-primary btn-big">Next</button>
          </form></div>
        </TabletShell>
      ));
    }
    const others = team.filter((x) => x.id !== person.id);
    return render(c, 'End shift', (
      <TabletShell title="End shift" right={teamLabel(c)}>
        <div class="tablet-center"><div class="stack" style="width:min(720px,100%)">
          <h1>{first(person)}, how are you finishing?</h1>
          {others.length ? (
            <a class="big-tile" href={`/desk/end/leave?p=${person.id}`}><b>Leave, others are staying</b><small>{others.map(first).join(', ')} {others.length === 1 ? 'is' : 'are'} carrying on. Just records your finish time. Optional cash count.</small></a>
          ) : null}
          <a class="big-tile mustard" href={`/desk/end/handover?p=${person.id}`}><b>Hand over to the next shift</b><small>Someone is taking over and the gallery stays open. Optional cash count and a note for them.</small></a>
          <a class="big-tile red" href={`/desk/close?p=${person.id}&step=1`}><b>Close the gallery</b><small>Cash count, card machine, notes and locking up.{others.length ? ` This also ends the shift for ${others.map(first).join(', ')}.` : ''}</small></a>
          {team.length > 1 ? <a class="btn-link center" href="/desk/end">Not {first(person)}? Choose someone else</a> : null}
        </div></div>
      </TabletShell>
    ));
  });

  // Leave (others stay)
  desk.get('/end/leave', async (c) => {
    const team = c.get('onShift');
    const person = team.find((x) => x.id === Number(c.req.query('p')));
    if (!person) return c.redirect('/desk/end');
    const expected = await tinBalance(c.env.DB);
    return render(c, 'Leave', (
      <TabletShell title="Leave the shift" right={teamLabel(c)}>
        <div class="tablet-center"><form method="post" class="stack" style="width:min(640px,100%)">
          <h1>Leaving, {first(person)}?</h1>
          <p class="muted">{team.filter((x) => x.id !== person.id).map(first).join(', ')} will carry on. Nothing else to do.</p>
          <OptionalCount expected={expected} />
          <label class="field">Note for the next shift (optional)<textarea name="note" rows={2} /></label>
          <label class="field">Anything the committee needs to know? (optional, emailed)<input name="committee_note" /></label>
          <button class="btn btn-primary btn-big">Leave the shift</button>
          <a class="btn-link center" href={`/desk/end?p=${person.id}`}>Back</a>
        </form></div>
      </TabletShell>
    ));
  });

  desk.post('/end/leave', async (c) => {
    const s = c.get('settings');
    const f = await form(c);
    const team = c.get('onShift');
    const person = team.find((x) => x.id === Number(c.req.query('p')));
    if (!person) return c.redirect('/desk/end');
    if (team.length < 2) return c.redirect(withMsg(`/desk/end?p=${person.id}`, 'You’re the only one on shift. Please hand over or close.'));
    const log = (await openLogFor(c, person.id))!;
    const counted = toCents(f.cash);
    let result = '';
    if (counted != null && counted >= 0) {
      const diff = await countTin(c, person, counted, 'Leaving');
      result = diff === 0 ? 'The cash tin matched.' : `You counted ${money(counted)}: ${money(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than expected. It's recorded under your name for the treasurer.`;
    }
    if (f.note) await c.env.DB.prepare(`INSERT INTO messages (audience, body, author_id) VALUES ('shift', ?, ?)`).bind(f.note, person.id).run();
    if (f.committee_note) await flagCommittee(c, person, f.committee_note);
    await c.env.DB.prepare(`UPDATE shift_logs SET ended_at = datetime('now'), end_kind = 'leave', cash_counted_cents = COALESCE(?, cash_counted_cents) WHERE id = ?`).bind(counted, log.id).run();
    await audit(c.env.DB, { personId: person.id, deviceId: c.get('device')!.id, action: 'shift.leave', entity: 'shift_log', entityId: log.id });
    return render(c, 'Thank you', <TabletShell title="Leave the shift"><Done title={`Thanks, ${first(person)}!`} text={result || 'Your finish time is recorded.'}><a class="btn btn-primary btn-big" href="/desk">Desk home</a></Done></TabletShell>);
  });

  // Hand over (shift change)
  desk.get('/end/handover', async (c) => {
    const team = c.get('onShift');
    const person = team.find((x) => x.id === Number(c.req.query('p')));
    if (!person) return c.redirect('/desk/end');
    const others = team.filter((x) => x.id !== person.id);
    const onIds = new Set(team.map((x) => x.id));
    const all = (await c.env.DB.prepare('SELECT id, name FROM people WHERE active = 1 ORDER BY name').all<{ id: number; name: string }>()).results ?? [];
    const expected = await tinBalance(c.env.DB);
    return render(c, 'Hand over', (
      <TabletShell title="Hand over" right={teamLabel(c)}>
        <div class="tablet-center"><form method="post" class="stack" style="width:min(680px,100%)">
          <h1>Handing over, {first(person)}</h1>
          <fieldset style="border:0;padding:0;margin:0" class="stack"><legend style="font-weight:500">Who's taking over?</legend>
            {others.length ? <NameButtons people={others} name="to" selected={others.length === 1 ? others[0].id : null} /> : null}
            <label class="field">{others.length ? 'Or someone just arriving' : 'Someone arriving'}<select name="arriving"><option value="">{others.length ? 'Nobody else' : 'Choose their name'}</option>{all.filter((p) => !onIds.has(p.id)).map((p) => <option value={p.id}>{p.name}</option>)}</select></label>
          </fieldset>
          <OptionalCount expected={expected} />
          <label class="field">Note for {others.length === 1 ? first(others[0]) : 'them'} (optional)<textarea name="note" rows={3} placeholder="e.g. Artist collecting a painting at 2pm" /></label>
          <label class="field">Anything the committee needs to know? (optional, emailed)<input name="committee_note" /></label>
          <button class="btn btn-primary btn-big">Hand over</button>
          <a class="btn-link center" href={`/desk/end?p=${person.id}`}>Back</a>
        </form></div>
      </TabletShell>
    ));
  });

  desk.post('/end/handover', async (c) => {
    const s = c.get('settings');
    const f = await form(c);
    const team = c.get('onShift');
    const person = team.find((x) => x.id === Number(c.req.query('p')));
    if (!person) return c.redirect('/desk/end');
    let toId = Number(f.arriving) || Number(f.to) || 0;
    if (!toId || toId === person.id) return c.redirect(withMsg(`/desk/end/handover?p=${person.id}`, 'Choose who is taking over.'));
    const to = await getPerson(c.env.DB, toId);
    if (!to?.active) return c.redirect(`/desk/end/handover?p=${person.id}`);
    if (!(await openLogFor(c, to.id))) await newLog(c, to.id, 'handover');
    const counted = toCents(f.cash);
    let result = '';
    if (counted != null && counted >= 0) {
      const diff = await countTin(c, person, counted, 'Handover');
      result = diff === 0 ? 'The cash tin matched.' : `You counted ${money(counted)}: ${money(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than expected. Recorded under your name for the treasurer.`;
    }
    let noteId: number | null = null;
    if (f.note) noteId = Number((await c.env.DB.prepare(`INSERT INTO messages (audience, body, author_id) VALUES ('shift', ?, ?)`).bind(f.note, person.id).run()).meta.last_row_id);
    if (noteId) await markRead(c, [noteId], to.id); // they're reading it on this screen
    if (f.committee_note) await flagCommittee(c, person, f.committee_note);
    const log = (await openLogFor(c, person.id))!;
    await c.env.DB.prepare(`UPDATE shift_logs SET ended_at = datetime('now'), end_kind = 'handover', cash_counted_cents = COALESCE(?, cash_counted_cents) WHERE id = ?`).bind(counted, log.id).run();
    await audit(c.env.DB, { personId: person.id, deviceId: c.get('device')!.id, action: 'shift.handover', entity: 'shift_log', entityId: log.id, after: { to: to.id } });
    return render(c, 'Handed over', (
      <TabletShell title="Hand over">
        <Done title={`Handed over to ${first(to)}`} text={`Thanks, ${first(person)}! ${result}`}>
          {f.note ? <div class="panel" style="text-align:left"><small class="muted">Note from {first(person)}</small><p style="white-space:pre-line">{f.note}</p></div> : null}
          <a class="btn btn-primary btn-big" href="/desk">Desk home</a>
        </Done>
      </TabletShell>
    ));
  });

  // ---------- Close the gallery (last one out) ----------
  desk.get('/close', async (c) => {
    if (c.req.query('step') === '5') {
      return render(c, 'Gallery closed', <TabletShell title="All done"><Done title="Gallery closed" text="Everything is saved. Your notes will be waiting for the next shift."><a class="btn btn-primary btn-big" href="/desk">Back to desk home</a></Done></TabletShell>);
    }
    const s = c.get('settings');
    const team = c.get('onShift');
    const person = team.find((x) => x.id === Number(c.req.query('p')));
    if (!person) return c.redirect('/desk/end');
    const log = (await openLogFor(c, person.id))!;
    const step = Math.min(Math.max(1, Number(c.req.query('step') ?? 1)), 5);
    const db = c.env.DB;
    const state = await galleryState(c);
    const since = state.openedAt ?? log.started_at;
    const balance = await tinBalance(db);
    const cashSales = await cashSalesSince(db, since);
    const eft = await eftposSince(db, since);
    const q = `p=${person.id}`;
    const others = team.filter((x) => x.id !== person.id);
    const shell = (body: any) => render(c, 'Close the gallery', <TabletShell title={step <= 4 ? `Close · step ${step} of 4` : 'All done'} right={teamLabel(c)}><div class="tablet-center"><div>{step <= 4 ? <Steps total={4} at={step} /> : null}<Flash msg={c.req.query('ok') ?? null} kind="ok" /><Flash msg={msg(c)} kind="warn" />{body}</div></div></TabletShell>);
    if (step === 1) {
      const counted = log.cash_counted_cents;
      const diff = counted == null ? null : counted - balance;
      return shell(<>
        <h1>Count the cash tin</h1>
        {others.length ? <div class="notice notice-info">{others.map(first).join(', ')} {others.length === 1 ? 'is' : 'are'} still on shift. Closing ends the shift for everyone.</div> : null}
        <div class="panel"><span>Should be in the tin</span><div class="big-number">{money(balance)}</div><small class="muted">Includes {money(cashSales.cents)} cash sales today ({cashSales.count})</small></div>
        <form method="post" action={`/desk/close?${q}&step=1`} class="stack">
          <MoneyInput name="cash" label="Cash you counted" value={counted != null ? (counted / 100).toFixed(2) : ''} required />
          {diff != null && diff !== 0 ? (
            <div class="notice notice-warn stack"><b>{diff > 0 ? `${money(diff)} more than expected` : `${money(-diff)} short`}</b><span>That's OK. Count once more. If it's still different, add a quick note for the treasurer.</span><input name="note" placeholder="e.g. gave wrong change once" value={log.diff_note ?? ''} /></div>
          ) : null}
          {diff === 0 ? <div class="notice notice-ok">Matches.</div> : null}
          {diff === 0 ? <>
            <button class="btn btn-primary btn-big" name="go" value="next">Next</button>
            <button class="btn-link center" name="go" value="check">I changed the amount, check it</button>
          </> : <>
            <button class="btn btn-primary btn-big" name="go" value="check">{counted == null ? 'Check' : 'Check again'}</button>
            {counted != null ? <button class="btn btn-big" name="go" value="next">Next, with my note</button> : null}
          </>}
          <a class="btn-link center" href={`/desk/end?${q}`}>Back</a>
        </form>
      </>);
    }
    if (step === 2) {
      // One tap in the usual case: the slip matches what the portal recorded.
      const slip = log.eftpos_slip_cents;
      const diff = slip == null ? null : slip - eft.cents;
      const entering = c.req.query('enter') === '1' || (diff != null && diff !== 0 && c.req.query('enter') !== '0');
      const none = eft.count === 0;
      return shell(<>
        <h1>Check the card machine</h1>
        {none
          ? <p style="font-size:20px">No card sales were recorded today.</p>
          : <><p style="font-size:20px">Print the settlement slip. Its total should be:</p>
              <div class="panel center"><div class="big-number">{money(eft.cents)}</div><span class="muted">{eft.count} card sale{eft.count === 1 ? '' : 's'}</span></div></>}
        <form method="post" action={`/desk/close?${q}&step=2`} class="stack">
          {!entering ? <>
            <button class="btn btn-primary btn-big" name="go" value="match" formnovalidate>{none ? 'Right, no card sales' : `Yes, the slip says ${money(eft.cents)}`}</button>
            <a class="btn btn-big" href={`/desk/close?${q}&step=2&enter=1`}>{none ? 'There were card sales' : 'No, it’s different'}</a>
          </> : <>
            <MoneyInput name="slip" label="Total on the settlement slip" value={slip != null ? (slip / 100).toFixed(2) : ''} required />
            {diff != null && diff !== 0 ? <div class="notice notice-warn stack"><b>{diff > 0 ? `${money(diff)} more on the slip` : `${money(-diff)} less on the slip`}</b><span>A sale may have been missed in the portal. Add a short note and the treasurer will check it.</span><input name="note" aria-label="Note for the treasurer" placeholder="e.g. card sale at 2pm not entered" /></div> : null}
            <button class="btn btn-primary btn-big" name="go" value="save">Save</button>
            <a class="btn-link center" href={`/desk/close?${q}&step=2&enter=0`}>Cancel</a>
          </>}
          <a class="btn-link center" href={`/desk/close?${q}&step=1`}>Previous step</a>
        </form>
      </>);
    }
    if (step === 3) {
      return shell(<>
        <h1>Anything to pass on?</h1>
        <form method="post" action={`/desk/close?${q}&step=3`} class="stack">
          <label class="field">Note for the next shift<textarea name="note" placeholder="e.g. Artist collecting a painting Saturday" /></label>
          <span class="hint">Leave blank if nothing to report</span>
          <label class="field">Anything the committee needs to know? (optional, emailed straight away)<input name="committee_note" placeholder="One line is enough" /></label>
          <button class="btn btn-primary btn-big">Next</button>
          <a class="btn-link center" href={`/desk/close?${q}&step=2`}>Previous step</a>
        </form>
      </>);
    }
    if (step === 4) {
      return shell(<>
        <h1>Lock up</h1>
        <p class="muted">Tick each one as you do it.</p>
        <form method="post" action={`/desk/close?${q}&step=4`} class="stack">
          {s.checklists.close.map((t, i) => <label class="check card"><input type="checkbox" name={`t${i}`} required />{t}</label>)}
          {others.length ? <p class="small">This ends the shift for {others.map(first).join(', ')} too.</p> : null}
          <button class="btn btn-primary btn-big">Finish and close</button>
          <a class="btn-link center" href={`/desk/close?${q}&step=3`}>Previous step</a>
        </form>
      </>);
    }
    return shell(<Done title="Gallery closed" text="Everything is saved. Your notes will be waiting for the next shift."><a class="btn btn-primary btn-big" href="/desk">Back to desk home</a></Done>);
  });

  desk.post('/close', async (c) => {
    const s = c.get('settings');
    const f = await form(c);
    const step = Number(c.req.query('step') ?? 1);
    const db = c.env.DB;
    const team = c.get('onShift');
    const person = team.find((x) => x.id === Number(c.req.query('p')));
    if (!person) return c.redirect('/desk/end');
    const log = (await openLogFor(c, person.id))!;
    const q = `p=${person.id}`;
    const state = await galleryState(c);
    const since = state.openedAt ?? log.started_at;
    if (step === 1) {
      const cash = toCents(f.cash);
      if (cash == null || cash < 0) return c.redirect(withMsg(`/desk/close?${q}&step=1`, 'Please type the amount you counted, e.g. 112.30'));
      const expected = await tinBalance(db);
      await db.prepare(`UPDATE shift_logs SET cash_counted_cents = ?, cash_expected_cents = ?, diff_note = COALESCE(NULLIF(?, ''), diff_note) WHERE id = ?`).bind(cash, expected, f.note ?? '', log.id).run();
      return c.redirect(f.go === 'next' ? `/desk/close?${q}&step=2` : cash === expected ? `/desk/close?${q}&step=2&ok=${encodeURIComponent('Cash tin matches.')}` : `/desk/close?${q}&step=1`);
    }
    if (step === 2) {
      const eft = await eftposSince(db, since);
      const slip = f.go === 'match' ? eft.cents : f.go === 'none' ? 0 : toCents(f.slip);
      if (slip == null) return c.redirect(withMsg(`/desk/close?${q}&step=2&enter=1`, 'Please type the total from the slip.'));
      const note = f.note ? `${log.diff_note ? log.diff_note + ' | ' : ''}EFTPOS: ${f.note}` : log.diff_note;
      await db.prepare('UPDATE shift_logs SET eftpos_slip_cents = ?, eftpos_expected_cents = ?, diff_note = ? WHERE id = ?').bind(slip, eft.cents, note, log.id).run();
      // Different from the portal: show the difference once; saving the same amount again (or with a note) moves on.
      const settled = slip === eft.cents || !!f.note || slip === log.eftpos_slip_cents;
      return c.redirect(settled ? `/desk/close?${q}&step=3` : `/desk/close?${q}&step=2&enter=1`);
    }
    if (step === 3) {
      if (f.note) await db.prepare(`INSERT INTO messages (audience, body, author_id) VALUES ('shift', ?, ?)`).bind(f.note, person.id).run();
      if (f.committee_note) await flagCommittee(c, person, f.committee_note);
      return c.redirect(`/desk/close?${q}&step=4`);
    }
    if (step === 4) {
      // Bring the tin total into line with what was counted (difference measured at the moment of counting).
      const countDiff = (log.cash_counted_cents ?? 0) - (log.cash_expected_cents ?? 0);
      if (log.cash_counted_cents != null && log.cash_expected_cents != null && countDiff !== 0) {
        await addCash(db, { kind: 'count_adjust', amount: countDiff, note: `Closing count by ${person.name}${log.diff_note ? `: ${log.diff_note}` : ''}`, personId: person.id, deviceId: c.get('device')!.id });
      }
      await db.prepare(`UPDATE shift_logs SET ended_at = datetime('now'), end_kind = 'close', checklist_close = ? WHERE id = ?`).bind(JSON.stringify(Object.keys(f)), log.id).run();
      // Everyone else still listed is ended at closing time by the closer.
      const others = (await db.prepare(`SELECT id, person_id FROM shift_logs WHERE device_id = ? AND ended_at IS NULL`).bind(c.get('device')!.id).all<{ id: number; person_id: number }>()).results ?? [];
      for (const o of others) await db.prepare(`UPDATE shift_logs SET ended_at = datetime('now'), end_kind = 'ended_by_closer', ended_by = ? WHERE id = ?`).bind(person.id, o.id).run();
      await db.prepare('UPDATE devices SET current_person_id = NULL WHERE id = ?').bind(c.get('device')!.id).run();
      await audit(db, { personId: person.id, deviceId: c.get('device')!.id, action: 'shift.close', entity: 'shift_log', entityId: log.id, after: { endedOthers: others.map((o) => o.person_id) } });
      const fresh = await db.prepare('SELECT * FROM shift_logs WHERE id = ?').bind(log.id).first<any>();
      const cashDiff = Math.abs((fresh.cash_counted_cents ?? 0) - (fresh.cash_expected_cents ?? 0));
      const eftDiff = Math.abs((fresh.eftpos_slip_cents ?? 0) - (fresh.eftpos_expected_cents ?? 0));
      if (cashDiff > s.money.cash_difference_flag_cents || eftDiff > 0) {
        await sendEmail(c.env, s, await recipientsFor(db, s.alerts.banking), `Takings difference: closed by ${person.name}, ${fresh.date}`,
          `Cash: counted ${money(fresh.cash_counted_cents)}, expected ${money(fresh.cash_expected_cents)}.\nEFTPOS: slip ${money(fresh.eftpos_slip_cents)}, portal ${money(fresh.eftpos_expected_cents)}.\nNote: ${fresh.diff_note ?? 'none'}`);
      }
      return c.redirect(`/desk/close?${q}&step=5`);
    }
    return c.redirect('/desk');
  });

  // Old links
  desk.get('/end/close', (c) => c.redirect(`/desk/close?p=${c.req.query('p') ?? ''}&step=1`));

  // ---------- Messages on the tablet: per person ----------
  const reader = (c: C, id: unknown) => c.get('onShift').find((p) => p.id === Number(id)) ?? null;
  const readerFrom = async (c: C) => {
    const f = c.req.method === 'POST' ? await form(c) : {};
    return reader(c, (f as any).as ?? c.req.query('as'));
  };

  desk.get('/messages', async (c) => {
    const team = c.get('onShift');
    const tab = c.req.query('tab') === 'committee' ? 'committee' : 'shift';
    const r = reader(c, c.req.query('as')) ?? (team.length === 1 ? team[0] : null);
    if (!r) {
      return render(c, 'Messages', (
        <TabletShell title="Messages" right={teamLabel(c)}>
          <div class="tablet-center"><form method="get" class="stack" style="width:min(640px,100%)">
            <input type="hidden" name="tab" value={tab} />
            <h1>Who's reading?</h1>
            {team.length ? <>
              <p class="muted">So your unread messages are marked as read for you, and anything you post has your name on it.</p>
              <div class="stack">{await Promise.all(team.map(async (p) => {
                const n = await unreadMessages(c.env.DB, p.id);
                return <button class="big-tile outline-red" name="as" value={p.id} style="cursor:pointer;text-align:left"><b>{p.name}</b><small>{n ? `${n} new` : 'No new messages'}</small></button>;
              }))}</div>
            </> : <p class="notice notice-info">Tap Start or Join shift and your name first.</p>}
            <a class="btn-link center" href="/desk">Back</a>
          </form></div>
        </TabletShell>
      ));
    }
    return render(c, 'Messages', (
      <TabletShell title="Messages" right={<>Reading as <b style="font-weight:600">{first(r)}</b>{team.length > 1 ? <> · <a href={`/desk/messages?tab=${tab}`}>switch</a></> : null}</>}>
        <div class="tablet-main" style="max-width:900px;margin:0 auto;width:100%"><Flash msg={msg(c)} /><MessageList c={c} tab={tab} base="/desk/messages" reader={r} query={`as=${r.id}`} /></div>
      </TabletShell>
    ));
  });
  const needReader = async (c: C, fn: (p: Person) => Promise<Response> | Response) => {
    const r = await readerFrom(c);
    return r ? fn(r) : c.redirect(withMsg('/desk/messages', 'Choose who you are first.'));
  };
  desk.post('/messages', (c) => needReader(c, (r) => postMessage(c, r.id, `/desk/messages?as=${r.id}`)));
  desk.post('/messages/:id/edit', (c) => needReader(c, (r) => editMessage(c, r.id, `/desk/messages?as=${r.id}`)));
  desk.post('/messages/:id/delete', (c) => needReader(c, (r) => deleteMessage(c, r.id, `/desk/messages?as=${r.id}`)));
  desk.post('/messages/:id/done', (c) => needReader(c, (r) => markDone(c, r.id, `/desk/messages?as=${r.id}`)));

  // ---------- Guides on the tablet: anyone reads, must-read sign-off is per person ----------
  desk.get('/guides', async (c) => {
    const team = c.get('onShift');
    const list = await guidesFor(c.env.DB, 0);
    const perPerson = await Promise.all(team.map(async (p) => ({ p, g: await guidesFor(c.env.DB, p.id) })));
    return render(c, 'How do I…?', (
      <TabletShell title="How do I…?" right={teamLabel(c)}>
        <div class="tablet-main" style="max-width:900px;margin:0 auto;width:100%">
          <h1>Guides</h1>
          {list.map((g) => {
            const still = g.must_read ? perPerson.filter((x) => x.g.find((y) => y.id === g.id)?.state !== 'read').map((x) => first(x.p)) : [];
            return <a class="shift" href={`/desk/guides/${g.id}`}><span><b>{g.title}</b><small class="muted">{g.category}{still.length ? ` · still to read: ${still.join(', ')}` : ''}</small></span>{g.must_read ? <Pill color={still.length ? 'red' : 'olive'}>{still.length ? 'Must read' : 'Read ✓'}</Pill> : <span>›</span>}</a>;
          })}
        </div>
      </TabletShell>
    ));
  });

  desk.get('/guides/:id', async (c) => {
    const team = c.get('onShift');
    const id = Number(c.req.param('id'));
    const g = await guideBody(c, id, 0);
    if (!g) return c.redirect('/desk/guides');
    const states = await Promise.all(team.map(async (p) => ({ p, st: (await guidesFor(c.env.DB, p.id)).find((x) => x.id === id)?.state ?? 'new' })));
    const toSign = states.filter((x) => x.st !== 'read').map((x) => x.p);
    return render(c, g.title, (
      <TabletShell title="How do I…?" right={teamLabel(c)}>
        <div class="tablet-main" style="max-width:800px;margin:0 auto;width:100%">
          <a class="btn-link" href="/desk/guides">‹ All guides</a>
          <h1>{g.title}</h1>
          <Flash msg={msg(c)} />
          {g.changes_note && states.some((x) => x.st === 'updated') ? <div class="panel" style="background:var(--mustard)"><b>What's changed</b><p>{g.changes_note}</p></div> : null}
          <article style="font-size:19px;line-height:1.7" dangerouslySetInnerHTML={{ __html: g.html }} />
          {g.must_read && toSign.length ? (
            <form method="post" action={`/desk/guides/${g.id}/read`} class="panel stack">
              <b>Who has read and understood this?</b>
              <NameButtons people={toSign} name="who" multi />
              <button class="btn btn-primary btn-big">Sign off</button>
            </form>
          ) : g.must_read && team.length ? <p class="notice notice-ok">Everyone on shift has signed this off.</p> : null}
        </div>
      </TabletShell>
    ));
  });

  desk.post('/guides/:id/read', async (c) => {
    const body = await c.req.parseBody({ all: true });
    const ids = ([] as unknown[]).concat(body.who ?? []).map(Number);
    const team = c.get('onShift');
    const signed = team.filter((p) => ids.includes(p.id));
    for (const p of signed) await ackGuide(c.env.DB, Number(c.req.param('id')), p.id);
    return c.redirect(withMsg(`/desk/guides/${c.req.param('id')}`, signed.length ? `Signed off for ${signed.map(first).join(', ')}.` : 'Tick at least one name.'));
  });
}
