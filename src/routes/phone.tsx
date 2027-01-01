/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { render, form, msg, withMsg } from '../lib/page';
import { PhoneShell, Flash, Pill, areasFor, AREA_HOME, type Area } from '../views/ui';
import { getCookie, setCookie } from 'hono/cookie';
import { requireSignIn, can, permissionsOf } from '../lib/auth';
import { buildRoster, canSignUp, canDrop, insertSignupIfRoom, materialiseRegulars, removeSignup, shiftsForDate, whatsOnBetween } from '../lib/roster';
import { shiftMax } from '../lib/defaults';
import { addDays, today, prettyDate, prettyTime, monthName, prettyStamp, weekday } from '../lib/time';
import { audit } from '../lib/audit';
import { sendTemplate, recipientsFor, OPTIONAL_EMAILS, parsePrefs } from '../lib/email';
import { volunteerBlocked, personStatus, quote, STATUS_LABEL, GOOD_STANDING, howToPay, lapseDate } from '../lib/membership';
import { createMember } from './members';
import { money } from '../lib/money';
import { sendTemplate as sendTpl } from '../lib/email';
import { mustReadCount, MessageList, postMessage, editMessage, deleteMessage, markDone, guidesFor, ackGuide, guideBody, ownInductionStepsLeft } from './shared';
import { ContactsList } from './contacts';

export const phone = new Hono<AppEnv>();
phone.use('*', requireSignIn);

/** Remember the last area used on this phone, so opening the app goes back there. */
export function rememberArea(c: import('hono').Context<AppEnv>, a: Area) {
  if (getCookie(c, 'rm_area') !== a) setCookie(c, 'rm_area', a, { path: '/', httpOnly: true, sameSite: 'Lax', maxAge: 400 * 86400 });
}

phone.get('/', async (c) => {
  const p = c.get('person')!;
  const s = c.get('settings');
  const db = c.env.DB;
  const areas = areasFor(permissionsOf(p, s));
  // Opening from the home screen icon, or straight after signing in: go back to the last area used.
  if (!c.req.query('area') && (c.req.query('app') || c.req.query('welcome'))) {
    const last = getCookie(c, 'rm_area') as Area | undefined;
    const keep = c.req.query('app') ? '?app=1' : '';
    if (last && last !== 'volunteer' && areas.includes(last)) return c.redirect(AREA_HOME[last] + keep);
  }
  // Not a volunteer (for example an artist only): their own area is home.
  if (!areas.includes('volunteer')) {
    const first = areas[0];
    if (first) return c.redirect(AREA_HOME[first]);
  }
  rememberArea(c, 'volunteer');
  const now = today(s.gallery.timezone);
  await materialiseRegulars(db, s);
  const next = await db.prepare(`SELECT s.id, s.date, s.slot, (SELECT 1 FROM swap_requests w WHERE w.signup_id = s.id AND w.status = 'open') AS swap FROM shift_signups s WHERE s.person_id = ? AND s.date >= ? ORDER BY s.date, s.slot LIMIT 1`).bind(p.id, now).first<{ id: number; date: string; slot: string; swap: number | null }>();
  const nextDef = next ? shiftsForDate(s, next.date).find((d) => d.id === next.slot) : null;
  const unreadMsgs = (await db.prepare(`SELECT COUNT(*) AS n FROM messages m WHERE deleted_at IS NULL AND done_at IS NULL AND author_id != ? AND NOT EXISTS (SELECT 1 FROM message_reads r WHERE r.message_id = m.id AND r.person_id = ?)`).bind(p.id, p.id).first<{ n: number }>())?.n ?? 0;
  const mustRead = await mustReadCount(db, p.id);
  const mem = await personStatus(db, s, p);
  const renew = mem.status === 'overdue' || mem.status === 'lapsed';
  const cover = (await db.prepare(`SELECT COUNT(*) AS n FROM swap_requests w JOIN shift_signups s ON s.id = w.signup_id WHERE w.status = 'open' AND w.requested_by != ? AND s.date >= ?`).bind(p.id, now).first<{ n: number }>())?.n ?? 0;
  // Only what is needed on most visits. Anything else is under Help or More, or appears only when it matters.
  return render(c, 'Home', (
    <PhoneShell label="Rain Moth Gallery" area="volunteer">
      <h1>Hi {p.name.split(' ')[0]}</h1>
      <Flash msg={msg(c)} />
      <div class="panel stack">
        {next && nextDef ? <>
          <span>Your next shift</span>
          <div><b style="font-size:1.5rem;line-height:1.3">{prettyDate(next.date, true)}</b><p style="font-size:1.125rem">{prettyTime(nextDef.start)} to {prettyTime(nextDef.end)}</p></div>
          {next.swap ? <><p>You have asked for cover. It is still yours until someone says yes.</p><a class="btn" href="/my-shifts">See my shifts</a></> : <>
            <a class="btn" href={`/my-shifts/${next.id}/cant-make-it`}>I can't make it</a>
            <a class="btn-link center" href="/my-shifts">See all my shifts</a>
          </>}
        </> : <><p style="font-size:1.125rem">You have no shifts booked.</p><a class="btn-link center" href="/my-shifts">My regular shift and time away</a></>}
      </div>
      {cover ? <a class="home-btn attention" href="/my-shifts#cover">Can you cover a shift? <span class="badge">{cover}</span></a> : null}
      <a class="home-btn go" href="/roster">Pick up a shift</a>
      <a class="home-btn" href="/messages">Messages {unreadMsgs ? <span class="badge" aria-label={`${unreadMsgs} new`}>{unreadMsgs}</span> : null}</a>
      {renew ? <a class="home-btn attention" href="/membership">Your membership needs renewing</a> : null}
      <a class="home-btn" href="/guides">{mustRead ? <>Help <small>Please read: {mustRead}</small></> : 'Help'}</a>
      <a class="home-btn quiet" href="/more">More</a>
    </PhoneShell>
  ));
});

phone.get('/more', async (c) => {
  const p = c.get('person')!;
  const mem = await personStatus(c.env.DB, c.get('settings'), p);
  return render(c, 'More', (
    <PhoneShell label="More" back="/">
      <h1>More</h1>
      <a class="home-btn" href="/roster?all=1">Gallery calendar</a>
      <a class="home-btn" href="/my-shifts#regular">My regular shift</a>
      <a class="home-btn" href="/my-shifts#away">Tell us you'll be away</a>
      <a class="home-btn" href="/membership">{mem.member ? 'My membership' : 'Join the Arts Centre'}</a>
      {can(c, 'website.edit') || can(c, 'website.publish') || can(c, 'committee.edit') ? <a class="home-btn" href="/website">Update the website</a> : null}
      <a class="home-btn" href="/settings">Emails I get</a>
      <a class="home-btn" href="/home-screen">Put Rain Moth on my home screen</a>
      <form method="post" action="/sign-out"><button class="home-btn quiet">Sign out</button></form>
    </PhoneShell>
  ));
});

phone.get('/home-screen', (c) => render(c, 'Home screen', (
  <PhoneShell label="Home screen" back="/">
    <h1>Put Rain Moth on your home screen</h1>
    <p>Then you open it like any other app.</p>
    <div class="card stack"><h2>iPhone or iPad</h2><ol class="steps-list"><li>Open this page in Safari.</li><li>Tap the Share button (a square with an arrow pointing up).</li><li>Tap <b>Add to Home Screen</b>, then <b>Add</b>.</li></ol><p>The first time you open it, it may ask you to sign in again.</p></div>
    <div class="card stack"><h2>Android phone</h2><ol class="steps-list"><li>Open this page in Chrome.</li><li>Tap the three dots at the top right.</li><li>Tap <b>Add to home screen</b>.</li></ol></div>
  </PhoneShell>
)));

// ---------- Roster ----------
phone.get('/roster', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const all = c.req.query('all') === '1';
  const now = today(s.gallery.timezone);
  const from = (all && c.req.query('from')) || now;
  // Shifts that need someone: a few at a time, looking up to 9 weeks ahead. The calendar shows 5 weeks a page.
  const to = addDays(from, all ? 34 : 62);
  const show = Math.max(5, Number(c.req.query('show')) || 5);
  await materialiseRegulars(db, s);
  const days = await buildRoster(db, s, from, to);
  const me = c.get('person')!;
  const found = days.flatMap((d) => d.slots.map((x) => ({ ...x, day: d }))).filter((x) => !x.past && (all || (x.open > 0 && !x.people.some((p) => p.id === me.id))));
  const slots = all ? found : found.slice(0, show);
  return render(c, 'Pick a shift', (
    <PhoneShell label={all ? 'Gallery calendar' : 'Pick a shift'} back="/">
      <h1>{all ? 'Who’s on' : 'Pick a shift'}</h1>
      <Flash msg={msg(c)} kind="warn" />
      {all ? <div class="row" style="justify-content:space-between">
        <a class="btn btn-sm" href={`/roster?from=${addDays(from, -35) < now ? now : addDays(from, -35)}${all ? '&all=1' : ''}`} aria-label="Earlier">‹</a>
        <b>{monthName(from)}</b>
        <a class="btn btn-sm" href={`/roster?from=${addDays(from, 35)}${all ? '&all=1' : ''}`} aria-label="Later">›</a>
      </div> : null}
      {slots.length === 0 ? <p class="muted">{all ? 'No shifts in this period.' : `Every shift is covered until ${prettyDate(to)}.`}</p> : null}
      {slots.map((x, i) => {
        const mine = x.people.some((p) => p.id === me.id);
        // Day context (pageant, workshop) once, above the first shift of that date.
        const ctx = x.day.whatsOn.length && slots[i - 1]?.date !== x.date ? <div class="whats-on">{prettyDate(x.date)}: {x.day.whatsOn.join(' · ')}</div> : null;
        const card = (() => {
        if (x.open > 0 && !mine) return (
          <a class="shift open" href={`/roster/take?date=${x.date}&slot=${x.slot}`}>
            <span><b>{prettyDate(x.date)}</b><small>{x.oneOff ? <><b style="color:inherit">{x.label}</b> · </> : null}{prettyTime(x.start)} – {prettyTime(x.end)} · {x.people.length ? x.people.map((p) => p.name).join(', ') + ' + ' : ''}{x.open} needed</small></span>
            <b>Take it ›</b>
          </a>
        );
        // Covered, but there's an optional extra place (e.g. a couple doing a shift together).
        if (x.room > 0 && !mine) return (
          <a class="shift extra" href={`/roster/take?date=${x.date}&slot=${x.slot}`}>
            <span><b>{prettyDate(x.date)}</b><small>{x.oneOff ? <><b style="color:inherit">{x.label}</b> · </> : null}{prettyTime(x.start)} – {prettyTime(x.end)} · {x.people.map((p) => p.name).join(', ')} · room for {x.room} more</small></span>
            <b>Join ›</b>
          </a>
        );
        return (
          <div class="shift"><span><b>{prettyDate(x.date)}</b><small class="muted">{x.oneOff ? <><b style="color:inherit">{x.label}</b> · </> : null}{prettyTime(x.start)} – {prettyTime(x.end)}</small></span><span style="color:var(--olive)">{x.people.map((p) => (p.id === me.id ? `${p.name} (you)` : p.name)).join(', ') || 'Nobody yet'}</span></div>
        );
        })();
        return <div id={`s${i}`} class="stack">{ctx}{card}</div>;
      })}
      {all ? <p class="small muted center">Yellow shifts still need a volunteer. Outlined shifts are covered but have room for one more if you’d like to join.</p> : <>
        {found.length > slots.length ? <a class="btn" href={`/roster?show=${show + 10}#s${show}`}>Show more</a> : null}
        <a class="btn-link center" href="/roster?all=1">See the whole calendar</a>
      </>}
    </PhoneShell>
  ));
});

phone.get('/roster/take', async (c) => {
  const s = c.get('settings');
  const date = c.req.query('date') ?? '';
  const slot = c.req.query('slot') ?? '';
  const def = shiftsForDate(s, date).find((d) => d.id === slot);
  if (!def) return c.redirect('/roster');
  const others = await c.env.DB.prepare('SELECT p.name FROM shift_signups s JOIN people p ON p.id = s.person_id WHERE s.date = ? AND s.slot = ?').bind(date, slot).all<{ name: string }>();
  return render(c, 'Confirm shift', (
    <PhoneShell label="Pick a shift" back="/roster">
      <h1>Is this right?</h1>
      <div class="panel"><b style="font-size:1.375rem">{prettyDate(date, true)}</b><p style="font-size:1.125rem">{def.oneOff ? <><b>{def.label}</b><br /></> : null}{prettyTime(def.start)} – {prettyTime(def.end)}</p>{def.note ? <p>{def.note}</p> : null}<p class="muted">You'll be on with: {(others.results ?? []).map((o) => o.name).join(', ') || 'nobody yet'}</p></div>
      <p class="muted">We'll email you a reminder the day before. If something comes up, tap “I can't make it” here.</p>
      <form method="post" action="/roster/take" class="stack" style="margin-top:auto">
        <input type="hidden" name="date" value={date} /><input type="hidden" name="slot" value={slot} />
        <button class="btn btn-primary btn-big">Yes, put me on</button>
        <a class="btn btn-big" href="/roster">No, choose another</a>
      </form>
    </PhoneShell>
  ));
});

phone.post('/roster/take', async (c) => {
  const f = await form(c);
  const p = c.get('person')!;
  const s = c.get('settings');
  const check = await canSignUp(c.env.DB, s, p.id, !!p.inducted, f.date, f.slot);
  if (!check.ok) return c.redirect(withMsg('/roster', check.reason));
  const def = shiftsForDate(s, f.date).find((d) => d.id === f.slot)!;
  const id = await insertSignupIfRoom(c.env.DB, f.date, f.slot, p.id, 'self', shiftMax(def));
  if (!id) return c.redirect(withMsg('/roster', 'That shift is full now.'));
  await audit(c.env.DB, { personId: p.id, action: 'roster.signup', entity: 'shift_signup', entityId: id, after: f });
  return render(c, 'Thank you', (
    <PhoneShell label="Done" back="/">
      <div class="stack-lg center" style="padding-top:40px">
        <div class="done-icon" aria-hidden="true">✓</div>
        <h1>Thank you, {p.name.split(' ')[0]}!</h1>
        <p>You're on <b>{prettyDate(f.date, true)}, {prettyTime(def.start)} – {prettyTime(def.end)}</b>. It's in the gallery calendar now.</p>
        <a class="btn btn-mustard btn-big" href="/roster">Pick another shift</a>
        <a class="btn-link" href="/">Back to home</a>
      </div>
    </PhoneShell>
  ));
});

// ---------- My shifts: swap, drop, regular, time away ----------
phone.get('/my-shifts', async (c) => {
  const p = c.get('person')!;
  const s = c.get('settings');
  const db = c.env.DB;
  const now = today(s.gallery.timezone);
  await materialiseRegulars(db, s);
  const mine = await db.prepare(`SELECT s.id, s.date, s.slot, s.source, (SELECT status FROM swap_requests w WHERE w.signup_id = s.id AND w.status = 'open') AS swap
     FROM shift_signups s WHERE s.person_id = ? AND s.date >= ? ORDER BY s.date, s.slot`).bind(p.id, now).all<{ id: number; date: string; slot: string; source: string; swap: string | null }>();
  const regs = await db.prepare('SELECT id, weekday, slot, every_weeks FROM regular_shifts WHERE person_id = ? AND active = 1').bind(p.id).all<{ id: number; weekday: number; slot: string; every_weeks: number }>();
  const away = await db.prepare('SELECT id, date_from, date_to, note FROM time_away WHERE person_id = ? AND date_to >= ? ORDER BY date_from').bind(p.id, now).all<{ id: number; date_from: string; date_to: string; note: string | null }>();
  const openSwaps = await db.prepare(`SELECT w.id, s.date, s.slot, p.name FROM swap_requests w JOIN shift_signups s ON s.id = w.signup_id JOIN people p ON p.id = w.requested_by
     WHERE w.status = 'open' AND w.requested_by != ? AND s.date >= ? ORDER BY s.date`).bind(p.id, now).all<{ id: number; date: string; slot: string; name: string }>();
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const whatsOn = await whatsOnBetween(db, now, addDays(now, 120));
  const slotLabel = (date: string, slot: string) => {
    const d = shiftsForDate(s, date).find((x) => x.id === slot);
    return d ? `${d.oneOff ? `${d.label} · ` : ''}${prettyTime(d.start)} – ${prettyTime(d.end)}` : slot;
  };
  const allSlots = [...new Map(s.hours.flatMap((h) => h.shifts).map((x) => [x.id, x])).values()];
  return render(c, 'My shifts', (
    <PhoneShell label="My shifts" back="/">
      <Flash msg={msg(c)} />
      {(openSwaps.results ?? []).length ? (
        <div class="stack" id="cover"><h2>Can you cover one of these?</h2>{(openSwaps.results ?? []).map((w) => (
          <a href={`/swaps/${w.id}/take`} class="shift open"><span><b>{prettyDate(w.date)}</b><small>{slotLabel(w.date, w.slot)} · {w.name} can't make it</small></span><b>Cover it ›</b></a>
        ))}</div>
      ) : null}
      <h1>My shifts</h1>
      {(mine.results ?? []).length === 0 ? <p class="muted">No shifts booked. <a href="/roster">Pick one</a>.</p> : null}
      {(mine.results ?? []).map((m) => (
        <>
        <div class="card stack" style={m.swap ? 'border-color:var(--mustard)' : ''}>
          <div class="row" style="justify-content:space-between"><span><b>{prettyDate(m.date, true)}</b><br /><small>{slotLabel(m.date, m.slot)}{m.source === 'regular' ? ' · regular' : ''}</small></span>{m.swap ? <Pill color="mustard">Asked for cover</Pill> : <Pill color="cream">Booked</Pill>}</div>
          {!m.swap ? (
            <a class="btn btn-sm btn-block" href={`/my-shifts/${m.id}/cant-make-it`}>I can't make it</a>
          ) : (
            <form method="post" action={`/my-shifts/${m.id}/unswap`}><button class="btn btn-sm btn-block">I can make it after all</button></form>
          )}
          {whatsOn.get(m.date)?.length ? <small class="whats-on">Also on: {whatsOn.get(m.date)!.join(' · ')}</small> : null}
        </div>
        </>
      ))}
      <h2 id="regular">My regular shift</h2>
      {(regs.results ?? []).map((r) => (
        <div class="panel row" style="justify-content:space-between">
          <span><b>{r.every_weeks === 1 ? 'Every' : r.every_weeks === 2 ? 'Every 2nd' : `Every ${r.every_weeks}th`} {DAYS[r.weekday]}</b><br /><small>{allSlots.find((x) => x.id === r.slot)?.label ?? r.slot}</small></span>
          <a class="btn btn-sm" href={`/my-shifts/regular/${r.id}/stop`}>Stop</a>
        </div>
      ))}
      <details class="card"><summary style="min-height:44px;display:flex;align-items:center;font-weight:500">+ Add a regular shift</summary>
        <form method="post" action="/my-shifts/regular" class="stack" style="margin-top:10px">
          <label class="field">Day<select name="weekday">{DAYS.map((d, i) => (s.hours[i]?.open ? <option value={i}>{d}</option> : null))}</select></label>
          <label class="field">Shift<select name="slot">{allSlots.map((x) => <option value={x.id}>{x.label}</option>)}</select></label>
          <label class="field">How often<select name="every"><option value="1">Every week</option><option value="2">Every 2nd week</option><option value="4">Every 4th week</option></select></label>
          <label class="field">Starting<input type="date" name="start" value={now} min={now} required /></label>
          <button class="btn btn-primary">Save regular shift</button>
        </form>
      </details>
      <h2 id="away">Time away</h2>
      {(away.results ?? []).map((a) => (
        <form method="post" action={`/my-shifts/away/${a.id}/delete`} class="card row" style="justify-content:space-between"><span><b>{prettyDate(a.date_from)} – {prettyDate(a.date_to)}</b><br /><small>Regular shifts paused{a.note ? ` · ${a.note}` : ''}</small></span><button class="btn btn-sm btn-danger" data-confirm="Remove this time away?" data-confirm-text={`${prettyDate(a.date_from)} to ${prettyDate(a.date_to)}. Your regular shifts are booked again for those days.`} data-confirm-yes="Yes, remove it">Remove</button></form>
      ))}
      <details class="card"><summary style="min-height:44px;display:flex;align-items:center;font-weight:500">+ Add time away</summary>
        <form method="post" action="/my-shifts/away" class="stack" style="margin-top:10px">
          <div class="grid2"><label class="field">From<input type="date" name="from" min={now} required /></label><label class="field">To<input type="date" name="to" min={now} required /></label></div>
          <label class="field">Note (optional)<input name="note" /></label>
          <button class="btn btn-primary">Save</button>
        </form>
      </details>
    </PhoneShell>
  ));
});

async function ownSignup(c: any, id: number) {
  return c.env.DB.prepare('SELECT id, date, slot, person_id, source FROM shift_signups WHERE id = ?').bind(id).first() as Promise<{ id: number; date: string; slot: string; person_id: number; source: string } | null>;
}

/** One question, a yes and a no. Nothing is sent or changed until yes is pressed. */
const Ask = ({ title, when, children, action, yes, no, noHref, danger }: { title: string; when?: any; children?: any; action: string; yes: string; no: string; noHref: string; danger?: boolean }) => (
  <PhoneShell label="My shifts" back="/my-shifts">
    <h1>{title}</h1>
    {when ? <div class="panel" style="font-size:1.25rem">{when}</div> : null}
    {children}
    <form method="post" action={action} class="stack">
      <button class={`btn btn-big ${danger ? 'btn-danger-solid' : 'btn-primary'}`}>{yes}</button>
      <a class="btn btn-big" href={noHref}>{no}</a>
    </form>
  </PhoneShell>
);

function shiftWhen(s: import('../lib/defaults').Settings, date: string, slot: string) {
  const d = shiftsForDate(s, date).find((x) => x.id === slot);
  return <><b>{prettyDate(date, true)}</b><br />{d ? `${prettyTime(d.start)} to ${prettyTime(d.end)}` : null}</>;
}

phone.get('/my-shifts/:id{[0-9]+}/cant-make-it', async (c) => {
  const p = c.get('person')!;
  const s = c.get('settings');
  const row = await ownSignup(c, Number(c.req.param('id')));
  if (!row || row.person_id !== p.id || row.date < today(s.gallery.timezone)) return c.redirect('/my-shifts');
  const phoneNo = s.gallery.coordinator_phone;
  return render(c, "I can't make it", (
    <Ask title="Ask someone to cover this shift?" when={shiftWhen(s, row.date, row.slot)} action={`/my-shifts/${row.id}/swap`} yes="Yes, ask for cover" no="No, keep my shift" noHref="/my-shifts">
      <p style="font-size:1.125rem">We will email the other volunteers. The shift stays yours until someone says yes.</p>
      {canDrop(s, row.date).ok
        ? <p><a href={`/my-shifts/${row.id}/drop`}>Or just take me off this shift</a></p>
        : <p>If nobody can cover it, call the roster coordinator{phoneNo ? <>: <a href={`tel:${phoneNo.replace(/[^+\d]/g, '')}`}>{phoneNo}</a></> : '.'}</p>}
    </Ask>
  ));
});

phone.get('/my-shifts/:id{[0-9]+}/drop', async (c) => {
  const p = c.get('person')!;
  const s = c.get('settings');
  const row = await ownSignup(c, Number(c.req.param('id')));
  if (!row || row.person_id !== p.id) return c.redirect('/my-shifts');
  const check = canDrop(s, row.date);
  if (!check.ok) return c.redirect(withMsg('/my-shifts', check.reason));
  return render(c, 'Take me off', (
    <Ask title="Take you off this shift?" when={shiftWhen(s, row.date, row.slot)} action={`/my-shifts/${row.id}/drop`} yes="Yes, take me off" no="No, keep my shift" noHref="/my-shifts" danger>
      <p style="font-size:1.125rem">The shift goes back on the list for someone else to pick up.</p>
    </Ask>
  ));
});

phone.get('/my-shifts/regular/:id{[0-9]+}/stop', async (c) => {
  const r = await c.env.DB.prepare('SELECT id, weekday FROM regular_shifts WHERE id = ? AND person_id = ? AND active = 1').bind(Number(c.req.param('id')), c.get('person')!.id).first<{ id: number; weekday: number }>();
  if (!r) return c.redirect('/my-shifts');
  const day = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][r.weekday];
  return render(c, 'Stop regular shift', (
    <Ask title={`Stop your regular ${day} shift?`} action={`/my-shifts/regular/${r.id}/stop`} yes="Yes, stop it" no="No, keep it" noHref="/my-shifts" danger>
      <p style="font-size:1.125rem">You come off all your future {day} regular shifts. Any in the next few days stay booked.</p>
    </Ask>
  ));
});

phone.get('/swaps/:id{[0-9]+}/take', async (c) => {
  const s = c.get('settings');
  const w = await c.env.DB.prepare(`SELECT w.id, s.date, s.slot, p.name FROM swap_requests w JOIN shift_signups s ON s.id = w.signup_id JOIN people p ON p.id = w.requested_by WHERE w.id = ? AND w.status = 'open'`).bind(Number(c.req.param('id'))).first<{ id: number; date: string; slot: string; name: string }>();
  if (!w) return c.redirect(withMsg('/my-shifts', 'Someone has already taken that shift.'));
  return render(c, 'Cover a shift', (
    <Ask title={`Cover this shift for ${w.name.split(' ')[0]}?`} when={shiftWhen(s, w.date, w.slot)} action={`/swaps/${w.id}/take`} yes="Yes, I'll do it" no="No, go back" noHref="/my-shifts" />
  ));
});

phone.post('/my-shifts/:id/drop', async (c) => {
  const p = c.get('person')!;
  const s = c.get('settings');
  const row = await ownSignup(c, Number(c.req.param('id')));
  if (!row || row.person_id !== p.id) return c.redirect('/my-shifts');
  const check = canDrop(s, row.date);
  if (!check.ok) return c.redirect(withMsg('/my-shifts', check.reason));
  await removeSignup(c.env.DB, row);
  await audit(c.env.DB, { personId: p.id, action: 'roster.drop', entity: 'shift_signup', entityId: row.id, before: row });
  return c.redirect(withMsg('/my-shifts', `You are off the shift on ${prettyDate(row.date)}.`));
});

phone.post('/my-shifts/:id/swap', async (c) => {
  const p = c.get('person')!;
  const s = c.get('settings');
  const row = await ownSignup(c, Number(c.req.param('id')));
  if (!row || row.person_id !== p.id) return c.redirect('/my-shifts');
  if (row.date < today(s.gallery.timezone)) return c.redirect(withMsg('/my-shifts', 'That shift has already passed.'));
  // Was this shift already offered in the last 24 hours (then cancelled)? If so, don't email everyone again.
  const recent = await c.env.DB.prepare(`SELECT 1 FROM swap_requests WHERE signup_id = ? AND created_at > datetime('now', '-1 day') LIMIT 1`).bind(row.id).first();
  // One open request per shift. Done in one statement so a double tap can't make two.
  const ins = await c.env.DB.prepare(`INSERT INTO swap_requests (signup_id, requested_by) SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM swap_requests WHERE signup_id = ? AND status = 'open')`)
    .bind(row.id, p.id, row.id).run();
  if (!ins.meta.changes) return c.redirect(withMsg('/my-shifts', 'You have already asked for cover for this shift.'));
  if (recent) return c.redirect(withMsg('/my-shifts', 'You are asking for cover again. Everyone was already emailed about this shift today, so no new email was sent.'));
  const def = shiftsForDate(s, row.date).find((d) => d.id === row.slot);
  const to = await recipientsFor(c.env.DB, ['volunteer']);
  await sendTemplate(c.env, s, to.filter((e) => e !== p.email), 'swap', { name: p.name, shift: `${prettyDate(row.date, true)}, ${def ? prettyTime(def.start) + ' – ' + prettyTime(def.end) : ''}`, link: `${c.env.BASE_URL}/my-shifts` }, { optional: 'swap' });
  return c.redirect(withMsg('/my-shifts', 'The other volunteers have been emailed. The shift stays yours until someone says yes.'));
});

phone.post('/my-shifts/:id/unswap', async (c) => {
  const p = c.get('person')!;
  await c.env.DB.prepare(`UPDATE swap_requests SET status = 'cancelled' WHERE signup_id = ? AND requested_by = ? AND status = 'open'`).bind(Number(c.req.param('id')), p.id).run();
  return c.redirect('/my-shifts');
});

phone.post('/swaps/:id/take', async (c) => {
  const p = c.get('person')!;
  const s = c.get('settings');
  const db = c.env.DB;
  const w = await db.prepare(`SELECT w.id, w.signup_id, w.requested_by, s.date, s.slot, s.source FROM swap_requests w JOIN shift_signups s ON s.id = w.signup_id WHERE w.id = ? AND w.status = 'open'`).bind(Number(c.req.param('id'))).first<{ id: number; signup_id: number; requested_by: number; date: string; slot: string; source: string }>();
  if (!w) return c.redirect(withMsg('/my-shifts', 'Someone has already taken that shift.'));
  if (w.date < today(s.gallery.timezone)) return c.redirect(withMsg('/my-shifts', 'That shift has already passed.'));
  const clash = await db.prepare('SELECT 1 FROM shift_signups WHERE date = ? AND slot = ? AND person_id = ?').bind(w.date, w.slot, p.id).first();
  if (clash) return c.redirect(withMsg('/my-shifts', 'You’re already on that shift.'));
  const blocked = await volunteerBlocked(db, s, p.id);
  if (blocked) return c.redirect(withMsg('/my-shifts', blocked));
  // Same rule as picking up a shift: new volunteers need an experienced volunteer alongside them.
  if (s.roster.require_induction_for_solo && !p.inducted) {
    const others = await db.prepare(`SELECT p.inducted FROM shift_signups x JOIN people p ON p.id = x.person_id WHERE x.date = ? AND x.slot = ? AND x.id != ?`).bind(w.date, w.slot, w.signup_id).all<{ inducted: number }>();
    if (!(others.results ?? []).some((o) => o.inducted)) return c.redirect(withMsg('/my-shifts', 'Until the committee signs you off, you can only take shifts where an experienced volunteer is also rostered.'));
  }
  // Conditional update so two people can't take the same swap.
  const upd = await db.prepare(`UPDATE swap_requests SET status = 'taken', taken_by = ? WHERE id = ? AND status = 'open'`).bind(p.id, w.id).run();
  if (!upd.meta.changes) return c.redirect(withMsg('/my-shifts', 'Someone has just taken that shift.'));
  await db.prepare(`UPDATE shift_signups SET person_id = ?, source = 'swap' WHERE id = ?`).bind(p.id, w.signup_id).run();
  // If it was the requester's regular shift, remember they're off that day so it isn't added back.
  if (w.source === 'regular') {
    const reg = await db.prepare('SELECT id FROM regular_shifts WHERE person_id = ? AND slot = ? AND weekday = ? AND active = 1').bind(w.requested_by, w.slot, weekday(w.date)).first<{ id: number }>();
    if (reg) await db.prepare('INSERT OR IGNORE INTO regular_skips (regular_id, date) VALUES (?, ?)').bind(reg.id, w.date).run();
  }
  await audit(db, { personId: p.id, action: 'roster.swap', entity: 'swap_request', entityId: w.id, after: { from: w.requested_by, to: p.id } });
  const req = await db.prepare('SELECT email, name FROM people WHERE id = ?').bind(w.requested_by).first<{ email: string; name: string }>();
  if (req?.email) {
    const { sendEmail } = await import('../lib/email');
    await sendEmail(c.env, s, req.email, `${p.name} took your shift`, `Hi ${req.name},\n\n${p.name} has taken your shift on ${prettyDate(w.date, true)}. You're free that day.`);
  }
  return c.redirect(withMsg('/my-shifts', `${prettyDate(w.date)} is now yours.`));
});

phone.post('/my-shifts/regular', async (c) => {
  const p = c.get('person')!;
  const f = await form(c);
  // Anchor = first matching weekday on/after the start date
  let d = f.start;
  while (weekday(d) !== Number(f.weekday)) d = addDays(d, 1);
  await c.env.DB.prepare('INSERT INTO regular_shifts (person_id, weekday, slot, every_weeks, anchor_date) VALUES (?, ?, ?, ?, ?)').bind(p.id, Number(f.weekday), f.slot, Number(f.every) || 1, d).run();
  await materialiseRegulars(c.env.DB, c.get('settings'));
  return c.redirect(withMsg('/my-shifts', 'Regular shift saved. Matching shifts have been added to your list. If any of those days were already full, they were left off.'));
});

phone.post('/my-shifts/regular/:id/stop', async (c) => {
  const p = c.get('person')!;
  const s = c.get('settings');
  const id = Number(c.req.param('id'));
  await c.env.DB.prepare('UPDATE regular_shifts SET active = 0 WHERE id = ? AND person_id = ?').bind(id, p.id).run();
  // Remove future regular sign-ups that are outside the drop deadline window.
  const cutoff = addDays(today(s.gallery.timezone), s.roster.drop_days_before);
  await c.env.DB.prepare(`DELETE FROM swap_requests WHERE signup_id IN (SELECT id FROM shift_signups WHERE person_id = ? AND source = 'regular' AND date >= ?)`).bind(p.id, cutoff).run();
  await c.env.DB.prepare(`DELETE FROM shift_signups WHERE person_id = ? AND source = 'regular' AND date >= ?`).bind(p.id, cutoff).run();
  return c.redirect(withMsg('/my-shifts', 'Regular shift stopped. Shifts in the next few days stay booked.'));
});

phone.post('/my-shifts/away', async (c) => {
  const p = c.get('person')!;
  const s = c.get('settings');
  const f = await form(c);
  if (!f.from || !f.to || f.to < f.from) return c.redirect(withMsg('/my-shifts', 'Please check the dates.'));
  await c.env.DB.prepare('INSERT INTO time_away (person_id, date_from, date_to, note) VALUES (?, ?, ?, ?)').bind(p.id, f.from, f.to, f.note || null).run();
  const cutoff = addDays(today(s.gallery.timezone), s.roster.drop_days_before);
  await c.env.DB.prepare(`DELETE FROM swap_requests WHERE signup_id IN (SELECT id FROM shift_signups WHERE person_id = ? AND source = 'regular' AND date BETWEEN ? AND ? AND date >= ?)`).bind(p.id, f.from, f.to, cutoff).run();
  await c.env.DB.prepare(`DELETE FROM shift_signups WHERE person_id = ? AND source = 'regular' AND date BETWEEN ? AND ? AND date >= ?`).bind(p.id, f.from, f.to, cutoff).run();
  return c.redirect(withMsg('/my-shifts', 'Time away saved. Your regular shifts are paused for those dates.'));
});

phone.post('/my-shifts/away/:id/delete', async (c) => {
  await c.env.DB.prepare('DELETE FROM time_away WHERE id = ? AND person_id = ?').bind(Number(c.req.param('id')), c.get('person')!.id).run();
  await materialiseRegulars(c.env.DB, c.get('settings'));
  return c.redirect(withMsg('/my-shifts', 'Time away removed.'));
});

// ---------- Membership ----------
phone.get('/membership', async (c) => {
  const p = c.get('person')!;
  const s = c.get('settings');
  const now = today(s.gallery.timezone);
  const { member: m, status } = await personStatus(c.env.DB, s, p);
  const q = m ? quote(s, m, now) : null;
  return render(c, 'Membership', (
    <PhoneShell label="Membership" back="/">
      <Flash msg={msg(c)} />
      {m && status ? <>
        <div class="panel stack">
          <span class="eyebrow" style="color:var(--olive)">Member {m.member_no}</span>
          <b style="font-size:1.375rem">{status === 'lapsed' || status === 'overdue' ? 'Your membership needs renewing' : STATUS_LABEL[status]}</b>
          {m.honorary ? <p>Thank you for your outstanding service to the arts.</p> : m.paid_until ? <p>Paid until {prettyDate(m.paid_until, true)}.{status === 'overdue' ? ` Membership ends on ${prettyDate(lapseDate(m.paid_until, s.membership.grace_months), true)} if it isn't renewed.` : ''}</p> : null}
        </div>
        {!m.honorary && q && !m.ended_at && !m.declined_at ? (
          <div class="card stack">
            <h2>{m.paid_until ? 'Renew' : 'Pay your subscription'}</h2>
            <p><b style="font-size:1.375rem">{money(q.amount)}</b> covers {prettyDate(q.from)} – {prettyDate(q.to, true)}{q.proRata ? ` (${q.months} months)` : ''}.</p>
            <p style="white-space:pre-line">{howToPay(s, m.member_no)}</p>
            <p class="small muted">Use your member number {m.member_no} as the reference so the treasurer can match it.</p>
          </div>
        ) : null}
        {m.ended_at || m.declined_at ? <p>Please talk to the committee about your membership.</p> : null}
      </> : (
        <form method="post" action="/membership/join" class="stack">
          <h1>Join the Arts Centre</h1>
          <p>{s.membership.join_note}</p>
          <label class="field">Name<input name="name" value={p.name} required /></label>
          <label class="field">Address<input name="address" autocomplete="street-address" /></label>
          <label class="field">Town<input name="town" required autocomplete="address-level2" /></label>
          <label class="field">Type<select name="type">{s.membership.types.map((t) => <option value={t.id}>{t.name}, {money(t.fee_cents)} a year</option>)}</select></label>
          <p class="small muted">If you join part-way through the year you pay for the months left.</p>
          <button class="btn btn-primary btn-big">Apply to join</button>
        </form>
      )}
    </PhoneShell>
  ));
});

phone.post('/membership/join', async (c) => {
  const p = c.get('person')!;
  const s = c.get('settings');
  const f = await form(c);
  const existing = await personStatus(c.env.DB, s, p);
  if (existing.member) return c.redirect('/membership');
  if (!f.name || !f.town) return c.redirect(withMsg('/membership', 'Please give your name and town.'));
  const m = await createMember(c, { ...f, email: p.email ?? '', phone: p.phone ?? '' }, p.id, 'portal');
  await c.env.DB.prepare('UPDATE members SET person_id = ? WHERE id = ?').bind(p.id, m.id).run();
  const q = quote(s, m, today(s.gallery.timezone));
  if (p.email) await sendTpl(c.env, s, p.email, 'membership_received', { name: m.name.split(' ')[0], member_no: m.member_no, amount: money(q.amount), until: prettyDate(q.to, true), how_to_pay: howToPay(s, m.member_no) });
  return c.redirect(withMsg('/membership', `Your member number is ${m.member_no}. The committee will approve your application at its next meeting.`));
});

// ---------- Messages (phone) ----------
phone.get('/messages', async (c) => {
  const tab = c.req.query('tab') === 'committee' ? 'committee' : 'shift';
  return render(c, 'Messages', (
    <PhoneShell label="Messages" back="/">
      <Flash msg={msg(c)} />
      <MessageList c={c} tab={tab} base="/messages" compact />
    </PhoneShell>
  ));
});
phone.post('/messages', async (c) => postMessage(c, c.get('person')!.id, '/messages'));
phone.post('/messages/:id/edit', async (c) => editMessage(c, c.get('person')!.id, '/messages'));
phone.post('/messages/:id/delete', async (c) => deleteMessage(c, c.get('person')!.id, '/messages'));
phone.post('/messages/:id/done', async (c) => markDone(c, c.get('person')!.id, '/messages'));

// ---------- Guides ----------
phone.get('/contacts', async (c) => render(c, 'Contacts', (
  <PhoneShell label="Contacts" back="/guides">
    <h1>Contacts</h1>
    <ContactsList c={c} base="/contacts" />
  </PhoneShell>
)));

phone.get('/guides', async (c) => {
  const p = c.get('person')!;
  const s = c.get('settings');
  const list = await guidesFor(c.env.DB, p.id);
  const must = list.filter((g) => g.must_read);
  const left = must.filter((g) => g.state !== 'read').length;
  const q = (c.req.query('q') ?? '').toLowerCase();
  const cat = c.req.query('cat');
  const shown = list.filter((g) => (!q || g.title.toLowerCase().includes(q)) && (!cat || g.category === cat));
  return render(c, 'Help', (
    <PhoneShell label="Help" back="/">
      <h1>Help</h1>
      {s.gallery.coordinator_phone ? <a class="home-btn go" href={`tel:${s.gallery.coordinator_phone.replace(/[^+\d]/g, '')}`}>Call the roster coordinator</a> : null}
      <a class="home-btn" href="/contacts">Contacts</a>
      {left ? <h2>Please read</h2> : null}
      {must.filter((g) => g.state !== 'read').map((g) => (
        <a class="shift" href={`/guides/${g.id}`} style={g.state !== 'read' ? 'border:1.5px solid var(--red)' : ''}>
          <span><b>{g.title}</b><small class="muted">{g.state === 'read' ? 'You read this' : g.state === 'updated' ? 'Changed since you read it' : 'Not read yet'}</small></span>
          <Pill color={g.state === 'read' ? 'cream' : 'red'}>{g.state === 'read' ? 'Read' : g.state === 'updated' ? 'Updated' : 'New'}</Pill>
        </a>
      ))}
      <h2>How do I…?</h2>
      <form method="get" class="row"><label class="visually-hidden" for="q">Search the guides</label><input id="q" name="q" placeholder="Search the guides" value={c.req.query('q') ?? ''} class="grow" /><button class="btn btn-sm">Search</button></form>
      {shown.filter((g) => !g.must_read || g.state === 'read' || q || cat).map((g) => <a class="shift" href={`/guides/${g.id}`}><span><b>{g.title}</b><small class="muted">{g.category}</small></span><span>›</span></a>)}
    </PhoneShell>
  ));
});

phone.get('/guides/:id', async (c) => {
  const p = c.get('person')!;
  const g = await guideBody(c, Number(c.req.param('id')), p.id);
  if (!g) return c.redirect('/guides');
  return render(c, g.title, (
    <PhoneShell label="Help" back="/guides">
      <h1>{g.title}</h1>
      <p class="small muted">Version {g.version} · updated {prettyStamp(g.updated_at, c.get('settings').gallery.timezone)}</p>
      {g.state === 'updated' && g.changes_note ? <div class="panel" style="background:var(--mustard)"><b>What's changed</b><p>{g.changes_note}</p></div> : null}
      <article class="guide" style="font-size:1.0625rem;line-height:1.7" dangerouslySetInnerHTML={{ __html: g.html }} />
      {g.must_read ? (
        g.state === 'read' ? <p class="center" style="color:var(--olive);font-weight:500">✓ You confirmed you read this version</p> : (
          <form method="post" action={`/guides/${g.id}/read`}><button class="btn btn-primary btn-big btn-block">I've read and understood this</button></form>
        )
      ) : null}
    </PhoneShell>
  ));
});

phone.post('/guides/:id/read', async (c) => {
  const p = c.get('person')!;
  await ackGuide(c.env.DB, Number(c.req.param('id')), p.id);
  // More to read: back to the list. Last one done: new volunteers go back to Getting started, everyone else home.
  if ((await mustReadCount(c.env.DB, p.id)) > 0) return c.redirect('/guides');
  return c.redirect(withMsg(p.inducted ? '/' : '/getting-started', 'All must-reads done. Thanks.'));
});

// ---------- Induction ----------
phone.get('/getting-started', async (c) => {
  const p = c.get('person')!;
  const s = c.get('settings');
  const done = new Set(((await c.env.DB.prepare('SELECT step FROM induction_steps WHERE person_id = ?').bind(p.id).all<{ step: string }>()).results ?? []).map((r) => r.step));
  const steps = s.induction.steps;
  const n = steps.filter((x) => done.has(x.id)).length;
  const ownLeft = await ownInductionStepsLeft(c.env.DB, steps, p.id);
  return render(c, 'Getting started', (
    <PhoneShell label="Getting started" back="/" footer={p.inducted ? 'You are signed off for solo shifts.' : 'You can pick up shifts alongside an experienced volunteer now. Solo shifts open once the committee signs you off.'}>
      <h1>Welcome to Rain Moth, {p.name.split(' ')[0]}</h1>
      <p>Finish these steps before your first solo shift. {n} of {steps.length} done.</p>
      <div style="height:8px;border-radius:999px;background:var(--line)"><div style={`height:8px;border-radius:999px;background:var(--olive);width:${Math.round((n / Math.max(1, steps.length)) * 100)}%`} /></div>
      <Flash msg={msg(c)} />
      {steps.map((st, i) => (
        <div class="card row">
          <span class="badge" style={`width:32px;height:32px;${done.has(st.id) ? 'background:var(--olive)' : 'background:#fff;color:var(--ink);border:2px solid var(--ink)'}`}>{done.has(st.id) ? '✓' : i + 1}</span>
          <span class="grow"><b>{st.title}</b><br /><small class="muted">{done.has(st.id) ? 'Done' : st.text}</small></span>
        </div>
      ))}
      {!done.has('details') ? (
        <form method="post" action="/getting-started/details" class="card stack">
          <h2>Your details</h2>
          <label class="field">Mobile<input type="tel" name="phone" value={p.phone ?? ''} required /></label>
          <label class="field">Emergency contact (name and phone)<input name="emergency" required /></label>
          <button class="btn btn-primary">Save my details</button>
        </form>
      ) : null}
      {!done.has('guides') ? <a class={`btn${done.has('details') ? ' btn-primary' : ''}`} href="/guides">Read the guides</a> : null}
      <a class={`btn${ownLeft ? '' : ' btn-primary'}`} href="/">Go to home</a>
    </PhoneShell>
  ));
});

phone.post('/getting-started/details', async (c) => {
  const p = c.get('person')!;
  const f = await form(c);
  await c.env.DB.prepare('UPDATE people SET phone = ?, emergency_contact = ? WHERE id = ?').bind(f.phone, f.emergency, p.id).run();
  await c.env.DB.prepare(`INSERT OR IGNORE INTO induction_steps (person_id, step) VALUES (?, 'details')`).bind(p.id).run();
  return c.redirect(withMsg('/getting-started', 'Details saved.'));
});

// ---------- My email settings ----------
const AREA_TITLE: Record<string, string> = { volunteer: 'Volunteering', committee: 'Committee' };

/** The on/off list. Used on the person's own settings page and on their committee page. */
export function EmailPrefsFields({ prefs, areas }: { prefs: Record<string, boolean>; areas: Area[] }) {
  const groups = (['volunteer', 'committee'] as const).filter((a) => areas.includes(a));
  return (
    <>
      {groups.map((g) => (
        <div class="card">
          <h2 style="margin:0 0 4px">{AREA_TITLE[g]}</h2>
          {OPTIONAL_EMAILS.filter((o) => o.area === g).map((o) => (
            <label class="switch-row">
              <span><b>{o.label}</b><small>{o.hint}</small></span>
              <input type="checkbox" name={`pref_${o.key}`} value="1" checked={prefs[o.key] !== false} />
            </label>
          ))}
        </div>
      ))}
    </>
  );
}

/** Read the ticked boxes back into prefs. Only kinds shown on the form change. */
export function prefsFromForm(f: Record<string, string>, before: Record<string, boolean>, areas: Area[]) {
  const out = { ...before };
  for (const o of OPTIONAL_EMAILS) {
    if (!areas.includes(o.area as Area)) continue;
    if (f[`pref_${o.key}`]) delete out[o.key];
    else out[o.key] = false;
  }
  return out;
}

phone.get('/settings', async (c) => {
  const p = c.get('person')!;
  const s = c.get('settings');
  const areas = areasFor(permissionsOf(p, s));
  const row = await c.env.DB.prepare('SELECT email_prefs FROM people WHERE id = ?').bind(p.id).first<{ email_prefs: string }>();
  const prefs = parsePrefs(row?.email_prefs);
  const hasOptional = areas.includes('volunteer') || areas.includes('committee');
  return render(c, 'My email settings', (
    <PhoneShell label="Emails" back="/">
      <h1>Emails I get</h1>
      <p class="muted">Emails go to {p.email}. Untick the ones you don't want.</p>
      <Flash msg={msg(c)} />
      {hasOptional ? (
        <form method="post" class="stack">
          <EmailPrefsFields prefs={prefs} areas={areas} />
          <button class="btn btn-primary btn-big">Save</button>
        </form>
      ) : null}
      <div class="notice notice-info">
        Always sent: sign-in codes, membership and payment emails{areas.includes('artist') ? ', emails about your artwork and payments' : ''}{areas.includes('volunteer') ? ', and messages about your own shifts (for example when someone takes your shift)' : ''}.
        {areas.includes('committee') ? ' Committee alerts (such as gallery not opened, takings differences and incidents) go by role. To change who gets them, change roles or Settings › Who gets alerts.' : ''}
      </div>
    </PhoneShell>
  ));
});

phone.post('/settings', async (c) => {
  const p = c.get('person')!;
  const areas = areasFor(permissionsOf(p, c.get('settings')));
  const row = await c.env.DB.prepare('SELECT email_prefs FROM people WHERE id = ?').bind(p.id).first<{ email_prefs: string }>();
  const before = parsePrefs(row?.email_prefs);
  const after = prefsFromForm(await form(c), before, areas);
  await c.env.DB.prepare('UPDATE people SET email_prefs = ? WHERE id = ?').bind(JSON.stringify(after), p.id).run();
  await audit(c.env.DB, { personId: p.id, action: 'email_prefs.update', entity: 'person', entityId: p.id, before, after });
  return c.redirect(withMsg('/settings', 'Email settings saved.'));
});
