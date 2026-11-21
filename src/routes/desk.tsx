/** @jsxImportSource hono/jsx */
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../env';
import { render, form, msg, withMsg } from '../lib/page';
import { TabletShell, Flash, Tip, Steps, PinPad, Choices, MoneyInput, Done, Pill } from '../views/ui';
import { requireDevice, getPerson, setPinCookie, clearPinCookie, can } from '../lib/auth';
import { verifyPin, hashPin } from '../lib/crypto';
import { buildRoster, currentSlot, shiftsForDate } from '../lib/roster';
import { today, nowParts, prettyDate, prettyTime, prettyStamp, isoIn, addDays } from '../lib/time';
import { toCents, money } from '../lib/money';
import { tinBalance, addCash, eftposSince, cashSalesSince } from '../lib/cash';
import { audit } from '../lib/audit';
import { sendTemplate, recipientsFor } from '../lib/email';
import { nextNumber } from '../lib/numbers';
import { tipHidden } from './auth';
import { MessageList, postMessage, editMessage, deleteMessage, markDone, unreadMessages, mustReadCount } from './shared';

export const desk = new Hono<AppEnv>();
desk.use('*', requireDevice);

type C = Context<AppEnv>;

const onShift = (c: C) => {
  const p = c.get('deskPerson');
  return p ? <>On shift: <b style="font-weight:600">{p.name.split(' ')[0]}</b></> : <>Nobody signed in</>;
};

async function currentLog(c: C) {
  const p = c.get('deskPerson');
  if (!p) return null;
  return c.env.DB.prepare('SELECT * FROM shift_logs WHERE person_id = ? AND device_id = ? AND ended_at IS NULL ORDER BY id DESC LIMIT 1').bind(p.id, c.get('device')!.id).first<Record<string, any>>();
}

// ---------- Desk home ----------
desk.get('/', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const tz = s.gallery.timezone;
  const date = today(tz);
  const [day] = await buildRoster(db, s, date, date);
  const deskPerson = c.get('deskPerson');
  const unread = deskPerson ? await unreadMessages(db, deskPerson.id) : 0;
  const mustRead = deskPerson ? await mustReadCount(db, deskPerson.id) : 0;
  return render(c, 'Desk home', (
    <TabletShell title="Desk home" home={false} right={<><span class="dot" aria-hidden="true" /> All saved</>}>
      <div class="tablet-body">
        <main class="tablet-main">
          <h1>What would you like to do?</h1>
          <Flash msg={msg(c)} />
          <div class="grid3" style="flex:1">
            <a class="big-tile red" href="/desk/who"><span aria-hidden="true" style="font-size:36px">⌂</span><span><b>Start my shift</b><small>Handover notes and opening up</small></span></a>
            <a class="big-tile mustard" href="/desk/visitors"><span aria-hidden="true" style="font-size:36px">☺</span><span><b>Visitors</b><small>Tap for every group that comes in</small></span></a>
            <a class="big-tile" href="/desk/end"><span aria-hidden="true" style="font-size:36px">🔒︎</span><span><b>End my shift</b><small>Takings, notes and locking up</small></span></a>
            <a class="big-tile olive" href="/desk/sales"><span aria-hidden="true" style="font-size:36px">$</span><span><b>Sales</b><small>Scan or tap items, cash, EFTPOS or voucher</small></span></a>
            <a class="big-tile outline-red" href="/desk/messages">{unread ? <span class="badge">{unread}</span> : null}<span aria-hidden="true" style="font-size:36px">✉</span><span><b>Messages</b><small>Shift notes and committee</small></span></a>
            <a class="big-tile outline-red" href="/desk/guides">{mustRead ? <span class="badge">{mustRead} must-read</span> : null}<span aria-hidden="true" style="font-size:36px">?</span><span><b>How do I…?</b><small>Guides</small></span></a>
          </div>
          <nav class="grid3" aria-label="More tasks" style="grid-template-columns:repeat(5,minmax(0,1fr))">
            <a class="btn btn-sm" href="/desk/collections">Collections</a>
            <a class="btn btn-sm" href="/desk/workshops">Workshops</a>
            <a class="btn btn-sm btn-danger" href="/desk/report">Report a problem</a>
            <a class="btn btn-sm" href="/desk/petty-cash">Petty cash</a>
            <a class="btn btn-sm" href="/desk/mailing-list">Mailing list</a>
          </nav>
          <Tip id="desk-start" title="Start here when you arrive" text="Tap Start my shift, then your name. It walks you through opening up, one step at a time." hidden={tipHidden(c, 'desk-start')} back="/desk" />
        </main>
        <aside class="tablet-aside">
          <div><span class="muted">Today</span><h2 style="font-size:24px;font-weight:600">{prettyDate(date, true)}</h2></div>
          <span class="eyebrow" style="color:var(--olive)">Today's team</span>
          {day?.closed ? <div class="notice notice-info">Gallery closed{day.closureReason ? ` — ${day.closureReason}` : ''}</div> : null}
          {(day?.slots ?? []).map((x) => (
            <div class="cart-line" style="justify-content:space-between"><b>{x.people.map((p) => p.name.split(' ')[0]).join(', ') || 'Nobody yet'}</b><span class="small muted">{prettyTime(x.start)} – {prettyTime(x.end)}</span></div>
          ))}
          <div class="grow" />
          <a class="btn btn-sm" href="/desk/dropoff">🔒︎ Committee: artist drop-off</a>
          <a class="btn btn-sm" href="/desk/fix-sale">🔒︎ Committee: fix a sale</a>
          <a class="btn btn-sm" href="/desk/banking">🔒︎ Treasurer: cash for banking</a>
        </aside>
      </div>
    </TabletShell>
  ));
});

// ---------- Who's starting ----------
desk.get('/who', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const date = today(s.gallery.timezone);
  const [day] = await buildRoster(db, s, date, date);
  const rostered = (day?.slots ?? []).flatMap((x) => x.people.map((p) => ({ ...p, slot: x })));
  const all = (await db.prepare('SELECT id, name FROM people WHERE active = 1 ORDER BY name').all<{ id: number; name: string }>()).results ?? [];
  return render(c, "Who's starting?", (
    <TabletShell title="Start my shift" right={prettyDate(date, true)}>
      <div class="tablet-main" style="padding:40px 64px">
        <h1 style="font-size:34px">Who's starting?</h1>
        <p class="muted">Tap your name.</p>
        <div class="grid2">
          {rostered.map((r) => (
            <form method="post" action="/desk/who"><input type="hidden" name="person" value={r.id} /><input type="hidden" name="slot" value={r.slot.slot} />
              <button class="big-tile red" style="width:100%;text-align:left;cursor:pointer"><b style="font-size:30px">{r.name}</b><small>Rostered {prettyTime(r.slot.start)} – {prettyTime(r.slot.end)}</small></button>
            </form>
          ))}
        </div>
        {rostered.length === 0 ? <p class="notice notice-info">Nobody is rostered today. Choose your name below.</p> : null}
        <form method="post" action="/desk/who" class="panel row" style="margin-top:auto">
          <span class="grow"><b>Not on the list?</b><br /><small class="muted">Filling in for someone, or an extra pair of hands</small></span>
          <select name="person" aria-label="Choose my name" style="max-width:280px">{all.map((p) => <option value={p.id}>{p.name}</option>)}</select>
          <button class="btn btn-primary">That's me</button>
        </form>
      </div>
    </TabletShell>
  ));
});

desk.post('/who', async (c) => {
  const f = await form(c);
  const s = c.get('settings');
  const db = c.env.DB;
  const device = c.get('device')!;
  const person = await getPerson(db, Number(f.person));
  if (!person?.active) return c.redirect('/desk/who');
  const tz = s.gallery.timezone;
  const n = nowParts(tz);
  const slot = f.slot || currentSlot(s, n.date, n.minutes)?.id || null;
  await db.prepare(`UPDATE devices SET current_person_id = ?, current_since = datetime('now') WHERE id = ?`).bind(person.id, device.id).run();
  await db.prepare(`INSERT INTO shift_logs (date, slot, person_id, device_id, started_at) VALUES (?, ?, ?, ?, datetime('now'))`).bind(n.date, slot, person.id, device.id).run();
  await audit(db, { personId: person.id, deviceId: device.id, action: 'shift.start', entity: 'shift_log', after: { date: n.date, slot } });
  return c.redirect('/desk/start?step=1');
});

// ---------- Start my shift ----------
desk.get('/start', async (c) => {
  const s = c.get('settings');
  const p = c.get('deskPerson');
  if (!p) return c.redirect('/desk/who');
  const steps = s.checklists.open;
  const total = steps.length;
  const step = Math.min(Math.max(1, Number(c.req.query('step') ?? 1)), total + 1);
  if (step > total) {
    return render(c, 'Gallery open', (
      <TabletShell title="Start my shift" right={onShift(c)}>
        <Done title="The gallery is open" text={`Have a lovely shift, ${p.name.split(' ')[0]}.`}><a class="btn btn-primary btn-big" href="/desk">Back to desk home</a></Done>
      </TabletShell>
    ));
  }
  const st = steps[step - 1];
  let notes: { name: string; body: string; created_at: string }[] = [];
  if (step === 1) {
    notes = (await c.env.DB.prepare(`SELECT p.name, m.body, m.created_at FROM messages m JOIN people p ON p.id = m.author_id WHERE m.audience IN ('shift','volunteers') AND m.deleted_at IS NULL AND m.done_at IS NULL ORDER BY m.created_at DESC LIMIT 5`).all<any>()).results ?? [];
  }
  const balance = await tinBalance(c.env.DB);
  return render(c, 'Start my shift', (
    <TabletShell title={`Step ${step} of ${total}`} right={onShift(c)}>
      <div class="tablet-center"><div>
        <Steps total={total} at={step} />
        <h1>{st.title}</h1>
        <p style="font-size:18px">{st.text}</p>
        {st.photo ? <img src={st.photo} alt="" style="border-radius:12px;max-height:280px;object-fit:cover" /> : null}
        {step === 1 ? (notes.length ? notes.map((n) => <div class="panel"><small class="muted">{n.name} · {prettyStamp(n.created_at, s.gallery.timezone)}</small><p style="white-space:pre-line">{n.body}</p></div>) : <p class="muted">No notes from the last shift.</p>) : null}
        <form method="post" action={`/desk/start?step=${step}`} class="stack">
          {st.ask === 'float' ? <MoneyInput name="float" label="Float counted" hint={`Should be about ${money(balance)}. Doesn't match? Just write what you counted.`} /> : null}
          <button class="btn btn-primary btn-big">{step === 1 ? 'Got it' : step === total ? 'Done — we’re open' : 'Done, next'}</button>
          {step > 1 ? <a class="btn-link center" href={`/desk/start?step=${step - 1}`}>Previous step</a> : null}
        </form>
      </div></div>
    </TabletShell>
  ));
});

desk.post('/start', async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const step = Number(c.req.query('step') ?? 1);
  const log = await currentLog(c);
  if (log) {
    const done = JSON.parse(log.checklist_open ?? '[]') as number[];
    if (!done.includes(step)) done.push(step);
    const fl = toCents(f.float);
    await c.env.DB.prepare('UPDATE shift_logs SET checklist_open = ?, float_counted_cents = COALESCE(?, float_counted_cents) WHERE id = ?').bind(JSON.stringify(done), fl, log.id).run();
  }
  return c.redirect(`/desk/start?step=${Math.min(step + 1, s.checklists.open.length + 1)}`);
});

// ---------- End my shift ----------
desk.get('/end', async (c) => {
  const s = c.get('settings');
  const p = c.get('deskPerson');
  if (!p) return c.redirect(withMsg('/desk', 'Nobody is signed in on the tablet.'));
  const log = await currentLog(c);
  if (!log) return c.redirect(withMsg('/desk', 'There is no shift to end.'));
  const step = Math.min(Math.max(1, Number(c.req.query('step') ?? 1)), 5);
  const db = c.env.DB;
  const since = log.started_at as string;
  const balance = await tinBalance(db);
  const cashSales = await cashSalesSince(db, since);
  const eft = await eftposSince(db, since);
  const shell = (body: any) => render(c, 'End my shift', <TabletShell title={step <= 4 ? `Step ${step} of 4` : 'All done'} right={onShift(c)}><div class="tablet-center"><div>{step <= 4 ? <Steps total={4} at={step} /> : null}{body}</div></div></TabletShell>);
  const diffFlag = s.money.cash_difference_flag_cents;
  if (step === 1) {
    const counted = log.cash_counted_cents as number | null;
    const diff = counted == null ? null : counted - balance;
    return shell(<>
      <h1>Count the cash tin</h1>
      <div class="panel"><span>Should be in the tin</span><div class="big-number">{money(balance)}</div><small class="muted">Includes {money(cashSales.cents)} cash sales this shift ({cashSales.count})</small></div>
      <form method="post" action="/desk/end?step=1" class="stack">
        <MoneyInput name="cash" label="Cash you counted" value={counted != null ? (counted / 100).toFixed(2) : ''} required />
        {diff != null && diff !== 0 ? (
          <div class="notice notice-warn stack"><b>{diff > 0 ? `${money(diff)} more than expected` : `${money(-diff)} short`}</b><span style="font-weight:300">That's OK — count once more. If it's still different, add a quick note for the treasurer.</span><input name="note" placeholder="e.g. gave wrong change once" value={log.diff_note ?? ''} /></div>
        ) : null}
        {diff === 0 ? <div class="notice notice-ok">Matches — thank you!</div> : null}
        <button class="btn btn-primary btn-big" name="go" value="check">{counted == null ? 'Check' : 'Check again'}</button>
        {counted != null ? <button class="btn btn-big" name="go" value="next">Next</button> : null}
      </form>
    </>);
  }
  if (step === 2) {
    const slip = log.eftpos_slip_cents as number | null;
    const diff = slip == null ? null : slip - eft.cents;
    return shell(<>
      <h1>Check the card machine</h1>
      <p>Print the settlement slip from the EFTPOS machine.</p>
      <div class="panel"><span>The portal recorded</span><div class="big-number">{money(eft.cents)}</div><small class="muted">{eft.count} EFTPOS sale{eft.count === 1 ? '' : 's'} this shift</small></div>
      <form method="post" action="/desk/end?step=2" class="stack">
        <MoneyInput name="slip" label="Total on the settlement slip" value={slip != null ? (slip / 100).toFixed(2) : ''} required />
        {diff != null && diff !== 0 ? <div class="notice notice-warn stack"><b>{diff > 0 ? `${money(diff)} more on the slip` : `${money(-diff)} less on the slip`}</b><span style="font-weight:300">A sale may have been missed in the portal. Add a note — the treasurer will check it.</span><input name="note" placeholder="e.g. card sale at 2pm not entered" /></div> : null}
        {diff === 0 ? <div class="notice notice-ok">Matches — thank you!</div> : null}
        <button class="btn btn-primary btn-big" name="go" value="check">{slip == null ? 'Check' : 'Check again'}</button>
        {slip != null ? <button class="btn btn-big" name="go" value="next">Next</button> : null}
        <a class="btn-link center" href="/desk/end?step=1">Previous step</a>
      </form>
    </>);
  }
  if (step === 3) {
    return shell(<>
      <h1>Anything to pass on?</h1>
      <form method="post" action="/desk/end?step=3" class="stack">
        <label class="field">Note for the next shift<textarea name="note" placeholder="e.g. Artist collecting a painting Saturday" /></label>
        <span class="hint">Leave blank if nothing to report</span>
        <fieldset style="border:0;padding:0;margin:0" class="stack"><legend style="font-weight:500">Does the committee need to know?</legend>
          <div class="choices" style="grid-template-columns:repeat(2,minmax(0,1fr))"><label class="choice"><input type="radio" name="committee" value="no" checked /><span>No</span></label><label class="choice"><input type="radio" name="committee" value="yes" /><span>Yes</span></label></div>
        </fieldset>
        <label class="field">If yes, what do they need to know?<input name="committee_note" placeholder="One line is enough" /></label>
        <span class="hint">This is emailed to the committee straight away.</span>
        <button class="btn btn-primary btn-big">Next</button>
        <a class="btn-link center" href="/desk/end?step=2">Previous step</a>
      </form>
    </>);
  }
  if (step === 4) {
    return shell(<>
      <h1>Lock up</h1>
      <p class="muted">Tick each one as you do it.</p>
      <form method="post" action="/desk/end?step=4" class="stack">
        {s.checklists.close.map((t, i) => <label class="check card"><input type="checkbox" name={`t${i}`} required />{t}</label>)}
        <button class="btn btn-primary btn-big">Finish and save</button>
        <a class="btn-link center" href="/desk/end?step=3">Previous step</a>
      </form>
    </>);
  }
  return shell(<Done title="All saved — thank you!" text="Your note will be waiting for the next volunteer."><a class="btn btn-primary btn-big" href="/desk">Back to desk home</a></Done>);
});

desk.post('/end', async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const step = Number(c.req.query('step') ?? 1);
  const db = c.env.DB;
  const p = c.get('deskPerson');
  const log = await currentLog(c);
  if (!p || !log) return c.redirect('/desk');
  if (step === 1) {
    const cash = toCents(f.cash);
    const expected = await tinBalance(db);
    await db.prepare('UPDATE shift_logs SET cash_counted_cents = ?, cash_expected_cents = ?, diff_note = COALESCE(NULLIF(?, \'\'), diff_note) WHERE id = ?').bind(cash, expected, f.note ?? '', log.id).run();
    return c.redirect(f.go === 'next' ? '/desk/end?step=2' : '/desk/end?step=1');
  }
  if (step === 2) {
    const slip = toCents(f.slip);
    const eft = await eftposSince(db, log.started_at);
    const note = f.note ? `${log.diff_note ? log.diff_note + ' | ' : ''}EFTPOS: ${f.note}` : log.diff_note;
    await db.prepare('UPDATE shift_logs SET eftpos_slip_cents = ?, eftpos_expected_cents = ?, diff_note = ? WHERE id = ?').bind(slip, eft.cents, note, log.id).run();
    return c.redirect(f.go === 'next' ? '/desk/end?step=3' : '/desk/end?step=2');
  }
  if (step === 3) {
    if (f.note) await db.prepare(`INSERT INTO messages (audience, body, author_id) VALUES ('shift', ?, ?)`).bind(f.note, p.id).run();
    if (f.committee === 'yes' && f.committee_note) {
      await db.prepare(`INSERT INTO messages (audience, body, author_id) VALUES ('committee', ?, ?)`).bind(f.committee_note, p.id).run();
      await sendTemplate(c.env, s, await recipientsFor(db, s.alerts.committee_messages), 'committee_flag', { name: p.name, body: f.committee_note });
    }
    return c.redirect('/desk/end?step=4');
  }
  if (step === 4) {
    await db.prepare(`UPDATE shift_logs SET ended_at = datetime('now'), checklist_close = ? WHERE id = ?`).bind(JSON.stringify(Object.keys(f)), log.id).run();
    await db.prepare('UPDATE devices SET current_person_id = NULL, current_since = NULL WHERE id = ?').bind(c.get('device')!.id).run();
    await audit(db, { personId: p.id, deviceId: c.get('device')!.id, action: 'shift.end', entity: 'shift_log', entityId: log.id });
    // Flag big differences to the treasurer
    const fresh = await db.prepare('SELECT * FROM shift_logs WHERE id = ?').bind(log.id).first<any>();
    const cashDiff = Math.abs((fresh.cash_counted_cents ?? 0) - (fresh.cash_expected_cents ?? 0));
    const eftDiff = Math.abs((fresh.eftpos_slip_cents ?? 0) - (fresh.eftpos_expected_cents ?? 0));
    if (cashDiff > s.money.cash_difference_flag_cents || eftDiff > 0) {
      const { sendEmail } = await import('../lib/email');
      await sendEmail(c.env, s, await recipientsFor(db, s.alerts.banking), `Takings difference — ${p.name}, ${fresh.date}`,
        `Cash: counted ${money(fresh.cash_counted_cents)}, expected ${money(fresh.cash_expected_cents)}.\nEFTPOS: slip ${money(fresh.eftpos_slip_cents)}, portal ${money(fresh.eftpos_expected_cents)}.\nNote: ${fresh.diff_note ?? '—'}`);
    }
    return c.redirect('/desk/end?step=5');
  }
  return c.redirect('/desk');
});

// ---------- Visitors ----------
desk.get('/visitors', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const date = today(s.gallery.timezone);
  const t = await db.prepare('SELECT COALESCE(SUM(people_count),0) AS n, COUNT(*) AS g FROM visitor_entries WHERE date = ?').bind(date).first<{ n: number; g: number }>();
  const sizes = s.visitors.group_sizes.map((n, i, a) => (i === a.length - 1 ? `${n}+` : String(n)));
  return render(c, 'Visitors', (
    <TabletShell title="Visitors" right={onShift(c)}>
      <form method="post" class="tablet-body">
        <main class="tablet-main">
          <h1>Who just came in?</h1>
          <section class="stack"><h2>1. How many people?</h2><Choices name="size" options={sizes} cols={sizes.length} required /></section>
          <section class="stack"><h2>2. Where are they from?</h2><Choices name="origin" options={s.visitors.origins} cols={Math.min(5, s.visitors.origins.length)} required /></section>
          <section class="stack"><h2>3. Why did they come in?</h2><Choices name="reason" options={s.visitors.reasons} cols={Math.min(4, s.visitors.reasons.length)} required /></section>
          <Tip id="desk-visitors" title="One tap per group" text="Tap one button in each row, then Save. Busy? Use the paper tally and enter it later." hidden={tipHidden(c, 'desk-visitors')} back="/desk/visitors" />
        </main>
        <aside class="tablet-aside">
          <div><span class="muted">Visitors today</span><div style="font-size:72px;font-weight:600;line-height:1">{t?.n ?? 0}</div><span class="muted">in {t?.g ?? 0} groups</span></div>
          <Flash msg={msg(c)} />
          <div class="grow" />
          <div class="grid2"><a class="btn btn-sm" href="/desk/sales">Sales</a><a class="btn btn-sm btn-danger" href="/desk/messages">Messages</a></div>
          <button class="btn btn-primary btn-big">Save</button>
          <a class="btn-link center" href="/desk/visitors/paper">Enter a paper tally</a>
        </aside>
      </form>
    </TabletShell>
  ));
});

desk.post('/visitors', async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const n = parseInt(f.size, 10);
  if (!n || !s.visitors.origins.includes(f.origin) || !s.visitors.reasons.includes(f.reason)) return c.redirect(withMsg('/desk/visitors', 'Tap one button in each row.'));
  await c.env.DB.prepare('INSERT INTO visitor_entries (date, people_count, origin, reason, device_id, person_id) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(today(s.gallery.timezone), n, f.origin, f.reason, c.get('device')!.id, c.get('deskPerson')?.id ?? null).run();
  return c.redirect(withMsg('/desk/visitors', 'Saved — thank you!'));
});

desk.get('/visitors/paper', (c) => {
  const s = c.get('settings');
  return render(c, 'Paper tally', (
    <TabletShell title="Enter a paper tally" right={onShift(c)}>
      <div class="tablet-center"><div>
        <h1>Enter groups from the paper sheet</h1>
        <form method="post" class="stack">
          <label class="field">Date<input type="date" name="date" value={today(s.gallery.timezone)} required /></label>
          <label class="field">How many people<input type="number" name="size" min={1} required /></label>
          <Choices name="origin" options={s.visitors.origins} cols={3} required />
          <Choices name="reason" options={s.visitors.reasons} cols={2} required />
          <button class="btn btn-primary btn-big">Add this group</button>
        </form>
      </div></div>
    </TabletShell>
  ));
});

desk.post('/visitors/paper', async (c) => {
  const f = await form(c);
  await c.env.DB.prepare(`INSERT INTO visitor_entries (date, people_count, origin, reason, device_id, person_id, source) VALUES (?, ?, ?, ?, ?, ?, 'paper')`)
    .bind(f.date, Number(f.size) || 1, f.origin, f.reason, c.get('device')!.id, c.get('deskPerson')?.id ?? null).run();
  return c.redirect(withMsg('/desk/visitors/paper', 'Added. Enter the next group.'));
});

// ---------- Messages & guides on the tablet ----------
const deskAuthor = (c: C) => c.get('deskPerson')?.id ?? 0;
desk.get('/messages', async (c) => {
  if (!c.get('deskPerson')) return c.redirect(withMsg('/desk', 'Tap Start my shift and your name first.'));
  const tab = c.req.query('tab') === 'committee' ? 'committee' : 'shift';
  return render(c, 'Messages', (
    <TabletShell title="Messages" right={onShift(c)}>
      <div class="tablet-main" style="max-width:900px;margin:0 auto;width:100%"><Flash msg={msg(c)} /><MessageList c={c} tab={tab} base="/desk/messages" authorId={deskAuthor(c)} /></div>
    </TabletShell>
  ));
});
desk.post('/messages', (c) => postMessage(c, deskAuthor(c), '/desk/messages'));
desk.post('/messages/:id/edit', (c) => editMessage(c, deskAuthor(c), '/desk/messages'));
desk.post('/messages/:id/delete', (c) => deleteMessage(c, deskAuthor(c), '/desk/messages'));
desk.post('/messages/:id/done', (c) => markDone(c, deskAuthor(c), '/desk/messages'));

desk.get('/guides', async (c) => {
  const { guidesFor } = await import('./shared');
  const p = c.get('deskPerson');
  const list = await guidesFor(c.env.DB, p?.id ?? 0);
  return render(c, 'How do I…?', (
    <TabletShell title="How do I…?" right={onShift(c)}>
      <div class="tablet-main" style="max-width:900px;margin:0 auto;width:100%">
        <h1>Guides</h1>
        {list.map((g) => <a class="shift" href={`/desk/guides/${g.id}`}><span><b>{g.title}</b><small class="muted">{g.category}</small></span>{g.must_read && g.state !== 'read' ? <Pill color="red">{g.state === 'updated' ? 'Updated' : 'Must read'}</Pill> : <span>›</span>}</a>)}
      </div>
    </TabletShell>
  ));
});
desk.get('/guides/:id', async (c) => {
  const { guideBody } = await import('./shared');
  const p = c.get('deskPerson');
  const g = await guideBody(c, Number(c.req.param('id')), p?.id ?? 0);
  if (!g) return c.redirect('/desk/guides');
  return render(c, g.title, (
    <TabletShell title="How do I…?" right={onShift(c)}>
      <div class="tablet-main" style="max-width:800px;margin:0 auto;width:100%">
        <a class="btn-link" href="/desk/guides">‹ All guides</a>
        <h1>{g.title}</h1>
        {g.state === 'updated' && g.changes_note ? <div class="panel" style="background:var(--mustard)"><b>What's changed</b><p>{g.changes_note}</p></div> : null}
        <article style="font-size:19px;line-height:1.7" dangerouslySetInnerHTML={{ __html: g.html }} />
        {g.must_read && p && g.state !== 'read' ? <form method="post" action={`/desk/guides/${g.id}/read`}><button class="btn btn-primary btn-big btn-block">I've read and understood this</button></form> : null}
      </div>
    </TabletShell>
  ));
});
desk.post('/guides/:id/read', async (c) => {
  const { ackGuide } = await import('./shared');
  const p = c.get('deskPerson');
  if (p) await ackGuide(c.env.DB, Number(c.req.param('id')), p.id);
  return c.redirect('/desk/guides');
});

// ---------- Collections (red dots + artist returns) ----------
desk.get('/collections', async (c) => {
  const db = c.env.DB;
  const tab = c.req.query('tab') === 'artists' ? 'artists' : 'buyers';
  const buyers = (await db.prepare(`SELECT l.id, l.description, l.buyer_name, l.buyer_contact, l.collect_after, s.method FROM sale_lines l JOIN sales s ON s.id = l.sale_id
     WHERE l.red_dot = 1 AND l.collected_at IS NULL AND s.status = 'ok' ORDER BY l.collect_after`).all<any>()).results ?? [];
  const returns = (await db.prepare(`SELECT r.id, r.item_ids, r.reason, p.name FROM artist_returns r JOIN people p ON p.id = r.artist_id WHERE r.returned_at IS NULL ORDER BY r.created_at`).all<any>()).results ?? [];
  const sel = Number(c.req.query('id') ?? 0);
  const list = tab === 'buyers' ? buyers : returns;
  const cur = list.find((x: any) => x.id === sel) ?? list[0];
  return render(c, 'Collections', (
    <TabletShell title="Collections" right={onShift(c)}>
      <div class="tablet-body">
        <main class="tablet-main">
          <div class="grid2"><a class={`btn btn-sm ${tab === 'buyers' ? 'btn-dark' : ''}`} href="/desk/collections?tab=buyers">Buyers collecting (red dots)</a><a class={`btn btn-sm ${tab === 'artists' ? 'btn-dark' : ''}`} href="/desk/collections?tab=artists">Artists collecting unsold work</a></div>
          <Flash msg={msg(c)} />
          {list.length === 0 ? <p class="muted">Nothing waiting to be collected.</p> : null}
          {list.map((x: any) => (
            <a class="shift" href={`/desk/collections?tab=${tab}&id=${x.id}`} style={cur?.id === x.id ? 'border-color:var(--ink);background:var(--cream)' : ''}>
              <span><b>{tab === 'buyers' ? `● ${x.description}` : `${x.name} — ${JSON.parse(x.item_ids).length} piece(s)`}</b><small>{tab === 'buyers' ? `Buyer: ${x.buyer_name ?? '—'}` : x.reason ?? ''}</small></span>
              <small>{tab === 'buyers' ? (x.collect_after ? `Collect after ${prettyDate(x.collect_after)}` : '') : 'Ready to collect'}</small>
            </a>
          ))}
        </main>
        <aside class="tablet-aside">
          {cur ? (
            <form method="post" action={`/desk/collections/${tab}/${cur.id}`} class="stack" style="flex:1">
              <h2 style="font-weight:600">{tab === 'buyers' ? 'Hand over to buyer' : 'Return to artist'}</h2>
              <div class="cart-line"><b>{tab === 'buyers' ? cur.description : cur.name}</b></div>
              <label class="check"><input type="checkbox" required />{tab === 'buyers' ? 'Checked their name and that it is fully paid' : 'Checked every piece against the list and its condition'}</label>
              <label class="field">Collected by (name)<input name="by" required /></label>
              <div class="grow" />
              <button class="btn btn-primary btn-big">{tab === 'buyers' ? 'Handed over — sign off' : 'Returned — sign off'}</button>
            </form>
          ) : <p class="muted">Choose a collection.</p>}
        </aside>
      </div>
    </TabletShell>
  ));
});

desk.post('/collections/:tab/:id', async (c) => {
  const f = await form(c);
  const db = c.env.DB;
  const id = Number(c.req.param('id'));
  if (c.req.param('tab') === 'buyers') {
    await db.prepare(`UPDATE sale_lines SET collected_at = datetime('now'), collected_by_name = ? WHERE id = ?`).bind(f.by, id).run();
    const line = await db.prepare('SELECT item_id FROM sale_lines WHERE id = ?').bind(id).first<{ item_id: number | null }>();
    if (line?.item_id) await db.prepare(`UPDATE items SET status = 'sold' WHERE id = ?`).bind(line.item_id).run();
  } else {
    const r = await db.prepare('SELECT item_ids FROM artist_returns WHERE id = ?').bind(id).first<{ item_ids: string }>();
    await db.prepare(`UPDATE artist_returns SET returned_at = datetime('now'), collected_by_name = ? WHERE id = ?`).bind(f.by, id).run();
    for (const itemId of JSON.parse(r?.item_ids ?? '[]')) await db.prepare(`UPDATE items SET status = 'returned' WHERE id = ?`).bind(itemId).run();
  }
  await audit(db, { personId: c.get('deskPerson')?.id, deviceId: c.get('device')!.id, action: `collection.${c.req.param('tab')}`, entityId: id, after: f });
  return c.redirect(withMsg(`/desk/collections?tab=${c.req.param('tab')}`, 'Signed off.'));
});

// ---------- Report a problem ----------
desk.get('/report', (c) => render(c, 'Report a problem', (
  <TabletShell title="Report a problem" right={onShift(c)}>
    <form method="post" class="tablet-body">
      <main class="tablet-main">
        <h1>What kind of problem?</h1>
        <div class="choices" style="grid-template-columns:repeat(3,minmax(0,1fr))">
          <label class="choice"><input type="radio" name="kind" value="repair" checked /><span>Something needs fixing</span></label>
          <label class="choice"><input type="radio" name="kind" value="hazard" /><span>Hazard (could hurt someone)</span></label>
          <label class="choice"><input type="radio" name="kind" value="incident" /><span>Incident or injury</span></label>
        </div>
        <div class="notice notice-warn">Someone badly hurt? Call 000 first. Fill this in afterwards.</div>
        <label class="field">What happened or what is wrong?<textarea name="description" required placeholder="Plain words are fine" /></label>
        <div class="grid2"><label class="field">Where?<input name="location" placeholder="e.g. kitchen, front step" /></label><label class="field">Who was involved? (incidents)<input name="involved" placeholder="Name or ‘visitor’" /></label></div>
        <div class="grid2"><label class="field">When? (incidents)<input name="happened_at" placeholder="e.g. 2:10pm today" /></label><label class="check" style="align-self:end"><input type="checkbox" name="first_aid" value="1" />First aid was given</label></div>
      </main>
      <aside class="tablet-aside">
        <h2 style="font-weight:600">Who gets told</h2>
        <p>Repairs go on the maintenance list. Hazards are emailed to the committee straight away. Incidents go to the president and secretary and are kept as a formal record.</p>
        <div class="grow" />
        <button class="btn btn-primary btn-big">Send report</button>
      </aside>
    </form>
  </TabletShell>
)));

desk.post('/report', async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const kind = ['repair', 'hazard', 'incident'].includes(f.kind) ? f.kind : 'repair';
  const r = await c.env.DB.prepare('INSERT INTO reports (kind, description, location, involved, happened_at, first_aid, reported_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(kind, f.description, f.location || null, f.involved || null, f.happened_at || null, f.first_aid ? 1 : 0, c.get('deskPerson')?.id ?? null).run();
  const to = await recipientsFor(c.env.DB, kind === 'incident' ? s.alerts.incidents : s.alerts.maintenance);
  if (kind !== 'repair') {
    const { sendEmail } = await import('../lib/email');
    await sendEmail(c.env, s, to, `${kind === 'incident' ? 'Incident' : 'Hazard'} reported at the gallery`, `${f.description}\n\nWhere: ${f.location || '—'}\nWho: ${f.involved || '—'}\nWhen: ${f.happened_at || '—'}\nFirst aid: ${f.first_aid ? 'yes' : 'no'}\nReported by: ${c.get('deskPerson')?.name ?? 'tablet'}`);
  }
  await audit(c.env.DB, { personId: c.get('deskPerson')?.id, action: 'report.create', entity: 'report', entityId: r.meta.last_row_id });
  return render(c, 'Report sent', <TabletShell title="Report a problem" right={onShift(c)}><Done title="Report sent — thank you" text={kind === 'incident' ? 'The committee has been emailed. Someone will follow up with you.' : 'It is on the maintenance list.'}><a class="btn btn-primary btn-big" href="/desk">Back to desk home</a></Done></TabletShell>);
});

// ---------- Petty cash ----------
desk.get('/petty-cash', async (c) => {
  const s = c.get('settings');
  const balance = await tinBalance(c.env.DB);
  return render(c, 'Petty cash', (
    <TabletShell title="Petty cash" right={onShift(c)}>
      <form method="post" enctype="multipart/form-data" class="tablet-body">
        <main class="tablet-main">
          <h1>Taking cash out of the tin to buy something</h1>
          <Choices name="what" options={['Milk, tea, coffee', 'Cleaning', 'Stationery', 'Other']} cols={4} required />
          <div class="grid2"><MoneyInput name="amount" label="How much did you take?" required /><label class="field">Where from?<input name="shop" placeholder="e.g. Foodland" /></label></div>
          <label class="field">Photo of the receipt (required)<input type="file" name="receipt" accept="image/*" capture="environment" required style="min-height:56px" /></label>
          <p class="muted">Put the paper receipt and any change in the tin too.</p>
        </main>
        <aside class="tablet-aside">
          <div><span class="muted">Cash in tin now</span><div class="big-number">{money(balance)}</div></div>
          <p class="small">Over {money(s.money.petty_cash_limit_cents)}? Ask the treasurer first.</p>
          <Flash msg={msg(c)} kind="warn" />
          <div class="grow" />
          <button class="btn btn-primary btn-big">Record it</button>
        </aside>
      </form>
    </TabletShell>
  ));
});

desk.post('/petty-cash', async (c) => {
  const s = c.get('settings');
  const body = await c.req.parseBody();
  const amount = toCents(body.amount);
  if (!amount || amount <= 0) return c.redirect(withMsg('/desk/petty-cash', 'Please enter the amount.'));
  if (amount > s.money.petty_cash_limit_cents) return c.redirect(withMsg('/desk/petty-cash', `That is over the ${money(s.money.petty_cash_limit_cents)} limit — please ask the treasurer first.`));
  let receiptKey: string | null = null;
  const file = body.receipt;
  if (file instanceof File && file.size && c.env.UPLOADS) {
    receiptKey = `receipts/${today(s.gallery.timezone)}-${crypto.randomUUID()}`;
    await c.env.UPLOADS.put(receiptKey, file.stream(), { httpMetadata: { contentType: file.type } });
  }
  await addCash(c.env.DB, { kind: 'petty', amount: -amount, note: `${body.what ?? ''} ${body.shop ? '— ' + body.shop : ''}`.trim(), receiptKey, personId: c.get('deskPerson')?.id, deviceId: c.get('device')!.id });
  return render(c, 'Recorded', <TabletShell title="Petty cash" right={onShift(c)}><Done title="Recorded" text="The cash tin total has gone down, so your end-of-shift count will still match."><a class="btn btn-primary btn-big" href="/desk">Back to desk home</a></Done></TabletShell>);
});

// ---------- Workshops ----------
desk.get('/workshops', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const date = today(s.gallery.timezone);
  const ws = (await db.prepare('SELECT * FROM workshops WHERE date >= ? ORDER BY date, start_time LIMIT 5').bind(date).all<any>()).results ?? [];
  const w = ws.find((x: any) => String(x.id) === c.req.query('id')) ?? ws[0];
  const people = w ? (await db.prepare('SELECT * FROM workshop_bookings WHERE workshop_id = ? ORDER BY name').bind(w.id).all<any>()).results ?? [] : [];
  const here = people.filter((p: any) => p.attended).length;
  return render(c, 'Workshops', (
    <TabletShell title="Workshops" right={onShift(c)}>
      <div class="tablet-body">
        <main class="tablet-main">
          {!w ? <p class="muted">No workshops coming up.</p> : <>
            <div><span class="eyebrow" style="color:var(--olive)">{prettyDate(w.date, true)} {w.start_time ? `· ${prettyTime(w.start_time)}–${prettyTime(w.end_time ?? w.start_time)}` : ''}</span><h1>{w.title}</h1></div>
            {w.children ? <div class="row"><Pill color="mustard">Children attending — parent or guardian stays</Pill></div> : null}
            {people.map((p: any) => (
              <form method="post" action={`/desk/workshops/${p.id}/toggle`} class="card row">
                <span class="grow"><b>{p.name}</b>{p.guardian ? <> with {p.guardian}</> : null}<br /><small style={p.paid ? '' : 'color:var(--red)'}>{p.paid ? 'Paid' : 'Pay on the day'}</small></span>
                <button class={`btn btn-sm ${p.attended ? 'btn-olive' : ''}`} aria-pressed={p.attended ? 'true' : 'false'}>{p.attended ? 'Here ✓' : 'Mark here'}</button>
              </form>
            ))}
          </>}
        </main>
        <aside class="tablet-aside">
          {w ? <><div><span class="muted">Here</span><div style="font-size:52px;font-weight:600;line-height:1">{here} <span style="font-size:22px;font-weight:400">of {people.length}</span></div></div>
            {w.places ? <p>Places left: <b>{Math.max(0, w.places - people.length)}</b></p> : null}
            <form method="post" action={`/desk/workshops/${w.id}/walkin`} class="stack"><label class="field">Walk-in name<input name="name" required /></label><button class="btn">Add a walk-in</button></form></> : null}
          <div class="grow" />
          <a class="btn btn-primary btn-big" href="/desk/sales">Take payment</a>
        </aside>
      </div>
    </TabletShell>
  ));
});
desk.post('/workshops/:id/toggle', async (c) => {
  const b = await c.env.DB.prepare('SELECT workshop_id FROM workshop_bookings WHERE id = ?').bind(Number(c.req.param('id'))).first<{ workshop_id: number }>();
  await c.env.DB.prepare('UPDATE workshop_bookings SET attended = 1 - attended WHERE id = ?').bind(Number(c.req.param('id'))).run();
  return c.redirect(`/desk/workshops?id=${b?.workshop_id ?? ''}`);
});
desk.post('/workshops/:id/walkin', async (c) => {
  const f = await form(c);
  await c.env.DB.prepare('INSERT INTO workshop_bookings (workshop_id, name, attended) VALUES (?, ?, 1)').bind(Number(c.req.param('id')), f.name).run();
  return c.redirect(`/desk/workshops?id=${c.req.param('id')}`);
});

// ---------- Mailing list (visitor-facing) ----------
desk.get('/mailing-list', (c) => {
  const s = c.get('settings');
  return render(c, 'Mailing list', (
    <TabletShell title="Join our mailing list" right="Hand the tablet to the visitor">
      <div class="tablet-center"><div>
        <img src="/logo.jpg" alt="Rain Moth Gallery" style="width:72px;height:72px;object-fit:contain;margin:0 auto" />
        <h1 class="center" style="font-size:30px">Hear about new exhibitions</h1>
        <p class="center muted">About one email a month. Unsubscribe any time.</p>
        <Flash msg={msg(c)} />
        <form method="post" class="stack">
          <div class="grid2"><label class="field">First name<input name="first_name" /></label><label class="field">Postcode (optional)<input name="postcode" inputmode="numeric" /></label></div>
          <label class="field">Email address<input type="email" name="email" required autocomplete="off" /></label>
          <label class="check"><input type="checkbox" name="consent" value="1" required />{s.privacy.mailing_list_note}</label>
          <button class="btn btn-primary btn-big">Sign me up</button>
        </form>
      </div></div>
    </TabletShell>
  ));
});
desk.post('/mailing-list', async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  if (!f.consent) return c.redirect('/desk/mailing-list');
  await c.env.DB.prepare(`INSERT INTO mailing_list (first_name, email, postcode, consent_text) VALUES (?, ?, ?, ?) ON CONFLICT(email) DO UPDATE SET unsubscribed_at = NULL`)
    .bind(f.first_name || null, f.email, f.postcode || null, s.privacy.mailing_list_note).run();
  return render(c, 'Thank you', <TabletShell title="Join our mailing list"><Done title="Thank you!" text="Please hand the tablet back to the volunteer."><a class="btn btn-big" href="/desk">Volunteer: back to desk home</a></Done></TabletShell>);
});

// ---------- PIN-protected committee / treasurer areas ----------
async function pinGate(c: C, perm: string, title: string, sub: string, action: string) {
  const pp = c.get('pinPerson');
  if (pp && can(c, perm, pp)) return null;
  return render(c, title, <TabletShell title={title} right={<>🔒︎ {perm === 'banking' ? 'Treasurer only' : 'Committee only'}</>}><PinPad action={action} title={perm === 'banking' ? 'Treasurer PIN' : 'Committee PIN'} sub={sub} error={msg(c)} demo={c.get('demo')} /></TabletShell>);
}

/**
 * Check a PIN against everyone who has the permission. In demo mode any 4 digits sign in as the
 * first person with that permission (or a demo committee member).
 */
async function checkPin(c: C, perm: string, pin: string): Promise<number | null> {
  const db = c.env.DB;
  const s = c.get('settings');
  const rolesWith = Object.entries(s.roles).filter(([, perms]) => perms.includes(perm)).map(([r]) => r);
  const rows = (await db.prepare(`SELECT id, roles, pin_hash, pin_fails, pin_locked_until FROM people WHERE active = 1`).all<any>()).results ?? [];
  const eligible = rows.filter((r: any) => (JSON.parse(r.roles) as string[]).some((x) => rolesWith.includes(x)));
  if (c.get('demo') && /^\d{4}$/.test(pin)) return eligible[0]?.id ?? null;
  for (const r of eligible) {
    if (r.pin_locked_until && r.pin_locked_until > new Date().toISOString().replace('T', ' ').slice(0, 19)) continue;
    if (await verifyPin(pin, r.pin_hash)) {
      await db.prepare('UPDATE people SET pin_fails = 0 WHERE id = ?').bind(r.id).run();
      return r.id;
    }
  }
  // Count a failure against everyone eligible (we can't tell whose PIN it was meant to be).
  for (const r of eligible) {
    const fails = (r.pin_fails ?? 0) + 1;
    await db.prepare('UPDATE people SET pin_fails = ?, pin_locked_until = ? WHERE id = ?').bind(fails >= 5 ? 0 : fails, fails >= 5 ? isoIn(15) : r.pin_locked_until, r.id).run();
  }
  return null;
}

for (const [path, perm, sub] of [
  ['/dropoff', 'stock.manage', 'Enter your committee PIN to add artworks.'],
  ['/fix-sale', 'sales.fix', 'Sales can only be changed by a committee member.'],
  ['/banking', 'banking', 'Only the treasurer (or a nominated banker) can take cash out of the tin.'],
] as const) {
  desk.post(`${path}/pin`, async (c) => {
    const f = await form(c);
    const pid = await checkPin(c, perm, f.pin ?? '');
    if (!pid) return c.redirect(withMsg(`/desk${path}`, 'That PIN didn’t work. Try again.'));
    await setPinCookie(c, pid);
    await audit(c.env.DB, { personId: pid, deviceId: c.get('device')!.id, action: 'pin.ok', entity: path });
    return c.redirect(`/desk${path}`);
  });
  const gateMw = async (c: C, next: () => Promise<void>) => {
    if (c.req.method !== 'GET') return next();
    const gate = await pinGate(c, perm, path === '/banking' ? 'Cash for banking' : path === '/dropoff' ? 'Artist drop-off' : 'Fix a sale', sub, `/desk${path}/pin`);
    if (gate) return gate;
    return next();
  };
  desk.use(path, gateMw);
  desk.use(`${path}/*`, gateMw);
}

desk.post('/lock', (c) => {
  clearPinCookie(c);
  return c.redirect('/desk');
});

// Artist drop-off
desk.get('/dropoff', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const artists = (await db.prepare(`SELECT id, name FROM people WHERE roles LIKE '%artist%' AND active = 1 ORDER BY name`).all<{ id: number; name: string }>()).results ?? [];
  const dropId = Number(c.req.query('drop') ?? 0);
  const added = dropId ? (await db.prepare('SELECT code, title, price_cents FROM items WHERE dropoff_id = ? ORDER BY id').bind(dropId).all<any>()).results ?? [] : [];
  const last = c.req.query('code');
  const artistSel = Number(c.req.query('artist') ?? 0);
  const expected = artistSel ? (await db.prepare(`SELECT id, title, price_cents FROM items WHERE artist_id = ? AND status = 'expected' ORDER BY id`).bind(artistSel).all<any>()).results ?? [] : [];
  return render(c, 'Artist drop-off', (
    <TabletShell title="Artist drop-off" right={<>🔒︎ {c.get('pinPerson')?.name}</>}>
      <form method="post" class="tablet-body">
        <input type="hidden" name="drop" value={dropId || ''} />
        <main class="tablet-main">
          <div class="grid2">
            <label class="field">Artist<select name="artist" required onchange="if(this.value!=='new'){location.href='/desk/dropoff?artist='+this.value+'&drop='+(this.form.drop.value||'')}">{artists.map((a) => <option value={a.id} selected={String(a.id) === c.req.query('artist')}>{a.name}</option>)}<option value="new">+ New artist…</option></select></label>
            <label class="field">Type<select name="kind"><option value="artwork">Artwork (one-off)</option><option value="shop">Shop stock (quantity)</option></select></label>
          </div>
          <label class="field">New artist name (only if new)<input name="new_artist" /></label>
          <label class="field">Title of the piece<input name="title" required placeholder="e.g. River Gums at Dusk" /></label>
          <div class="grid3">
            <label class="field">Medium<input name="medium" /></label>
            <MoneyInput name="price" label="Sale price" required />
            <label class="field">Gallery commission %<input name="commission" inputmode="decimal" value={String(s.money.default_commission_pct)} /></label>
          </div>
          <div class="grid2"><label class="field">Quantity (shop stock)<input name="qty" inputmode="numeric" /></label><label class="field">Notes<input name="notes" placeholder="Size, framing, condition…" /></label></div>
        </main>
        <aside class="tablet-aside">
          {expected.length ? <div class="stack"><b>Listed by the artist</b>{expected.map((x: any) => (
            <div class="cart-line" style="justify-content:space-between"><span>{x.title}<br /><small>{money(x.price_cents)}</small></span>
              <button class="btn btn-sm btn-olive" formaction={`/desk/dropoff/receive/${x.id}`} formnovalidate>Received</button></div>
          ))}</div> : null}
          <h2 style="font-weight:600">This drop-off</h2>
          {added.length === 0 ? <p class="muted">No pieces added yet.</p> : added.map((a: any) => <div class="cart-line" style="justify-content:space-between"><span><b>{a.code}</b><br /><small>{a.title}</small></span><span>{money(a.price_cents)}</span></div>)}
          {last ? <div class="notice notice-ok"><small>Saved — item number</small><div style="font-size:30px;font-weight:600">{last}</div><small>Write this on the back</small></div> : null}
          <div class="grow" />
          <button class="btn btn-primary btn-big">Save this piece</button>
          {dropId ? <a class="btn btn-big" href={`/desk/dropoff/${dropId}/finish`}>Finish drop-off</a> : null}
        </aside>
      </form>
    </TabletShell>
  ));
});

desk.post('/dropoff', async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const db = c.env.DB;
  const pp = c.get('pinPerson');
  if (!pp || !can(c, 'stock.manage', pp)) return c.redirect('/desk/dropoff');
  let artistId = Number(f.artist);
  if (f.artist === 'new') {
    if (!f.new_artist) return c.redirect('/desk/dropoff');
    const r = await db.prepare(`INSERT INTO people (name, roles) VALUES (?, '["artist"]')`).bind(f.new_artist).run();
    artistId = Number(r.meta.last_row_id);
  }
  let dropId = Number(f.drop) || 0;
  if (!dropId) dropId = Number((await db.prepare('INSERT INTO dropoffs (artist_id, created_by) VALUES (?, ?)').bind(artistId, pp.id).run()).meta.last_row_id);
  const code = await nextNumber(db, s, 'item');
  await db.prepare('INSERT INTO items (code, kind, title, artist_id, medium, price_cents, commission_pct, qty, notes, dropoff_id, created_by, quick_tile) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)')
    .bind(code, f.kind === 'shop' ? 'shop' : 'artwork', f.title, artistId, f.medium || null, toCents(f.price), Number(f.commission) || s.money.default_commission_pct, f.qty ? Number(f.qty) : null, f.notes || null, dropId, pp.id).run();
  await audit(db, { personId: pp.id, action: 'item.create', entity: 'item', entityId: code });
  return c.redirect(`/desk/dropoff?drop=${dropId}&artist=${artistId}&code=${encodeURIComponent(code)}`);
});

desk.post('/dropoff/receive/:id', async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const db = c.env.DB;
  const pp = c.get('pinPerson');
  if (!pp || !can(c, 'stock.manage', pp)) return c.redirect('/desk/dropoff');
  const item = await db.prepare(`SELECT * FROM items WHERE id = ? AND status = 'expected'`).bind(Number(c.req.param('id'))).first<any>();
  if (!item) return c.redirect('/desk/dropoff');
  let dropId = Number(f.drop) || 0;
  if (!dropId) dropId = Number((await db.prepare('INSERT INTO dropoffs (artist_id, created_by) VALUES (?, ?)').bind(item.artist_id, pp.id).run()).meta.last_row_id);
  const code = await nextNumber(db, s, 'item');
  await db.prepare(`UPDATE items SET code = ?, status = 'in_gallery', dropoff_id = ?, created_by = ? WHERE id = ?`).bind(code, dropId, pp.id, item.id).run();
  await audit(db, { personId: pp.id, action: 'item.receive', entity: 'item', entityId: code });
  return c.redirect(`/desk/dropoff?drop=${dropId}&artist=${item.artist_id}&code=${encodeURIComponent(code)}`);
});

desk.get('/dropoff/:id/finish', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const id = Number(c.req.param('id'));
  const d = await db.prepare('SELECT d.id, p.name, p.email FROM dropoffs d JOIN people p ON p.id = d.artist_id WHERE d.id = ?').bind(id).first<any>();
  const items = (await db.prepare('SELECT code, title, price_cents, commission_pct FROM items WHERE dropoff_id = ?').bind(id).all<any>()).results ?? [];
  const list = items.map((i: any) => `${i.code}  ${i.title}  ${money(i.price_cents)}  (commission ${i.commission_pct}%)`).join('\n');
  if (d?.email && c.req.query('email') === '1') {
    await sendTemplate(c.env, s, d.email, 'consignment_receipt', { name: d.name, list });
    await db.prepare(`UPDATE dropoffs SET receipt_sent_at = datetime('now') WHERE id = ?`).bind(id).run();
  }
  return render(c, 'Drop-off finished', (
    <TabletShell title="Artist drop-off" right={<>🔒︎ {c.get('pinPerson')?.name}</>}>
      <Done title={`${items.length} piece${items.length === 1 ? '' : 's'} added`} text="A consignment receipt listing every piece, price and commission is ready for the artist.">
        <pre style="text-align:left;white-space:pre-wrap;background:var(--cream);padding:12px;border-radius:12px">{list}</pre>
        <div class="grid2">
          {d?.email ? <a class="btn btn-primary" href={`/desk/dropoff/${id}/finish?email=1`}>Email receipt to artist</a> : <span class="muted">No email on file for this artist.</span>}
          <button class="btn" onclick="window.print()">Print receipt</button>
        </div>
        <form method="post" action="/desk/lock"><button class="btn-link">Lock and go back to desk home</button></form>
      </Done>
    </TabletShell>
  ));
});

// Fix a sale
desk.get('/fix-sale', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const date = c.req.query('date') ?? today(s.gallery.timezone);
  const sales = (await db.prepare(`SELECT s.id, s.at, s.total_cents, s.method, s.status, GROUP_CONCAT(l.description, ', ') AS items FROM sales s LEFT JOIN sale_lines l ON l.sale_id = s.id
     WHERE s.date = ? GROUP BY s.id ORDER BY s.at DESC`).bind(date).all<any>()).results ?? [];
  const sel = Number(c.req.query('id') ?? sales[0]?.id ?? 0);
  return render(c, 'Fix a sale', (
    <TabletShell title="Fix a sale" right={<>🔒︎ {c.get('pinPerson')?.name}</>}>
      <form id="datef" method="get" action="/desk/fix-sale" hidden />
      <form method="post" class="tablet-body">
        <main class="tablet-main">
          <h1>Which sale needs fixing?</h1>
          <div class="row"><input form="datef" type="date" name="date" value={date} style="max-width:220px" aria-label="Day of the sale" /><button form="datef" class="btn btn-sm">Show</button></div>
          <Flash msg={msg(c)} />
          {sales.length === 0 ? <p class="muted">No sales on this day.</p> : null}
          {sales.map((x: any) => (
            <label class="choice"><input type="radio" name="sale" value={x.id} checked={x.id === sel} disabled={x.status !== 'ok'} />
              <span style="justify-content:space-between;gap:12px;text-align:left"><span>{prettyStamp(x.at, s.gallery.timezone)}</span><span class="grow">{x.items}</span><span>{x.method}{x.status !== 'ok' ? ` · ${x.status}` : ''}</span><b>{money(x.total_cents)}</b></span>
            </label>
          ))}
        </main>
        <aside class="tablet-aside">
          <h2 style="font-weight:600">What went wrong?</h2>
          <div class="choices">
            <label class="choice"><input type="radio" name="fix" value="voided" checked /><span>Cancel the whole sale (mistake)</span></label>
            <label class="choice"><input type="radio" name="fix" value="refunded" /><span>Customer returned it — refund</span></label>
          </div>
          <label class="field">Reason (required)<textarea name="reason" required /></label>
          <p class="small">Cash sales: give the money back from the tin. Card sales: refund on the EFTPOS machine first.</p>
          <div class="grow" />
          <button class="btn btn-primary btn-big">Fix this sale</button>
        </aside>
      </form>
    </TabletShell>
  ));
});

desk.post('/fix-sale', async (c) => {
  const f = await form(c);
  const db = c.env.DB;
  const pp = c.get('pinPerson');
  if (!pp || !can(c, 'sales.fix', pp)) return c.redirect('/desk/fix-sale');
  const sale = await db.prepare(`SELECT * FROM sales WHERE id = ? AND status = 'ok'`).bind(Number(f.sale)).first<any>();
  if (!sale || !f.reason) return c.redirect(withMsg('/desk/fix-sale', 'Choose a sale and give a reason.'));
  const status = f.fix === 'refunded' ? 'refunded' : 'voided';
  await db.prepare(`UPDATE sales SET status = ?, fixed_by = ?, fix_reason = ?, fixed_at = datetime('now') WHERE id = ?`).bind(status, pp.id, f.reason, sale.id).run();
  // Put stock back and reverse cash
  const lines = (await db.prepare('SELECT item_id, qty FROM sale_lines WHERE sale_id = ?').bind(sale.id).all<any>()).results ?? [];
  for (const l of lines) if (l.item_id) await db.prepare(`UPDATE items SET qty = CASE WHEN qty IS NULL THEN NULL ELSE qty + ? END, status = CASE WHEN kind = 'artwork' THEN 'in_gallery' ELSE status END WHERE id = ?`).bind(l.qty, l.item_id).run();
  const cashPart = sale.total_cents - (sale.voucher_cents ?? 0) - (sale.eftpos_cents ?? 0);
  if (cashPart > 0 && (sale.method === 'cash' || sale.method === 'mixed')) await addCash(db, { kind: 'refund', amount: -cashPart, ref: `sale ${sale.id}`, note: f.reason, personId: pp.id, deviceId: c.get('device')!.id });
  if (sale.voucher_code && sale.voucher_cents) await db.prepare('UPDATE vouchers SET balance_cents = balance_cents + ? WHERE code = ?').bind(sale.voucher_cents, sale.voucher_code).run();
  await db.prepare('UPDATE vouchers SET balance_cents = 0 WHERE sold_sale_id = ?').bind(sale.id).run();
  await audit(db, { personId: pp.id, deviceId: c.get('device')!.id, action: `sale.${status}`, entity: 'sale', entityId: sale.id, before: sale, after: { status, reason: f.reason } });
  clearPinCookie(c);
  return render(c, 'Sale corrected', <TabletShell title="Fix a sale"><Done title="Sale corrected" text="The original sale is kept and marked as changed, with your name and reason. Stock and the cash tin have been adjusted."><a class="btn btn-primary btn-big" href="/desk">Back to desk home</a></Done></TabletShell>);
});

// Cash for banking
desk.get('/banking', async (c) => {
  const s = c.get('settings');
  const balance = await tinBalance(c.env.DB);
  const above = Math.max(0, balance - s.money.float_cents);
  const step = c.req.query('step') ?? '1';
  const amount = toCents(c.req.query('amount')) ?? above;
  const left = balance - amount;
  if (step === '2') {
    return render(c, 'Cash for banking', (
      <TabletShell title="Cash for banking" right={<>🔒︎ {c.get('pinPerson')?.name}</>}>
        <div class="tablet-center"><form method="post" class="stack" style="width:min(560px,100%)">
          <span class="eyebrow">Step 2 of 2</span>
          <h1>Confirm you've taken {money(amount)} out of the tin</h1>
          <div class="panel stack"><div class="row" style="justify-content:space-between"><span>Taken by</span><b>{c.get('pinPerson')?.name}</b></div><div class="row" style="justify-content:space-between"><span>Left in tin</span><b>{money(left)}</b></div></div>
          <p class="small muted">This is recorded in the takings log and the committee is notified. It can't be edited afterwards — only reversed by another entry.</p>
          <input type="hidden" name="amount" value={(amount / 100).toFixed(2)} /><input type="hidden" name="ref" value={c.req.query('ref') ?? ''} />
          <div class="grid2"><a class="btn btn-big" href="/desk/banking">Go back</a><button class="btn btn-primary btn-big">Yes, record it</button></div>
        </form></div>
      </TabletShell>
    ));
  }
  return render(c, 'Cash for banking', (
    <TabletShell title="Cash for banking" right={<>🔒︎ {c.get('pinPerson')?.name}</>}>
      <form method="get" class="tablet-body">
        <input type="hidden" name="step" value="2" />
        <main class="tablet-main">
          <span class="eyebrow">Step 1 of 2</span>
          <h1>How much are you taking for banking?</h1>
          <p>Leave the float in the tin. Count the cash you're taking out.</p>
          <MoneyInput name="amount" label="Amount taken" value={(above / 100).toFixed(2)} hint={`Everything above the float would be ${money(above)}.`} required />
          <label class="field">Banking bag or deposit slip number (optional)<input name="ref" /></label>
          <Flash msg={msg(c)} kind="warn" />
        </main>
        <aside class="tablet-aside">
          <div><span class="muted">Cash in tin now</span><div class="big-number">{money(balance)}</div></div>
          <div class="row" style="justify-content:space-between"><span>Float stays in tin</span><b>{money(s.money.float_cents)}</b></div>
          <div class="grow" />
          <button class="btn btn-primary btn-big">Next</button>
        </aside>
      </form>
    </TabletShell>
  ));
});

desk.post('/banking', async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const db = c.env.DB;
  const pp = c.get('pinPerson');
  if (!pp || !can(c, 'banking', pp)) return c.redirect('/desk/banking');
  const amount = toCents(f.amount) ?? 0;
  const balance = await tinBalance(db);
  if (amount <= 0 || balance - amount < 0) return c.redirect(withMsg('/desk/banking', 'Please check the amount.'));
  await addCash(db, { kind: 'banking', amount: -amount, ref: f.ref || null, personId: pp.id, deviceId: c.get('device')!.id });
  await audit(db, { personId: pp.id, deviceId: c.get('device')!.id, action: 'cash.banking', after: { amount, ref: f.ref } });
  const { sendEmail } = await import('../lib/email');
  await sendEmail(c.env, s, await recipientsFor(db, s.alerts.banking), `Cash taken for banking: ${money(amount)}`, `${pp.name} took ${money(amount)} from the cash tin for banking${f.ref ? ` (ref ${f.ref})` : ''}. Left in tin: ${money(balance - amount)}.`);
  clearPinCookie(c);
  return render(c, 'Recorded', <TabletShell title="Cash for banking"><Done title={`${money(amount)} recorded for banking`} text={`Cash in tin is now ${money(balance - amount)}. The next end-of-shift count will start from this.`}><a class="btn btn-primary btn-big" href="/desk">Back to desk home</a></Done></TabletShell>);
});

// Tablet sign-out of the current volunteer (e.g. they left without ending the shift)
desk.post('/sign-out', async (c) => {
  await c.env.DB.prepare('UPDATE devices SET current_person_id = NULL WHERE id = ?').bind(c.get('device')!.id).run();
  return c.redirect('/desk');
});
