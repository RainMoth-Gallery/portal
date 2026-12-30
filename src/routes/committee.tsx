/** @jsxImportSource hono/jsx */
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../env';
import { render, form, msg, withMsg } from '../lib/page';
import { CommitteeShell, AddForm, Flash, Pill } from '../views/ui';
import { requireSignIn, requirePerm, can, endAllSessions, createLoginToken, canEditRoles, canManagePerson, canRestorePerson, EVERYDAY_ROLES } from '../lib/auth';
import { buildRoster, materialiseRegulars, shiftsForDate, insertSignupIfRoom, removeSignup, closureFor, whatsOnBetween } from '../lib/roster';
import { shiftMax, type Settings } from '../lib/defaults';
import { today, addDays, startOfWeek, prettyDate, prettyStamp, prettyTime, dayName, monthName, weekday, daysBetween } from '../lib/time';
import { money, toCents, artistShare } from '../lib/money';
import { comingUp, type ComingUp, type ComingUpRows } from '../lib/comingup';
import { tinBalance } from '../lib/cash';
import { audit } from '../lib/audit';
import { websiteProblem, canUse as canUseWebsite } from './website';
import { upcomingEvents } from '../lib/website';
import { sendTemplate, sendEmail, recipientsFor } from '../lib/email';
import { randomDigits, sha256 } from '../lib/crypto';
import { isoIn } from '../lib/time';
import { MessageList, postMessage, editMessage, deleteMessage, markDone } from './shared';
import { ContactsList } from './contacts';
import { personStatus, memberStatus, STATUS_LABEL, GOOD_STANDING } from '../lib/membership';
import type { Child } from 'hono/jsx';
import { serveUpload } from '../lib/uploads';

export const committee = new Hono<AppEnv>();
committee.use('*', requireSignIn, requirePerm('committee.view'));

type C = Context<AppEnv>;
const me = (c: C) => c.get('person')!;
const edit = (c: C) => can(c, 'committee.edit') || can(c, 'roster.manage');
const csvCell = (v: unknown) => {
  let s = v == null ? '' : String(v);
  // Text starting with = + - @ would run as a formula in Excel, so it is marked as plain text.
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function toCsv(rows: Record<string, unknown>[]): string {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  return [cols.join(','), ...rows.map((r) => cols.map((k) => csvCell(r[k])).join(','))].join('\n');
}

// ---------- Shared queries ----------
/** Volunteers who started a shift and never ended it (yesterday or earlier, or more than 8 hours ago). */
async function shiftAlerts(db: D1Database, now: string) {
  return (await db.prepare(`SELECT l.id, l.date, l.slot, l.started_at, p.name, p.phone FROM shift_logs l JOIN people p ON p.id = l.person_id
     WHERE l.ended_at IS NULL AND l.marked_safe_by IS NULL AND (l.date < ? OR l.started_at < datetime('now', '-8 hours')) ORDER BY l.date`).bind(now).all<any>()).results ?? [];
}
async function artistPayoutsDue(db: D1Database) {
  return (await db.prepare(`SELECT i.artist_id, a.name, a.email, GROUP_CONCAT(l.id) AS line_ids, GROUP_CONCAT(i.code || ' ' || i.title, '; ') AS items,
      SUM(l.price_cents * l.qty) AS gross, SUM(ROUND(l.price_cents * l.qty * (100 - COALESCE(i.commission_pct, 0)) / 100.0)) AS owed,
      (SELECT last4 FROM artist_bank b WHERE b.person_id = i.artist_id) AS last4, (SELECT verified_at FROM artist_bank b WHERE b.person_id = i.artist_id) AS verified
    FROM sale_lines l JOIN sales s ON s.id = l.sale_id JOIN items i ON i.id = l.item_id JOIN people a ON a.id = i.artist_id
    WHERE s.status = 'ok' AND i.artist_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM payouts p, json_each(p.sale_line_ids) j WHERE j.value = l.id)
    GROUP BY i.artist_id ORDER BY a.name`).all<any>()).results ?? [];
}
async function inductionPending(db: D1Database) {
  return (await db.prepare(`SELECT p.id, p.name, (SELECT COUNT(*) FROM induction_steps i WHERE i.person_id = p.id) AS steps FROM people p WHERE p.active = 1 AND p.inducted = 0 AND p.roles LIKE '%volunteer%' ORDER BY p.name`).all<any>()).results ?? [];
}

/** Only follow a "back to" address inside the committee pages. */
export function backOr(f: Record<string, string>, fallback: string): string {
  const b = f.back ?? '';
  return b.startsWith('/committee') && !b.startsWith('//') ? b : fallback;
}

/** The 7-week roster strip (last week, this week and 5 more). */
async function RosterStrip({ c, weeksAhead = 5 }: { c: C; weeksAhead?: number }) {
  const s = c.get('settings');
  const db = c.env.DB;
  const now = today(s.gallery.timezone);
  await materialiseRegulars(db, s);
  const from = addDays(startOfWeek(now), -7);
  const to = addDays(from, 7 * (weeksAhead + 2) - 1);
  const days = await buildRoster(db, s, from, to);
  const weeks: (typeof days)[] = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
  return (
    <>
      <div class="roster-strip" id="strip" tabindex={0} role="region" aria-label="Roster, scroll sideways for other weeks">
        <div class="weeks">
          {weeks.map((w, wi) => (
            <div class="week" id={w.some((d) => d.date === startOfWeek(now)) ? 'thisweek' : undefined}>
              <b class="small">{wi === 0 ? 'Last week · ' : ''}Week of {prettyDate(w[0].date)}</b>
              {w.map((d) => (
                <div class={`day ${d.date === now ? 'today' : ''} ${d.closed || !d.slots.length ? 'closed' : ''}`}>
                  <small><b>{dayName(d.date, true)}</b> {Number(d.date.slice(8))}</small>
                  {d.whatsOn.map((t) => <small class="whats-on">{t}</small>)}
                  {d.closed ? <small class="muted">{d.closureReason ?? 'Closed'}</small> : null}
                  {!d.closed && !d.slots.length ? <small class="muted">Closed</small> : null}
                  {!d.closed ? d.slots.map((x) => (
                    edit(c) && !x.past ? (
                      <a class={`chip ${x.open > 0 ? 'open' : ''}`} href={`/committee/roster/shift?date=${x.date}&slot=${encodeURIComponent(x.slot)}`} title="Change who is on this shift"><span>{x.label}</span><span>{x.people.map((p) => p.name.split(' ')[0]).join(', ') || 'Needs someone'}</span></a>
                    ) : (
                      <span class={`chip ${x.open > 0 ? (x.past ? 'missed' : 'open') : ''}`}><span>{x.label}</span><span>{x.people.map((p) => p.name.split(' ')[0]).join(', ') || (x.past ? 'Nobody' : 'Needs someone')}</span></span>
                    )
                  )) : null}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
      <script dangerouslySetInnerHTML={{ __html: `(function(){var s=document.getElementById('strip'),t=document.getElementById('thisweek');if(s&&t)s.scrollLeft=t.offsetLeft-120-236;})();` }} />
    </>
  );
}

/** One line on the To do page: what's waiting, and the one button that deals with it. */
const Todo = ({ title, detail, urgent, children }: { title: Child; detail?: Child; urgent?: boolean; children?: Child }) => (
  <div class={`todo ${urgent ? 'urgent' : ''}`}><div><b>{title}</b>{detail ? <small class="muted">{detail}</small> : null}</div><div class="row">{children}</div></div>
);

// ---------- To do (committee home) ----------
committee.get('/', async (c) => {
  const { rememberArea } = await import('./phone');
  rememberArea(c, 'committee');
  const s = c.get('settings');
  const db = c.env.DB;
  const tz = s.gallery.timezone;
  const now = today(tz);
  await materialiseRegulars(db, s);
  const days = await buildRoster(db, s, now, addDays(now, 13));
  const openSlots = days.flatMap((d) => d.slots.map((x) => ({ ...x, date: d.date }))).filter((x) => x.open > 0 && !x.past);
  const alerts = await shiftAlerts(db, now);
  const reportsVisible = can(c, 'incidents.view') ? '' : `AND kind != 'incident'`;
  const reports = (await db.prepare(`SELECT r.id, r.kind, r.description, r.created_at, r.status FROM reports r WHERE status IN ('open', 'booked') ${reportsVisible} ORDER BY r.created_at`).all<any>()).results ?? [];
  const apps = can(c, 'applications') ? (await db.prepare(`SELECT COUNT(*) AS n FROM applications WHERE status = 'new'`).first<{ n: number }>())?.n ?? 0 : 0;
  const memberRows = (await db.prepare(`SELECT * FROM members WHERE declined_at IS NULL AND ended_at IS NULL`).all<any>()).results ?? [];
  const waitingMembers = memberRows.filter((m: any) => ['applied', 'applied_paid', 'reinstate'].includes(memberStatus(m, now, s.membership.grace_months)));
  const pending = await inductionPending(db);
  const money_ = can(c, 'money.view');
  const payouts = money_ ? await artistPayoutsDue(db) : [];
  const diffs = money_ ? (await db.prepare(`SELECT COUNT(*) AS n FROM shift_logs WHERE ended_at IS NOT NULL AND date >= ? AND (ABS(COALESCE(cash_counted_cents,0) - COALESCE(cash_expected_cents,0)) > 0 OR ABS(COALESCE(eftpos_slip_cents,0) - COALESCE(eftpos_expected_cents,0)) > 0)`).bind(addDays(now, -14)).first<{ n: number }>())?.n ?? 0 : 0;
  const wwccDue = can(c, 'registers') ? (await db.prepare(`SELECT COUNT(*) AS n FROM wwcc w JOIN people p ON p.id = w.person_id WHERE p.active = 1 AND w.reverify_by IS NOT NULL AND w.reverify_by < ?`).bind(addDays(now, 60)).first<{ n: number }>())?.n ?? 0 : 0;
  const web = can(c, 'committee.edit') || can(c, 'website.publish') ? (await db.prepare(`SELECT w.id, w.title, w.action, p.name FROM website_changes w LEFT JOIN people p ON p.id = w.created_by WHERE w.status = 'waiting' ORDER BY w.updated_at`).all<any>()).results ?? [] : [];
  const webProblem = can(c, 'settings.edit') ? await websiteProblem(db) : null;
  const msgs = (await db.prepare(`SELECT COUNT(*) AS n FROM messages m WHERE m.audience = 'committee' AND m.deleted_at IS NULL AND m.done_at IS NULL AND m.author_id != ? AND NOT EXISTS (SELECT 1 FROM message_reads r WHERE r.message_id = m.id AND r.person_id = ?)`).bind(me(c).id, me(c).id).first<{ n: number }>())?.n ?? 0;
  const total = alerts.length + reports.length + apps + waitingMembers.length + pending.length + payouts.length + diffs + wwccDue + web.length + (webProblem ? 1 : 0) + (openSlots.length ? 1 : 0) + (msgs ? 1 : 0);
  const here = '/committee';
  return render(c, 'To do', (
    <CommitteeShell active="To do">
      <div class="row" style="justify-content:space-between"><h1>To do</h1><span class="muted">{prettyDate(now, true)}</span></div>
      <Flash msg={msg(c)} />
      <section class="box">
        <h2>Waiting for someone ({total})</h2>
        {total === 0 ? <p class="muted">Nothing is waiting.</p> : null}
        <div class="todo-group">
          {alerts.map((x: any) => (
            <Todo urgent title={`${x.name} didn't end their shift on ${prettyDate(x.date)}`} detail={`Started ${prettyStamp(x.started_at, tz)}${x.phone ? ` · ${x.phone}` : ''}. Check they're safe.`}>
              {edit(c) ? <form method="post" action={`/committee/alerts/${x.id}/safe`}><input type="hidden" name="back" value={here} /><button class="btn btn-sm btn-olive">Checked, they're safe</button></form> : null}
            </Todo>
          ))}
          {openSlots.length ? (
            <Todo urgent={openSlots.some((x) => x.date <= addDays(now, 2))} title={`${openSlots.length} shift${openSlots.length === 1 ? '' : 's'} in the next 2 weeks still need${openSlots.length === 1 ? 's' : ''} someone`}
              detail={openSlots.slice(0, 4).map((x) => `${prettyDate(x.date)} ${x.label}`).join(' · ') + (openSlots.length > 4 ? ' …' : '')}>
              <a class="btn btn-sm" href="/committee/roster/open">Fill shifts</a>
            </Todo>
          ) : null}
          {msgs ? <Todo title={`${msgs} new message${msgs === 1 ? '' : 's'} to the committee`}><a class="btn btn-sm" href="/committee/messages">Read</a></Todo> : null}
          {web.map((x: any) => (
            <Todo title={`Website: ${x.name ?? 'Someone'} wants to ${x.action === 'add' ? 'add' : x.action === 'edit' ? 'change' : 'remove'} “${x.title}”`} detail="Nothing changes on the website until you say so."><a class="btn btn-sm" href={`/website/change/${x.id}`}>Look at it</a></Todo>
          ))}
          {webProblem ? <Todo urgent title={webProblem}><a class="btn btn-sm" href="/committee/settings/website">Open</a></Todo> : null}
          {waitingMembers.length ? (
            <Todo title={`${waitingMembers.length} membership application${waitingMembers.length === 1 ? '' : 's'} waiting for a committee decision`} detail={waitingMembers.slice(0, 4).map((m: any) => m.name).join(', ')}>
              <a class="btn btn-sm" href="/committee/members">Record decisions</a>
            </Todo>
          ) : null}
          {pending.map((p: any) => (
            <Todo title={`${p.name} hasn't been signed off for solo shifts`} detail={`${p.steps} of ${s.induction.steps.length} induction steps done`}>
              <a class="btn btn-sm" href={`/committee/people/${p.id}`}>Open</a>
              {edit(c) ? <form method="post" action={`/committee/volunteers/${p.id}/signoff`}><input type="hidden" name="back" value={here} /><button class="btn btn-sm btn-olive" data-confirm={`Sign off ${p.name} for solo shifts?`} data-confirm-text={`${p.steps} of ${s.induction.steps.length} induction steps are done. The rest will be skipped, and they can be in the gallery alone.`} data-confirm-yes="Yes, sign off">Sign off</button></form> : null}
            </Todo>
          ))}
          {apps ? <Todo title={`${apps} new artist application${apps === 1 ? '' : 's'}`}><a class="btn btn-sm" href="/committee/applications">Review</a></Todo> : null}
          {reports.map((r: any) => (
            <Todo urgent={r.kind === 'incident'} title={`${r.kind === 'incident' ? 'Incident' : r.kind === 'hazard' ? 'Hazard' : 'Repair'}: ${r.description}`} detail={`Reported ${prettyStamp(r.created_at, tz)} · ${r.status === 'booked' ? 'booked in' : 'not dealt with yet'}`}>
              <a class="btn btn-sm" href={`/committee/records#report-${r.id}`}>Update</a>
            </Todo>
          ))}
          {payouts.length ? <Todo title={`${payouts.length} artist${payouts.length === 1 ? '' : 's'} to pay`} detail={payouts.map((p: any) => `${p.name} ${money(Math.round(p.owed))}`).join(' · ')}><a class="btn btn-sm" href="/committee/money">Pay artists</a></Todo> : null}
          {diffs ? <Todo title={`${diffs} shift${diffs === 1 ? '' : 's'} in the last 2 weeks with takings that didn't match`}><a class="btn btn-sm" href="/committee/money#differences">Look at them</a></Todo> : null}
          {wwccDue ? <Todo title={`${wwccDue} Working With Children Check${wwccDue === 1 ? '' : 's'} due within 60 days`}><a class="btn btn-sm" href="/committee/registers">Open registers</a></Todo> : null}
        </div>
      </section>
      <p><a href="/committee/messages">All messages to the committee</a></p>
    </CommitteeShell>
  ));
});
committee.get('/operations', (c) => c.redirect('/committee'));

// ---------- Messages to the committee ----------
committee.get('/messages', async (c) => render(c, 'Messages', (
  <CommitteeShell active="To do">
    <h1>Messages to the committee</h1>
    <Flash msg={msg(c)} />
    <div style="max-width:720px"><MessageList c={c} tab={c.req.query('tab') === 'shift' ? 'shift' : 'committee'} base="/committee/messages" compact authorId={me(c).id} /></div>
  </CommitteeShell>
)));
committee.post('/messages', async (c) => postMessage(c, me(c).id, '/committee/messages'));
committee.post('/messages/:id/edit', async (c) => editMessage(c, me(c).id, '/committee/messages'));
committee.post('/messages/:id/delete', async (c) => deleteMessage(c, me(c).id, '/committee/messages'));
committee.post('/messages/:id/done', async (c) => markDone(c, me(c).id, '/committee/messages'));

// ---------- Roster ----------
/** Shifts with nobody (or not enough people) on. Each opens the page where the committee puts someone on. */
committee.get('/roster/open', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const now = today(s.gallery.timezone);
  await materialiseRegulars(db, s);
  const weeks = c.req.query('weeks') === '8' ? 8 : 2;
  const days = await buildRoster(db, s, now, addDays(now, weeks * 7 - 1));
  const open = days.flatMap((d) => d.slots.map((x) => ({ ...x, date: d.date }))).filter((x) => x.open > 0 && !x.past);
  return render(c, 'Shifts that need someone', (
    <CommitteeShell active="Roster" tab="Calendar">
      <p><a href="/committee/roster">‹ Roster</a></p>
      <h1>Shifts that need someone</h1>
      <Flash msg={msg(c)} />
      <p class="muted">The next {weeks} weeks. {edit(c) ? 'Choose a shift, then choose who to put on it.' : ''}</p>
      <div class="todo-group">
        {open.length === 0 ? <p>Every shift is covered.</p> : open.map((x) => (
          <Todo title={prettyDate(x.date, true)} detail={`${prettyTime(x.start)} to ${prettyTime(x.end)}${x.people.length ? ` · ${x.people.map((p) => p.name).join(', ')} is on, ${x.open} more needed` : ''}`}>
            {edit(c) ? <a class="btn btn-sm" href={shiftUrl(x.date, x.slot)}>Put someone on</a> : null}
          </Todo>
        ))}
      </div>
      {weeks === 2 ? <div><a class="btn" href="/committee/roster/open?weeks=8">Show 8 weeks</a></div> : null}
    </CommitteeShell>
  ));
});

committee.get('/roster', async (c) => {
  const s = c.get('settings');
  const alerts = await shiftAlerts(c.env.DB, today(s.gallery.timezone));
  const tz = s.gallery.timezone;
  return render(c, 'Roster', (
    <CommitteeShell active="Roster" tab="Calendar">
      <h1>Roster</h1>
      <Flash msg={msg(c)} />
      {alerts.length ? (
        <section class="box">
          <h2>Shift alerts</h2>
          {alerts.map((x: any) => (
            <Todo urgent title={`${x.name} didn't end their shift on ${prettyDate(x.date)} ${x.slot ?? ''}`} detail={`Started ${prettyStamp(x.started_at, tz)}${x.phone ? ` · ${x.phone}` : ''}`}>
              {edit(c) ? <form method="post" action={`/committee/alerts/${x.id}/safe`}><input type="hidden" name="back" value="/committee/roster" /><button class="btn btn-sm btn-olive">Checked, they're safe</button></form> : null}
            </Todo>
          ))}
        </section>
      ) : null}
      <section class="box">
        <div class="row" style="justify-content:space-between"><h2>Next 6 weeks</h2><span class="small muted">Red = still needs someone. Black = nobody came.{edit(c) ? ' Click a shift to change who is on it.' : ''}</span></div>
        <RosterStrip c={c} />
        <div class="row">
          <a class="btn btn-primary btn-sm" href="/committee/roster/open">Shifts that need someone</a>
          <a class="btn btn-sm" href="/committee/roster/closures">Close a day</a>
          <a class="btn btn-sm" href="/committee/settings/hours">Opening hours and shifts</a>
          <a class="btn btn-sm" href="/committee/settings/roster">Roster rules</a>
        </div>
      </section>
    </CommitteeShell>
  ));
});

// ---------- One shift: put people on, take them off, swap ----------
type OnShift = { id: number; date: string; slot: string; person_id: number; source: string; name: string; email: string | null; inducted: number };

function shiftText(s: Settings, date: string, slot: string) {
  const def = shiftsForDate(s, date).find((d) => d.id === slot);
  return `${prettyDate(date, true)}, ${def ? `${prettyTime(def.start)} – ${prettyTime(def.end)}` : slot}`;
}

async function tellPerson(c: C, to: { name: string; email: string | null }, on: boolean, date: string, slot: string) {
  if (!to.email) return;
  const s = c.get('settings');
  const when = shiftText(s, date, slot);
  const first = to.name.split(' ')[0];
  if (on) {
    await sendEmail(c.env, s, to.email, `You're on the roster: ${when}`, `Hi ${first},\n\nThe committee has put you on the roster for ${when}.\n\nYour shifts: ${c.env.BASE_URL}/my-shifts\n\nIf you can't make it, tap “I can't make it” in the portal or reply to this email.`);
  } else {
    await sendEmail(c.env, s, to.email, `You're off the roster: ${when}`, `Hi ${first},\n\nThe committee has taken you off the roster for ${when}. You don't need to come in for that shift.\n\nYour shifts: ${c.env.BASE_URL}/my-shifts`);
  }
}

const shiftUrl = (date: string, slot: string, m?: string) => {
  const u = `/committee/roster/shift?date=${date}&slot=${encodeURIComponent(slot)}`;
  return m ? withMsg(u, m) : u;
};

async function onShift(db: D1Database, where: string, ...binds: unknown[]) {
  return db.prepare(`SELECT s.id, s.date, s.slot, s.person_id, s.source, p.name, p.email, p.inducted FROM shift_signups s JOIN people p ON p.id = s.person_id WHERE ${where}`).bind(...binds);
}

committee.get('/roster/shift', async (c) => {
  if (!edit(c)) return c.redirect('/committee/roster');
  const s = c.get('settings');
  const db = c.env.DB;
  const date = c.req.query('date') ?? '';
  const slot = c.req.query('slot') ?? '';
  const def = /^\d{4}-\d{2}-\d{2}$/.test(date) ? shiftsForDate(s, date).find((d) => d.id === slot) : undefined;
  if (!def) return c.redirect(withMsg('/committee/roster', 'That shift is not in the opening hours.'));
  const past = date < today(s.gallery.timezone);
  const closed = await closureFor(db, date);
  const people = (await (await onShift(db, 's.date = ? AND s.slot = ? ORDER BY s.created_at', date, slot)).all<OnShift>()).results ?? [];
  const max = shiftMax(def);
  const vols = ((await db.prepare(`SELECT id, name, inducted, roles FROM people WHERE active = 1 ORDER BY name`).all<{ id: number; name: string; inducted: number; roles: string }>()).results ?? [])
    .filter((v) => JSON.parse(v.roles || '[]').includes('volunteer') && !people.some((p) => p.person_id === v.id));
  const opt = (v: { id: number; name: string; inducted: number }) => <option value={v.id}>{v.name}{v.inducted ? '' : ' (in induction)'}</option>;
  const tick = <label class="check small"><input type="checkbox" name="tell" value="1" checked />Email them about the change</label>;
  return render(c, 'Change a shift', (
    <CommitteeShell active="Roster" tab="Calendar">
      <p><a href="/committee/roster">‹ Roster</a></p>
      <h1>{shiftText(s, date, slot)}</h1>
      <Flash msg={msg(c)} />
      {past ? <p class="muted">This shift has passed, so it can't be changed here.</p> : null}
      {def.oneOff ? <p><Pill color="mustard">One-off: {def.label}</Pill></p> : null}
      {def.note ? <p class="notice">{def.note}</p> : null}
      {closed ? <p><Pill color="mustard">Gallery closed: {closed}</Pill></p> : null}
      <section class="box stack">
        <h2>On this shift</h2>
        <p class="small muted">{def.volunteers} needed, {max} at most. {people.length} on.</p>
        {people.length === 0 ? <p class="muted">Nobody yet.</p> : null}
        {people.map((p) => (
          <div class="todo">
            <div><b>{p.name}</b><small class="muted">{p.source === 'regular' ? 'Regular shift' : p.source === 'swap' ? 'Took it in a swap' : p.source === 'coordinator' ? 'Put on by the committee' : 'Picked it themselves'}{p.inducted ? '' : ' · in induction'}</small></div>
            {past ? null : (
              <div class="row">
                {vols.length ? (
                  <form method="post" action={`/committee/roster/signup/${p.id}/replace`} class="row">
                    <select name="person_id" aria-label={`Swap ${p.name} for`} required><option value="">Swap for…</option>{vols.map(opt)}</select>
                    <input type="hidden" name="tell" value="1" />
                    <button class="btn btn-sm" data-confirm={`Swap ${p.name} for the person you chose?`} data-confirm-text={'Both people will be emailed.'} data-confirm-yes="Yes, swap">Swap</button>
                  </form>
                ) : null}
                <form method="post" action={`/committee/roster/signup/${p.id}/remove`}><input type="hidden" name="tell" value="1" /><button class="btn btn-sm btn-danger" data-confirm={`Take ${p.name} off this shift?`} data-confirm-text={p.email ? 'They will be emailed.' : 'They have no email, so please tell them yourself.'} data-confirm-yes="Yes, take off">Take off</button></form>
              </div>
            )}
          </div>
        ))}
        {!past && people.length ? <p class="small muted">Swapping or taking someone off emails the people involved.{people.some((p) => p.source === 'regular') ? ' Taking someone off their regular shift only affects this date.' : ''}</p> : null}
      </section>
      {past ? null : (
        <section class="box stack">
          <h2>Put someone on</h2>
          {people.length >= max ? (
            <p class="muted">This shift is full ({max} at most). To allow more, change Most allowed in <a href="/committee/settings/hours">Opening hours and shifts</a>.</p>
          ) : vols.length === 0 ? <p class="muted">Every volunteer is already on this shift.</p> : (
            <form method="post" action="/committee/roster/shift" class="stack">
              <input type="hidden" name="date" value={date} /><input type="hidden" name="slot" value={slot} />
              <label class="field">Volunteer<select name="person_id" required><option value="">Choose…</option>{vols.map(opt)}</select></label>
              {tick}
              <div><button class="btn btn-primary">Put on shift</button></div>
            </form>
          )}
        </section>
      )}
    </CommitteeShell>
  ));
});

committee.post('/roster/shift', async (c) => {
  if (!edit(c)) return c.redirect('/committee/roster');
  const s = c.get('settings');
  const db = c.env.DB;
  const f = await form(c);
  const def = shiftsForDate(s, f.date).find((d) => d.id === f.slot);
  if (!def) return c.redirect(withMsg('/committee/roster', 'That shift is not in the opening hours.'));
  if (f.date < today(s.gallery.timezone)) return c.redirect(shiftUrl(f.date, f.slot, 'That shift has passed.'));
  const person = await db.prepare('SELECT id, name, email FROM people WHERE id = ? AND active = 1').bind(Number(f.person_id)).first<{ id: number; name: string; email: string | null }>();
  if (!person) return c.redirect(shiftUrl(f.date, f.slot, 'Please choose a volunteer.'));
  const already = await db.prepare('SELECT 1 FROM shift_signups WHERE date = ? AND slot = ? AND person_id = ?').bind(f.date, f.slot, person.id).first();
  if (already) return c.redirect(shiftUrl(f.date, f.slot, `${person.name} is already on this shift.`));
  const id = await insertSignupIfRoom(db, f.date, f.slot, person.id, 'coordinator', shiftMax(def));
  if (!id) return c.redirect(shiftUrl(f.date, f.slot, 'That shift is full now.'));
  await audit(db, { personId: me(c).id, action: 'roster.assign', entity: 'shift_signup', entityId: id, after: { date: f.date, slot: f.slot, person: person.id } });
  if (f.tell) await tellPerson(c, person, true, f.date, f.slot);
  return c.redirect(shiftUrl(f.date, f.slot, `${person.name} is on.${f.tell && person.email ? ' They have been emailed.' : ''}`));
});

committee.post('/roster/signup/:id/remove', async (c) => {
  if (!edit(c)) return c.redirect('/committee/roster');
  const s = c.get('settings');
  const db = c.env.DB;
  const f = await form(c);
  const row = await (await onShift(db, 's.id = ?', Number(c.req.param('id')))).first<OnShift>();
  if (!row) return c.redirect(withMsg('/committee/roster', 'That person is no longer on that shift.'));
  if (row.date < today(s.gallery.timezone)) return c.redirect(shiftUrl(row.date, row.slot, 'That shift has passed.'));
  await removeSignup(db, row);
  await audit(db, { personId: me(c).id, action: 'roster.unassign', entity: 'shift_signup', entityId: row.id, before: { date: row.date, slot: row.slot, person: row.person_id, source: row.source } });
  if (f.tell) await tellPerson(c, row, false, row.date, row.slot);
  return c.redirect(shiftUrl(row.date, row.slot, `${row.name} is off this shift.${f.tell && row.email ? ' They have been emailed.' : ''}`));
});

committee.post('/roster/signup/:id/replace', async (c) => {
  if (!edit(c)) return c.redirect('/committee/roster');
  const s = c.get('settings');
  const db = c.env.DB;
  const f = await form(c);
  const row = await (await onShift(db, 's.id = ?', Number(c.req.param('id')))).first<OnShift>();
  if (!row) return c.redirect(withMsg('/committee/roster', 'That person is no longer on that shift.'));
  if (row.date < today(s.gallery.timezone)) return c.redirect(shiftUrl(row.date, row.slot, 'That shift has passed.'));
  const person = await db.prepare('SELECT id, name, email FROM people WHERE id = ? AND active = 1').bind(Number(f.person_id)).first<{ id: number; name: string; email: string | null }>();
  if (!person) return c.redirect(shiftUrl(row.date, row.slot, 'Please choose who to swap in.'));
  const already = await db.prepare('SELECT 1 FROM shift_signups WHERE date = ? AND slot = ? AND person_id = ?').bind(row.date, row.slot, person.id).first();
  if (already) return c.redirect(shiftUrl(row.date, row.slot, `${person.name} is already on this shift.`));
  // Same place on the shift, new person. Any open swap request for it is no longer needed.
  if (row.source === 'regular') await removeSignupRegularSkip(db, row);
  await db.batch([
    db.prepare('DELETE FROM swap_requests WHERE signup_id = ?').bind(row.id),
    db.prepare(`UPDATE shift_signups SET person_id = ?, source = 'coordinator' WHERE id = ?`).bind(person.id, row.id),
  ]);
  await audit(db, { personId: me(c).id, action: 'roster.replace', entity: 'shift_signup', entityId: row.id, before: { person: row.person_id }, after: { person: person.id } });
  if (f.tell) { await tellPerson(c, row, false, row.date, row.slot); await tellPerson(c, person, true, row.date, row.slot); }
  return c.redirect(shiftUrl(row.date, row.slot, `${person.name} is on instead of ${row.name}.${f.tell ? ' Both have been emailed.' : ''}`));
});

/** When a regular volunteer is swapped out by the committee, don't add them back that day. */
async function removeSignupRegularSkip(db: D1Database, row: OnShift) {
  const reg = await db.prepare('SELECT id FROM regular_shifts WHERE person_id = ? AND slot = ? AND weekday = ? AND active = 1').bind(row.person_id, row.slot, weekday(row.date)).first<{ id: number }>();
  if (reg) await db.prepare('INSERT OR IGNORE INTO regular_skips (regular_id, date) VALUES (?, ?)').bind(reg.id, row.date).run();
}

// ---------- One-off shifts (late night shopping, bus groups) ----------
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

committee.get('/roster/one-off', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const now = today(s.gallery.timezone);
  const rows = s.extras.filter((x) => x.date >= now);
  const counts = new Map(((await db.prepare(`SELECT slot, date, COUNT(*) n FROM shift_signups WHERE slot LIKE 'x%' AND date >= ? GROUP BY slot, date`).bind(now).all<{ slot: string; date: string; n: number }>()).results ?? []).map((r) => [`${r.date}|${r.slot}`, r.n]));
  return render(c, 'One-off shifts', (
    <CommitteeShell active="Roster" tab="One-off shifts">
      <h1>One-off shifts</h1>
      <Flash msg={msg(c)} />
      <p class="muted">An extra shift on one date, like late night shopping or a bus group. It shows on the roster, volunteers can take it on their phone, and the committee can put people on.</p>
      <section class="box">
        <h2>Coming up</h2>
        {rows.length === 0 ? <p class="muted">No one-off shifts booked.</p> : rows.map((x) => {
          const n = counts.get(`${x.date}|x${x.id}`) ?? 0;
          return (
            <div class="row card">
              <span class="grow">
                <b>{x.label}</b><br />
                <small>{prettyDate(x.date, true)}, {prettyTime(x.start)} – {prettyTime(x.end)} · {n} of {x.volunteers} needed{x.max && x.max > x.volunteers ? ` (up to ${x.max})` : ''}{x.public ? ' · on the website' : ''}</small>
                {x.note ? <><br /><small class="muted">{x.note}</small></> : null}
              </span>
              {edit(c) ? <a class="btn btn-sm" href={shiftUrl(x.date, `x${x.id}`)}>People</a> : null}
              {edit(c) ? (
                <form method="post" action={`/committee/roster/one-off/${x.id}/delete`}><button class="btn btn-sm btn-danger" data-confirm={`Remove ${x.label}?`} data-confirm-text={'Anyone already on it comes off and is emailed.'} data-confirm-yes="Yes, remove it">Remove</button></form>
              ) : null}
            </div>
          );
        })}
        {edit(c) && rows.length ? <p class="small muted">Removing a one-off shift emails anyone who was on it.</p> : null}
      </section>
      {edit(c) ? (
        <section class="box">
          <h2>Add a one-off shift</h2>
          <form method="post" action="/committee/roster/one-off" class="stack">
            <label class="field">Name<input name="label" required maxlength={60} placeholder="e.g. Late night shopping, Bus group from Renmark" /></label>
            <div class="grid3" style="align-items:end">
              <label class="field">Date<input type="date" name="date" required min={now} value={now} /></label>
              <label class="field">Start<input type="time" name="start" required step={900} /></label>
              <label class="field">Finish<input type="time" name="end" required step={900} /></label>
            </div>
            <div class="grid3" style="align-items:end">
              <label class="field">Volunteers needed<input type="number" name="volunteers" min={1} max={6} value={2} required /></label>
              <label class="field">Most allowed<input type="number" name="max" min={1} max={6} value={3} /></label>
            </div>
            <label class="field">Note for volunteers (optional)<textarea name="note" rows={2} maxlength={300} placeholder="e.g. Bus of 40 arriving 10:30. Tea and biscuits in the back room."></textarea></label>
            <label class="check"><input type="checkbox" name="public" value="1" />Show on the website as an extra opening (leave off for private groups)</label>
            <label class="check"><input type="checkbox" name="notify" value="1" checked />Email volunteers that this shift needs people</label>
            <div><button class="btn btn-primary">Add one-off shift</button></div>
          </form>
        </section>
      ) : null}
    </CommitteeShell>
  ));
});

committee.post('/roster/one-off', async (c) => {
  if (!edit(c)) return c.redirect('/committee/roster/one-off');
  const s = c.get('settings');
  const db = c.env.DB;
  const f = await form(c);
  const back = (m: string) => c.redirect(withMsg('/committee/roster/one-off', m));
  const label = (f.label ?? '').trim().slice(0, 60);
  const note = (f.note ?? '').trim().slice(0, 300);
  const volunteers = Math.min(6, Math.max(1, Number(f.volunteers) || 1));
  const max = Math.min(6, Math.max(volunteers, Number(f.max) || volunteers));
  if (!label) return back('Please give the shift a name.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date ?? '') || f.date < today(s.gallery.timezone)) return back('Please choose today or a later date.');
  if (!TIME.test(f.start ?? '') || !TIME.test(f.end ?? '') || f.end <= f.start) return back('Please check the times. The finish must be after the start.');
  const r = await db.prepare(`INSERT INTO extra_shifts (date, start, "end", label, volunteers, max, note, public, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(f.date, f.start, f.end, label, volunteers, max, note || null, f.public ? 1 : 0, me(c).id).run();
  const id = Number(r.meta.last_row_id);
  await audit(db, { personId: me(c).id, action: 'roster.one_off_add', entity: 'extra_shift', entityId: id, after: { date: f.date, start: f.start, end: f.end, label, volunteers, max, public: !!f.public } });
  const closed = await closureFor(db, f.date);
  let sent = false;
  if (f.notify && !closed) {
    const to = await recipientsFor(db, ['volunteer']);
    const when = `${prettyDate(f.date, true)}, ${prettyTime(f.start)} – ${prettyTime(f.end)}`;
    await sendEmail(c.env, s, to, `Extra shift: ${label}, ${prettyDate(f.date, true)}`,
      `Hi,\n\nThe gallery needs ${volunteers === 1 ? 'a volunteer' : `${volunteers} volunteers`} for an extra shift:\n\n${label}\n${when}${note ? `\n\n${note}` : ''}\n\nTo take it, open the portal and go to Shifts: ${c.env.BASE_URL}/roster\n\nThank you.`,
      { optional: 'one_off' });
    sent = true;
  }
  return back(`${label} added for ${prettyDate(f.date, true)}.${sent ? ' Volunteers have been emailed.' : ''}${closed ? ` Note: the gallery is closed that day (${closed}), so the shift won't show until the closure is removed.` : ''}`);
});

committee.post('/roster/one-off/:id/delete', async (c) => {
  if (!edit(c)) return c.redirect('/committee/roster/one-off');
  const s = c.get('settings');
  const db = c.env.DB;
  const x = s.extras.find((e) => e.id === Number(c.req.param('id')));
  if (!x) return c.redirect(withMsg('/committee/roster/one-off', 'That one-off shift has already gone.'));
  const people = (await (await onShift(db, 's.slot = ? AND s.date = ?', `x${x.id}`, x.date)).all<OnShift>()).results ?? [];
  const when = `${prettyDate(x.date, true)}, ${prettyTime(x.start)} – ${prettyTime(x.end)}`;
  for (const p of people) {
    await removeSignup(db, p);
    if (p.email && x.date >= today(s.gallery.timezone)) {
      await sendEmail(c.env, s, p.email, `Cancelled: ${x.label}, ${prettyDate(x.date, true)}`, `Hi ${p.name.split(' ')[0]},\n\nThe extra shift "${x.label}" on ${when} has been cancelled. You don't need to come in for it.\n\nYour shifts: ${c.env.BASE_URL}/my-shifts`);
    }
  }
  await db.prepare('DELETE FROM extra_shifts WHERE id = ?').bind(x.id).run();
  await audit(db, { personId: me(c).id, action: 'roster.one_off_remove', entity: 'extra_shift', entityId: x.id, before: { ...x, people: people.map((p) => p.person_id) } });
  return c.redirect(withMsg('/committee/roster/one-off', `${x.label} removed.${people.length ? ` ${people.length === 1 ? 'The person' : `The ${people.length} people`} on it ${people.length === 1 ? 'has' : 'have'} been emailed.` : ''}`));
});

// ---------- Coming up: closures, notes, one-off shifts, workshops and website events in one list ----------
const COMING_UP = {
  closure: { label: 'Closed', color: 'red' },
  workshop: { label: 'Workshop', color: 'mustard' },
  shift: { label: 'One-off shift', color: 'olive' },
  note: { label: "What's on", color: 'grey' },
  event: { label: 'Website event', color: 'dark' },
} as const;

committee.get('/roster/coming-up', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const now = today(s.gallery.timezone);
  const [events, closures, notes, workshops, signups] = await Promise.all([
    // Null when the website can't be read: the rest of the list still shows.
    upcomingEvents(c.env, s, now).catch((e) => { console.error('coming up: website events', e); return null; }),
    db.prepare('SELECT id, date_from, date_to, reason, show_banner FROM closures WHERE date_to >= ?').bind(now).all<ComingUpRows['closures'][number]>(),
    db.prepare('SELECT id, date_from, date_to, text FROM day_notes WHERE date_to >= ?').bind(now).all<ComingUpRows['notes'][number]>(),
    db.prepare('SELECT w.id, w.title, w.date, w.start_time, w.end_time, w.places, (SELECT COUNT(*) FROM workshop_bookings b WHERE b.workshop_id = w.id) AS booked FROM workshops w WHERE w.date >= ?').bind(now).all<ComingUpRows['workshops'][number]>(),
    db.prepare(`SELECT slot, COUNT(*) n FROM shift_signups WHERE slot LIKE 'x%' AND date >= ? GROUP BY slot`).bind(now).all<{ slot: string; n: number }>(),
  ]);
  const people = new Map((signups.results ?? []).map((r) => [r.slot, r.n]));
  const items = comingUp({
    events: events ?? [],
    closures: closures.results ?? [],
    notes: notes.results ?? [],
    workshops: workshops.results ?? [],
    shifts: s.extras.map((x) => ({ ...x, people: people.get(`x${x.id}`) ?? 0 })),
  }, now);
  const link = (x: ComingUp): [string, string] | null =>
    x.kind === 'event' ? (canUseWebsite(c) ? ['/website/events', 'Change'] : null)
    : x.kind === 'closure' ? ['/committee/roster/closures', 'Closures']
    : x.kind === 'note' ? ['/committee/roster/whats-on', "What's on"]
    : x.kind === 'workshop' ? [`/committee/settings/workshops?id=${x.id}`, 'Bookings']
    : edit(c) ? [shiftUrl(x.from, `x${x.id}`), 'People'] : ['/committee/roster/one-off', 'One-off shifts'];
  return render(c, 'Coming up', (
    <CommitteeShell active="Roster" tab="Coming up">
      <h1>Coming up</h1>
      <Flash msg={msg(c)} />
      {events ? null : <div class="notice notice-warn">Website events are missing.</div>}
      <div class="stack">
        {items.length === 0 ? <p class="muted">Nothing coming up.</p> : items.map((x) => {
          const to = link(x);
          return (
            <div class="card stack" style="gap:6px">
              <div class="row" style="justify-content:space-between">
                <Pill color={COMING_UP[x.kind].color}>{COMING_UP[x.kind].label}</Pill>
                {to ? <a class="btn btn-sm" href={to[0]} aria-label={`${to[1]}: ${x.title}`}>{to[1]}</a> : null}
              </div>
              <b>{x.title}</b>
              <span>{prettyDate(x.from, true)}{x.to !== x.from ? ` – ${prettyDate(x.to, true)}` : ''}</span>
              {x.detail ? <small class="muted">{x.detail}</small> : null}
            </div>
          );
        })}
      </div>
    </CommitteeShell>
  ));
});

// ---------- What's on: context for a day (Christmas pageant, a workshop) ----------
committee.get('/roster/whats-on', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const now = today(s.gallery.timezone);
  const notes = (await db.prepare('SELECT id, date_from, date_to, text FROM day_notes WHERE date_to >= ? ORDER BY date_from, id').bind(now).all<{ id: number; date_from: string; date_to: string; text: string }>()).results ?? [];
  const ws = (await db.prepare('SELECT title, date, start_time FROM workshops WHERE date >= ? ORDER BY date, start_time LIMIT 20').bind(now).all<{ title: string; date: string; start_time: string | null }>()).results ?? [];
  const when = (a: string, b: string) => (a === b ? prettyDate(a, true) : `${prettyDate(a, true)} to ${prettyDate(b, true)}`);
  return render(c, "What's on", (
    <CommitteeShell active="Roster" tab="What's on">
      <h1>What's on</h1>
      <Flash msg={msg(c)} />
      <p class="muted">A short note about a day, like a workshop or the Christmas pageant in town. It shows on the roster calendar, on volunteers' phones, on the desk tablet that day and in the shift reminder email.</p>
      <section class="box">
        <h2>Coming up</h2>
        {notes.length === 0 ? <p class="muted">No notes yet.</p> : notes.map((n) => (
          <div class="row card">
            <span class="grow"><b>{n.text}</b><br /><small>{when(n.date_from, n.date_to)}</small></span>
            {edit(c) ? <form method="post" action={`/committee/roster/whats-on/${n.id}/delete`}><button class="btn btn-sm btn-danger" data-confirm={'Remove this note?'} data-confirm-text={n.text} data-confirm-yes="Yes, remove it">Remove</button></form> : null}
          </div>
        ))}
        {ws.length ? (
          <>
            <h3>Workshops (added automatically)</h3>
            {ws.map((w) => <p class="small">{prettyDate(w.date, true)}: {w.title}{w.start_time ? `, ${prettyTime(w.start_time)}` : ''}</p>)}
            <p class="small muted">Change these in <a href="/committee/settings/workshops">Workshops</a>.</p>
          </>
        ) : null}
      </section>
      {edit(c) ? (
        <section class="box">
          <h2>Add a note</h2>
          <form method="post" action="/committee/roster/whats-on" class="stack">
            <label class="field">Note<input name="text" required maxlength={120} placeholder="e.g. Christmas pageant in town, expect crowds from 5pm" /></label>
            <div class="grid3" style="align-items:end">
              <label class="field">Date<input type="date" name="from" required min={now} value={now} /></label>
              <label class="field">Until (optional)<input type="date" name="to" min={now} /></label>
            </div>
            <p class="small muted">Leave "Until" empty for a single day. For a whole run of days, like the school holidays, set both.</p>
            <div><button class="btn btn-primary">Add note</button></div>
          </form>
        </section>
      ) : null}
    </CommitteeShell>
  ));
});

committee.post('/roster/whats-on', async (c) => {
  if (!edit(c)) return c.redirect('/committee/roster/whats-on');
  const s = c.get('settings');
  const f = await form(c);
  const back = (m: string) => c.redirect(withMsg('/committee/roster/whats-on', m));
  const text = (f.text ?? '').trim().slice(0, 120);
  const from = f.from ?? '';
  const to = f.to || from;
  if (!text) return back('Please write the note.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) return back('Please check the dates.');
  if (to < today(s.gallery.timezone)) return back('That date has already passed.');
  if (daysBetween(from, to) > 92) return back('Please keep a note to 3 months or less.');
  const r = await c.env.DB.prepare('INSERT INTO day_notes (date_from, date_to, text, created_by) VALUES (?, ?, ?, ?)').bind(from, to, text, me(c).id).run();
  await audit(c.env.DB, { personId: me(c).id, action: 'roster.whats_on_add', entity: 'day_note', entityId: Number(r.meta.last_row_id), after: { from, to, text } });
  return back(`Added: ${text}.`);
});

committee.post('/roster/whats-on/:id/delete', async (c) => {
  if (!edit(c)) return c.redirect('/committee/roster/whats-on');
  const row = await c.env.DB.prepare('SELECT * FROM day_notes WHERE id = ?').bind(Number(c.req.param('id'))).first<{ id: number; text: string }>();
  if (row) {
    await c.env.DB.prepare('DELETE FROM day_notes WHERE id = ?').bind(row.id).run();
    await audit(c.env.DB, { personId: me(c).id, action: 'roster.whats_on_remove', entity: 'day_note', entityId: row.id, before: row });
  }
  return c.redirect(withMsg('/committee/roster/whats-on', row ? `Removed: ${row.text}.` : 'That note has already gone.'));
});

committee.get('/roster/closures', async (c) => {
  const s = c.get('settings');
  const now = today(s.gallery.timezone);
  const closures = (await c.env.DB.prepare('SELECT * FROM closures WHERE date_to >= ? ORDER BY date_from').bind(now).all<any>()).results ?? [];
  return render(c, 'Closures', (
    <CommitteeShell active="Roster" tab="Closures">
      <h1>Closures</h1>
      <Flash msg={msg(c)} />
      <p class="muted">A closure shows on the roster, stops sign-ups for those days, and feeds rainmoth.org's opening hours.</p>
      {edit(c) ? (
        <section class="box">
          <h2>Close today</h2>
          <form method="post" action="/committee/closures" class="row"><input type="hidden" name="from" value={now} /><input type="hidden" name="to" value={now} /><input type="hidden" name="notify" value="1" /><input type="hidden" name="banner" value="1" />
            <label class="field grow">Reason<input name="reason" placeholder="e.g. extreme heat" required /></label><button class="btn btn-danger" style="align-self:end" data-confirm={'Close the gallery today?'} data-confirm-text={'Everyone rostered today is emailed and a banner goes on the website.'} data-confirm-yes="Yes, close today">Close today</button></form>
          <p class="small muted">Emails anyone rostered today and puts a banner on the website.</p>
        </section>
      ) : null}
      <section class="box">
        <h2>Coming up</h2>
        {closures.length === 0 ? <p class="muted">No closures booked.</p> : closures.map((x: any) => (
          <div class="row card"><span class="grow"><b>{x.reason}</b><br /><small>{prettyDate(x.date_from, true)}{x.date_to !== x.date_from ? ` – ${prettyDate(x.date_to, true)}` : ''}{x.show_banner ? ' · banner on website' : ''}</small></span>
            {edit(c) ? <form method="post" action={`/committee/closures/${x.id}/delete`}><button class="btn btn-sm btn-danger" data-confirm={'Remove this closure?'} data-confirm-text={`${x.reason}. The gallery will show as open again on those days.`} data-confirm-yes="Yes, remove it">Remove</button></form> : null}</div>
        ))}
      </section>
      {edit(c) ? (
        <section class="box">
          <h2>Close one or more days</h2>
          <form method="post" action="/committee/closures" class="stack">
            <div class="grid3" style="align-items:end">
              <label class="field">From<input type="date" name="from" required value={now} /></label>
              <label class="field">To<input type="date" name="to" value={now} /></label>
              <label class="field">Reason<input name="reason" required placeholder="e.g. Christmas, exhibition change" /></label>
            </div>
            <label class="check"><input type="checkbox" name="banner" value="1" checked />Show a banner on the website</label>
            <label class="check"><input type="checkbox" name="notify" value="1" checked />Email rostered volunteers</label>
            <div><button class="btn btn-primary" data-confirm={'Close the gallery on these days?'} data-confirm-text={'If the boxes are ticked, rostered volunteers are emailed and a banner goes on the website.'} data-confirm-yes="Yes, close it">Add closure</button></div>
          </form>
        </section>
      ) : null}
    </CommitteeShell>
  ));
});

// ---------- Money ----------
committee.get('/money', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const tz = s.gallery.timezone;
  const money_ = can(c, 'money.view');
  let payouts: any[] = [], petty: any[] = [], diffs: any[] = [], tin = 0;
  if (money_) {
    payouts = await artistPayoutsDue(db);
    petty = (await db.prepare(`SELECT m.*, p.name FROM cash_movements m LEFT JOIN people p ON p.id = m.person_id WHERE m.kind IN ('petty','banking','refund','float_adjust') ORDER BY m.at DESC LIMIT 20`).all<any>()).results ?? [];
    diffs = (await db.prepare(`SELECT l.*, p.name FROM shift_logs l JOIN people p ON p.id = l.person_id WHERE l.ended_at IS NOT NULL AND (ABS(COALESCE(cash_counted_cents,0) - COALESCE(cash_expected_cents,0)) > 0 OR ABS(COALESCE(eftpos_slip_cents,0) - COALESCE(eftpos_expected_cents,0)) > 0) ORDER BY l.date DESC LIMIT 10`).all<any>()).results ?? [];
    tin = await tinBalance(db);
  }
  const vouchers = (await db.prepare(`SELECT * FROM vouchers WHERE balance_cents > 0 ORDER BY created_at DESC LIMIT 20`).all<any>()).results ?? [];
  return render(c, 'Money', (
    <CommitteeShell active="Money">
      <div class="row" style="justify-content:space-between"><h1>Money</h1>{money_ ? <a class="btn btn-sm" href="/committee/export/sales.csv">Download sales (CSV)</a> : null}</div>
      <Flash msg={msg(c)} />
      {money_ ? <>
        <div class="cards">
          <div class="stat"><small>Cash tin should hold</small><div class="big-number">{money(tin)}</div></div>
          <div class={`stat ${payouts.length ? 'mustard' : ''}`}><small>Artists to pay</small><div class="big-number">{payouts.length}</div><small>{money(Math.round(payouts.reduce((t, p) => t + p.owed, 0)))} in total</small></div>
          <div class={`stat ${diffs.length ? 'mustard' : ''}`}><small>Recent takings differences</small><div class="big-number">{diffs.length}</div></div>
        </div>
        <section class="box">
          <h2>Artist payments due</h2>
          {payouts.length === 0 ? <p class="muted">Nothing owed.</p> : payouts.map((p: any) => (
            <div class="row card"><span class="grow"><b>{p.name}</b>: {money(Math.round(p.owed))} <small class="muted">(sales {money(p.gross)})</small><br /><small>{p.items}</small><br /><small>{p.last4 ? `Bank account ending ${p.last4}${p.verified ? ' · checked' : ' · NOT checked yet'}` : 'No bank details yet. Ask the artist to add them in their portal'}</small></span>
              {p.last4 && !p.verified && can(c, 'bank.details') ? <form method="post" action={`/committee/bank/${p.artist_id}/verify`}><button class="btn btn-sm">I've confirmed these with the artist</button></form> : null}
              {can(c, 'money.edit') ? <form method="post" action={`/committee/payouts/${p.artist_id}`}><input type="hidden" name="lines" value={p.line_ids} /><input type="hidden" name="amount" value={Math.round(p.owed)} /><button class="btn btn-sm btn-olive" data-confirm={`Have you paid ${p.name} ${money(Math.round(p.owed))}?`} data-confirm-text={`This records the payment and emails ${p.name.split(' ')[0]} to say it has been sent. It does not move any money.`} data-confirm-yes="Yes, it is paid">Mark paid and email artist</button></form> : null}</div>
          ))}
        </section>
        <section class="box" id="differences">
          <h2>Takings differences</h2>
          {diffs.length === 0 ? <p class="muted">None.</p> : diffs.map((d: any) => (
            <div class="card"><b>{prettyDate(d.date)}: {d.name}</b><br /><small>Cash counted {money(d.cash_counted_cents)} vs {money(d.cash_expected_cents)} · EFTPOS slip {money(d.eftpos_slip_cents)} vs {money(d.eftpos_expected_cents)}</small>{d.diff_note ? <p class="small">{d.diff_note}</p> : null}</div>
          ))}
        </section>
        <section class="box">
          <h2>Cash in and out of the tin</h2>
          <div class="scroll-x"><table class="data"><thead><tr><th>When</th><th>What</th><th>Who</th><th>Amount</th><th>Receipt</th></tr></thead><tbody>
            {petty.map((m: any) => <tr><td>{prettyStamp(m.at, tz)}</td><td>{m.kind}{m.note ? `: ${m.note}` : ''}{m.ref ? ` (${m.ref})` : ''}</td><td>{m.name ?? ''}</td><td>{money(m.amount_cents)}</td><td>{m.receipt_key ? <a href={`/committee/receipt?key=${encodeURIComponent(m.receipt_key)}`}>View</a> : ''}</td></tr>)}
          </tbody></table></div>
          {can(c, 'money.edit') ? <form method="post" action="/committee/cash-adjust" class="row" style="align-items:end"><label class="field">Adjust tin (+ in, − out)<input name="amount" inputmode="decimal" required placeholder="-5.00" /></label><label class="field grow">Reason<input name="note" required /></label><button class="btn">Record adjustment</button></form> : null}
        </section>
      </> : <p class="notice notice-info">Takings, the cash tin and artist payments are only shown to people with money permission.</p>}
      <section class="box">
        <h2>Gift vouchers with a balance</h2>
        {vouchers.length === 0 ? <p class="muted">None.</p> : <table class="data"><thead><tr><th>Number</th><th>Value</th><th>Balance</th><th>Expires</th></tr></thead><tbody>{vouchers.map((v: any) => <tr><td>{v.code}</td><td>{money(v.value_cents)}</td><td>{money(v.balance_cents)}</td><td>{v.expires_on ? prettyDate(v.expires_on) : 'No expiry'}</td></tr>)}</tbody></table>}
      </section>
    </CommitteeShell>
  ));
});

// ---------- Records: maintenance and incidents ----------
committee.get('/records', async (c) => {
  const s = c.get('settings');
  const tz = s.gallery.timezone;
  const show = c.req.query('show') === 'all' ? 'all' : 'open';
  const reportsVisible = can(c, 'incidents.view') ? '' : `AND kind != 'incident'`;
  const reports = (await c.env.DB.prepare(`SELECT r.*, p.name FROM reports r LEFT JOIN people p ON p.id = r.reported_by WHERE ${show === 'open' ? `status IN ('open', 'booked')` : '1 = 1'} ${reportsVisible} ORDER BY r.created_at DESC LIMIT 100`).all<any>()).results ?? [];
  return render(c, 'Maintenance and incidents', (
    <CommitteeShell active="Records" tab="Maintenance and incidents">
      <h1>Maintenance and incidents</h1>
      <Flash msg={msg(c)} />
      <nav class="filters" aria-label="Show"><a href="/committee/records" aria-current={show === 'open' ? 'page' : undefined}>Still open</a><a href="/committee/records?show=all" aria-current={show === 'all' ? 'page' : undefined}>Everything</a></nav>
      <p class="small muted">Volunteers report these from the tablet. Open → booked in → fixed → closed.</p>
      {reports.length === 0 ? <p class="muted">Nothing {show === 'open' ? 'open' : 'reported'}.</p> : reports.map((r: any) => (
        <section class="box" id={`report-${r.id}`}>
          <div class="row" style="justify-content:space-between"><span><Pill color={r.kind === 'repair' ? 'cream' : 'red'}>{r.kind}</Pill> <small class="muted">Reported {prettyStamp(r.created_at, tz)}{r.name ? ` by ${r.name}` : ''}</small></span><b>{r.status}</b></div>
          <p>{r.description}{r.location ? <><br /><small>{r.location}</small></> : null}</p>
          {r.kind === 'incident' ? <p class="small">Involved: {r.involved ?? 'not given'} · When: {r.happened_at ?? 'not given'} · First aid: {r.first_aid ? 'yes' : 'no'}</p> : null}
          {can(c, 'reports.manage') ? (
            <form method="post" action={`/committee/reports/${r.id}`} class="row" style="align-items:end">
              <label class="field">Status<select name="status" style="min-width:140px">{[['open', 'Open'], ['booked', 'Booked in'], ['fixed', 'Fixed'], ['closed', 'Closed']].map(([v, l]) => <option value={v} selected={v === r.status}>{l}</option>)}</select></label>
              <label class="field grow">Note<input name="note" value={r.status_note ?? ''} placeholder="e.g. Plumber booked for Tuesday" /></label>
              <button class="btn btn-sm">Save</button>
            </form>
          ) : r.status_note ? <p class="small">{r.status_note}</p> : null}
        </section>
      ))}
    </CommitteeShell>
  ));
});

committee.post('/alerts/:id/safe', async (c) => {
  await c.env.DB.prepare(`UPDATE shift_logs SET marked_safe_by = ?, ended_at = COALESCE(ended_at, datetime('now')) WHERE id = ?`).bind(me(c).id, Number(c.req.param('id'))).run();
  await c.env.DB.prepare('UPDATE devices SET current_person_id = NULL WHERE current_person_id = (SELECT person_id FROM shift_logs WHERE id = ?)').bind(Number(c.req.param('id'))).run();
  await audit(c.env.DB, { personId: me(c).id, action: 'alert.safe', entity: 'shift_log', entityId: c.req.param('id') });
  return c.redirect(withMsg(backOr(await form(c), '/committee'), 'Marked safe.'));
});

committee.post('/closures', async (c) => {
  if (!edit(c)) return c.redirect('/committee/roster/closures');
  const s = c.get('settings');
  const f = await form(c);
  const to = f.to && f.to >= f.from ? f.to : f.from;
  const r = await c.env.DB.prepare('INSERT INTO closures (date_from, date_to, reason, show_banner, created_by) VALUES (?, ?, ?, ?, ?)').bind(f.from, to, f.reason, f.banner ? 1 : 0, me(c).id).run();
  await audit(c.env.DB, { personId: me(c).id, action: 'closure.create', entity: 'closure', entityId: r.meta.last_row_id, after: f });
  if (f.notify) {
    const rows = (await c.env.DB.prepare('SELECT DISTINCT p.email FROM shift_signups s JOIN people p ON p.id = s.person_id WHERE s.date BETWEEN ? AND ? AND p.email IS NOT NULL').bind(f.from, to).all<{ email: string }>()).results ?? [];
    if (rows.length) {
      const { sendEmail } = await import('../lib/email');
      await sendEmail(c.env, s, rows.map((r) => r.email), `Gallery closed ${prettyDate(f.from)}${to !== f.from ? ` – ${prettyDate(to)}` : ''}`, `The gallery will be closed: ${f.reason}.\n\nYou don't need to come in for your shift.`, { optional: 'closures' });
    }
  }
  return c.redirect(withMsg('/committee/roster/closures', 'Closure added.'));
});
committee.post('/closures/:id/delete', async (c) => {
  if (!edit(c)) return c.redirect('/committee/roster/closures');
  await c.env.DB.prepare('DELETE FROM closures WHERE id = ?').bind(Number(c.req.param('id'))).run();
  await audit(c.env.DB, { personId: me(c).id, action: 'closure.delete', entity: 'closure', entityId: c.req.param('id') });
  return c.redirect(withMsg('/committee/roster/closures', 'Closure removed.'));
});

committee.post('/reports/:id', requirePerm('reports.manage'), async (c) => {
  const f = await form(c);
  await c.env.DB.prepare('UPDATE reports SET status = ?, status_note = ? WHERE id = ?').bind(f.status, f.note || null, Number(c.req.param('id'))).run();
  await audit(c.env.DB, { personId: me(c).id, action: 'report.status', entity: 'report', entityId: c.req.param('id'), after: f });
  return c.redirect(withMsg(`/committee/records#report-${c.req.param('id')}`, 'Saved.'));
});

committee.post('/payouts/:artist', requirePerm('money.edit'), async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const ids = (f.lines ?? '').split(',').map(Number).filter(Boolean);
  const amount = Number(f.amount) || 0;
  const artistId = Number(c.req.param('artist'));
  // Pressed twice, or already done by someone else: don't record or email it again.
  const done = await c.env.DB.prepare(`SELECT 1 FROM payouts p, json_each(p.sale_line_ids) j WHERE j.value IN (SELECT value FROM json_each(?)) LIMIT 1`).bind(JSON.stringify(ids)).first();
  if (!ids.length || done) return c.redirect(withMsg('/committee/money', 'That payment has already been recorded.'));
  await c.env.DB.prepare(`INSERT INTO payouts (artist_id, amount_cents, sale_line_ids, paid_at, paid_by) VALUES (?, ?, ?, datetime('now'), ?)`).bind(artistId, amount, JSON.stringify(ids), me(c).id).run();
  const a = await c.env.DB.prepare('SELECT name, email FROM people WHERE id = ?').bind(artistId).first<any>();
  const items = (await c.env.DB.prepare(`SELECT description FROM sale_lines WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all<{ description: string }>()).results ?? [];
  if (a?.email) await sendTemplate(c.env, s, a.email, 'artist_paid', { name: a.name, amount: money(amount), items: items.map((i) => i.description).join(', ') });
  await audit(c.env.DB, { personId: me(c).id, action: 'payout.paid', entity: 'artist', entityId: artistId, after: { amount, ids } });
  return c.redirect(withMsg('/committee/money', `Recorded payment of ${money(amount)} to ${a?.name ?? 'artist'}.`));
});

committee.post('/bank/:artist/verify', requirePerm('bank.details'), async (c) => {
  await c.env.DB.prepare(`UPDATE artist_bank SET verified_at = datetime('now'), verified_by = ? WHERE person_id = ?`).bind(me(c).id, Number(c.req.param('artist'))).run();
  await audit(c.env.DB, { personId: me(c).id, action: 'bank.verify', entity: 'artist', entityId: c.req.param('artist') });
  return c.redirect(withMsg('/committee/money', 'Bank details marked as checked.'));
});

committee.post('/cash-adjust', requirePerm('money.edit'), async (c) => {
  const f = await form(c);
  const neg = f.amount.trim().startsWith('-');
  const cents = toCents(f.amount.replace('-', ''));
  if (!cents || !f.note) return c.redirect('/committee/money');
  const { addCash } = await import('../lib/cash');
  await addCash(c.env.DB, { kind: 'float_adjust', amount: neg ? -cents : cents, note: f.note, personId: me(c).id });
  await audit(c.env.DB, { personId: me(c).id, action: 'cash.adjust', after: f });
  return c.redirect(withMsg('/committee/money', 'Adjustment recorded.'));
});

committee.get('/receipt', requirePerm('money.view'), async (c) => {
  const key = c.req.query('key') ?? '';
  if (!key.startsWith('receipts/') || !c.env.UPLOADS) return c.notFound();
  const obj = await c.env.UPLOADS.get(key);
  if (!obj) return c.notFound();
  return serveUpload(obj, 'private');
});

committee.get('/export/sales.csv', requirePerm('money.view'), async (c) => {
  const rows = (await c.env.DB.prepare(`SELECT s.id AS sale, s.date, s.at AS time_utc, s.method, s.status, l.description, l.qty, l.price_cents / 100.0 AS price, i.code, a.name AS artist, i.commission_pct, s.fix_reason
     FROM sales s JOIN sale_lines l ON l.sale_id = s.id LEFT JOIN items i ON i.id = l.item_id LEFT JOIN people a ON a.id = i.artist_id ORDER BY s.at`).all<any>()).results ?? [];
  return c.body(toCsv(rows), 200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="rainmoth-sales.csv"' });
});

// ---------- Stock: artworks and shop items ----------
const STOCK_STATUS: Record<string, string> = { expected: 'Expected (listed by artist)', in_gallery: 'In the gallery', reserved: 'Sold (red dot)', sold: 'Sold', returning: 'Waiting for artist to collect', returned: 'Returned to artist' };

committee.get('/stock', async (c) => {
  const db = c.env.DB;
  const status = c.req.query('status') ?? 'in_gallery';
  const artist = Number(c.req.query('artist') ?? 0);
  const q = (c.req.query('q') ?? '').trim();
  const artists = (await db.prepare(`SELECT DISTINCT p.id, p.name FROM items i JOIN people p ON p.id = i.artist_id ORDER BY p.name`).all<{ id: number; name: string }>()).results ?? [];
  const where: string[] = [];
  const binds: unknown[] = [];
  if (status !== 'all') { where.push('i.status = ?'); binds.push(status); }
  if (artist) { where.push('i.artist_id = ?'); binds.push(artist); }
  if (q) { where.push('(i.code LIKE ? OR i.title LIKE ?)'); binds.push(`%${q}%`, `%${q}%`); }
  const items = (await db.prepare(`SELECT i.*, p.name AS artist FROM items i LEFT JOIN people p ON p.id = i.artist_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY i.created_at DESC LIMIT 300`).bind(...binds).all<any>()).results ?? [];
  const manage = can(c, 'stock.manage');
  return render(c, 'Stock', (
    <CommitteeShell active="Artists and stock" tab="Stock">
      <h1>Stock</h1>
      <Flash msg={msg(c)} />
      <form method="get" class="row" style="align-items:end">
        <label class="field">Show<select name="status"><option value="all">Everything</option>{Object.entries(STOCK_STATUS).map(([k, v]) => <option value={k} selected={k === status}>{v}</option>)}</select></label>
        <label class="field">Artist<select name="artist"><option value="0">All artists</option>{artists.map((a) => <option value={a.id} selected={a.id === artist}>{a.name}</option>)}</select></label>
        <label class="field grow">Search<input name="q" value={q} placeholder="Item number or title" /></label>
        <button class="btn">Show</button>
      </form>
      <form method="post" action="/committee/stock" class="stack">
        <div class="scroll-x"><table class="data"><thead><tr>{manage ? <th>Pick</th> : null}<th>Number</th><th>Title</th><th>Artist</th><th>Price</th><th>Commission</th><th>Stock</th><th>Status</th></tr></thead><tbody>
          {items.map((i: any) => {
            const editable = manage && (i.status === 'in_gallery' || i.status === 'expected');
            return (
              <tr>
                {manage ? <td>{i.status === 'in_gallery' && i.artist_id ? <input type="checkbox" name="pick" value={i.id} aria-label={`Pick ${i.title}`} /> : null}</td> : null}
                <td>{i.status === 'expected' ? 'Not yet' : i.code}</td>
                <td>{editable ? <input name={`t${i.id}`} value={i.title} aria-label="Title" /> : i.title}</td>
                <td>{i.artist ?? ''}</td>
                <td>{editable ? <input name={`p${i.id}`} value={i.price_cents != null ? (i.price_cents / 100).toFixed(2) : ''} inputmode="decimal" style="max-width:110px" aria-label="Price" /> : money(i.price_cents)}</td>
                <td>{editable ? <input name={`c${i.id}`} value={i.commission_pct ?? ''} inputmode="decimal" style="max-width:80px" aria-label="Commission %" /> : `${i.commission_pct ?? 0}%`}</td>
                <td>{editable && i.kind === 'shop' ? <input name={`q${i.id}`} value={i.qty ?? ''} inputmode="numeric" style="max-width:80px" aria-label="In stock" /> : i.qty ?? ''}</td>
                <td><Pill color={i.status === 'in_gallery' ? 'olive' : i.status === 'reserved' || i.status === 'sold' ? 'red' : i.status === 'returning' ? 'mustard' : 'grey'}>{STOCK_STATUS[i.status] ?? i.status}</Pill></td>
              </tr>
            );
          })}
        </tbody></table></div>
        {items.length === 0 ? <p class="muted">Nothing matches.</p> : null}
        {manage && items.length ? (
          <div class="row">
            <button class="btn btn-primary" name="action" value="save">Save changes</button>
            <button class="btn" name="action" value="return">Return picked pieces to the artist</button>
          </div>
        ) : null}
        <p class="small muted">Prices and commission can only be changed while a piece is in the gallery. Returned pieces appear on the tablet under Collections for the artist to sign for.</p>
      </form>
    </CommitteeShell>
  ));
});

committee.post('/stock', requirePerm('stock.manage'), async (c) => {
  const db = c.env.DB;
  const body = await c.req.parseBody({ all: true });
  const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string).trim() : null);
  if (body.action === 'return') {
    const ids = ([] as unknown[]).concat(body.pick ?? []).map(Number).filter(Boolean);
    if (!ids.length) return c.redirect(withMsg('/committee/stock', 'Tick the pieces to return first.'));
    const rows = (await db.prepare(`SELECT id, artist_id FROM items WHERE id IN (SELECT value FROM json_each(?)) AND status = 'in_gallery' AND artist_id IS NOT NULL`).bind(JSON.stringify(ids)).all<{ id: number; artist_id: number }>()).results ?? [];
    const byArtist = new Map<number, number[]>();
    for (const r of rows) byArtist.set(r.artist_id, [...(byArtist.get(r.artist_id) ?? []), r.id]);
    for (const [artistId, itemIds] of byArtist) {
      await db.prepare('INSERT INTO artist_returns (artist_id, item_ids, reason) VALUES (?, ?, ?)').bind(artistId, JSON.stringify(itemIds), 'Unsold work').run();
      await db.prepare(`UPDATE items SET status = 'returning' WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(itemIds)).run();
    }
    await audit(db, { personId: me(c).id, action: 'stock.return', after: { ids: rows.map((r) => r.id) } });
    return c.redirect(withMsg('/committee/stock?status=returning', `${rows.length} piece(s) ready for collection. They're listed on the tablet under Collections.`));
  }
  const items = (await db.prepare(`SELECT id, kind, title, price_cents, commission_pct, qty FROM items WHERE status IN ('in_gallery', 'expected')`).all<any>()).results ?? [];
  let changed = 0;
  for (const i of items) {
    if (str(`t${i.id}`) == null) continue;
    const title = str(`t${i.id}`) || i.title;
    const price = toCents(str(`p${i.id}`)) ?? i.price_cents;
    const comm = str(`c${i.id}`) === '' ? i.commission_pct : Number(str(`c${i.id}`));
    const qtyRaw = str(`q${i.id}`);
    const qty = i.kind === 'shop' ? (qtyRaw === '' || qtyRaw == null ? i.qty : Math.max(0, Number(qtyRaw) || 0)) : i.qty;
    if (title !== i.title || price !== i.price_cents || comm !== i.commission_pct || qty !== i.qty) {
      if (!Number.isFinite(comm) || comm < 0 || comm > 100) continue;
      await db.prepare('UPDATE items SET title = ?, price_cents = ?, commission_pct = ?, qty = ? WHERE id = ?').bind(title, price, comm, qty, i.id).run();
      await audit(db, { personId: me(c).id, action: 'stock.edit', entity: 'item', entityId: i.id, before: i, after: { title, price, comm, qty } });
      changed++;
    }
  }
  return c.redirect(withMsg(c.req.header('referer')?.replace(/^https?:\/\/[^/]+/, '').replace(/[?&]msg=[^&]*/, '') || '/committee/stock', `${changed} item(s) updated.`));
});

// ---------- Reports (VIO, AGM) ----------
committee.get('/reports', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const now = today(s.gallery.timezone);
  const from = c.req.query('from') ?? now.slice(0, 5) + '01-01';
  const to = c.req.query('to') ?? now;
  const byOrigin = (await db.prepare('SELECT origin, SUM(people_count) AS n FROM visitor_entries WHERE date BETWEEN ? AND ? GROUP BY origin ORDER BY n DESC').bind(from, to).all<any>()).results ?? [];
  const byReason = (await db.prepare('SELECT reason, SUM(people_count) AS n FROM visitor_entries WHERE date BETWEEN ? AND ? GROUP BY reason ORDER BY n DESC').bind(from, to).all<any>()).results ?? [];
  const byMonth = (await db.prepare(`SELECT substr(date,1,7) AS month, SUM(people_count) AS n FROM visitor_entries WHERE date BETWEEN ? AND ? GROUP BY month ORDER BY month`).bind(from, to).all<any>()).results ?? [];
  const hours = (await db.prepare(`SELECT p.name, COUNT(*) AS shifts, ROUND(SUM((julianday(COALESCE(l.ended_at, l.started_at)) - julianday(l.started_at)) * 24), 1) AS hours FROM shift_logs l JOIN people p ON p.id = l.person_id WHERE l.date BETWEEN ? AND ? AND COALESCE(l.end_kind, '') != 'cancelled' GROUP BY p.id ORDER BY hours DESC`).bind(from, to).all<any>()).results ?? [];
  const total = byOrigin.reduce((t: number, r: any) => t + r.n, 0);
  return render(c, 'Reports', (
    <CommitteeShell active="Records" tab="Reports">
      <h1>Reports for the VIO and AGM</h1>
      <form method="get" class="row" style="align-items:end"><label class="field">From<input type="date" name="from" value={from} /></label><label class="field">To<input type="date" name="to" value={to} /></label><button class="btn">Show</button></form>
      <div class="cols">
        <section class="box"><h2>Visitors: {total}</h2><table class="data"><tbody>{byOrigin.map((r: any) => <tr><td>{r.origin}</td><td>{r.n}</td><td>{total ? Math.round((r.n / total) * 100) : 0}%</td></tr>)}</tbody></table>
          <h3>Why they came</h3><table class="data"><tbody>{byReason.map((r: any) => <tr><td>{r.reason}</td><td>{r.n}</td></tr>)}</tbody></table>
          <h3>By month</h3><table class="data"><tbody>{byMonth.map((r: any) => <tr><td>{monthName(r.month + '-01')} {r.month.slice(0, 4)}</td><td>{r.n}</td></tr>)}</tbody></table>
          <a class="btn btn-sm" href={`/committee/export/visitors.csv?from=${from}&to=${to}`}>Download visitors CSV (for the VIO)</a></section>
        <section class="box"><h2>Volunteer hours</h2><table class="data"><thead><tr><th>Name</th><th>Shifts</th><th>Hours</th></tr></thead><tbody>{hours.map((r: any) => <tr><td>{r.name}</td><td>{r.shifts}</td><td>{r.hours ?? 0}</td></tr>)}</tbody></table>
          <a class="btn btn-sm" href={`/committee/export/hours.csv?from=${from}&to=${to}`}>Download hours CSV</a></section>
      </div>
    </CommitteeShell>
  ));
});
committee.get('/export/visitors.csv', async (c) => {
  const rows = (await c.env.DB.prepare('SELECT date, people_count, origin, reason, enquiry, source FROM visitor_entries WHERE date BETWEEN ? AND ? ORDER BY date, at').bind(c.req.query('from') ?? '0000', c.req.query('to') ?? '9999').all<any>()).results ?? [];
  return c.body(toCsv(rows), 200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="rainmoth-visitors.csv"' });
});
committee.get('/export/hours.csv', async (c) => {
  const rows = (await c.env.DB.prepare(`SELECT l.date, l.slot, p.name, l.started_at, l.ended_at FROM shift_logs l JOIN people p ON p.id = l.person_id WHERE l.date BETWEEN ? AND ? ORDER BY l.date`).bind(c.req.query('from') ?? '0000', c.req.query('to') ?? '9999').all<any>()).results ?? [];
  return c.body(toCsv(rows), 200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="rainmoth-volunteer-hours.csv"' });
});

// ---------- Applications ----------
committee.get('/applications', requirePerm('applications'), async (c) => {
  const db = c.env.DB;
  const calls = (await db.prepare('SELECT c.*, (SELECT COUNT(*) FROM applications a WHERE a.call_id = c.id) AS n FROM calls c ORDER BY c.live DESC, c.created_at DESC').all<any>()).results ?? [];
  const callId = Number(c.req.query('call') ?? calls[0]?.id ?? 0);
  const apps = callId ? (await db.prepare('SELECT * FROM applications WHERE call_id = ? ORDER BY created_at DESC').bind(callId).all<any>()).results ?? [] : [];
  const sel = apps.find((a: any) => String(a.id) === c.req.query('id')) ?? apps[0];
  const tz = c.get('settings').gallery.timezone;
  return render(c, 'Applications', (
    <CommitteeShell active="Artists and stock" tab="Applications">
      <h1>Applications</h1>
      <Flash msg={msg(c)} />
      <section class="box">
        <h2>Calls for artists</h2>
        <p class="small muted">Live calls appear on rainmoth.org with an application form.</p>
        {calls.map((x: any) => (
          <form method="post" action={`/committee/calls/${x.id}`} class="row card">
            <a class="grow" href={`/committee/applications?call=${x.id}`}><b>{x.title}</b> <small>({x.n} applications)</small></a>
            <input type="date" name="closes_on" value={x.closes_on ?? ''} aria-label="Closes on" style="max-width:180px" />
            <label class="check"><input type="checkbox" name="live" value="1" checked={!!x.live} />Live</label>
            <button class="btn btn-sm">Save</button>
          </form>
        ))}
        <AddForm title="Add a call"><form method="post" action="/committee/calls" class="grid3" style="align-items:end">
          <label class="field">New call title<input name="title" required placeholder="e.g. Summer Members Show" /></label>
          <label class="field">Closes on (blank = always open)<input type="date" name="closes_on" /></label>
          <label class="field">Summary<input name="summary" /></label>
          <button class="btn btn-primary">Add call</button>
        </form></AddForm>
      </section>
      <div class="cols">
        <section class="box">
          <h2>Received</h2>
          {apps.length === 0 ? <p class="muted">No applications yet.</p> : apps.map((a: any) => (
            <a class="shift" href={`/committee/applications?call=${callId}&id=${a.id}`} style={sel?.id === a.id ? 'border-color:var(--ink)' : ''}><span><b>{a.name}</b><small>{a.medium ?? ''} · {prettyStamp(a.created_at, tz)}</small></span><Pill color={a.status === 'accepted' ? 'olive' : a.status === 'declined' ? 'grey' : a.status === 'shortlisted' ? 'mustard' : 'red'}>{a.status}</Pill></a>
          ))}
        </section>
        {sel ? (
          <section class="box">
            <h2>{sel.name}</h2>
            <p class="small">{sel.email} · {sel.phone ?? ''} · {sel.town ?? ''} {sel.website ? <> · <a href={sel.website} rel="noopener noreferrer" target="_blank">website</a></> : null}</p>
            <p><b>Medium:</b> {sel.medium ?? 'not given'} · <b>Works:</b> {sel.works_count ?? 'not given'} · <b>Prices:</b> {sel.price_range ?? 'not given'}</p>
            <p style="white-space:pre-line">{sel.statement}</p>
            <div class="grid3">{(JSON.parse(sel.image_keys ?? '[]') as string[]).map((k) => <a href={`/committee/upload?key=${encodeURIComponent(k)}`} target="_blank"><img src={`/committee/upload?key=${encodeURIComponent(k)}`} alt="Submitted work" style="width:100%;aspect-ratio:1;object-fit:cover;border-radius:8px" /></a>)}</div>
            <form method="post" action={`/committee/applications/${sel.id}`} class="stack">
              <label class="field">Committee notes (not sent)<textarea name="notes">{sel.committee_notes ?? ''}</textarea></label>
              <div class="row">
                <button class="btn" name="status" value="shortlisted">Shortlist</button>
                <button class="btn btn-olive" name="status" value="accepted" data-confirm={`Accept ${sel.name}?`} data-confirm-text={'They will be emailed and given an artist login.'} data-confirm-yes="Yes, accept">Accept and email</button>
                <button class="btn btn-danger" name="status" value="declined" data-confirm={`Decline ${sel.name}?`} data-confirm-text={'They will be emailed.'} data-confirm-yes="Yes, decline">Decline and email</button>
                <button class="btn-link" name="status" value={sel.status}>Save notes only</button>
              </div>
            </form>
          </section>
        ) : null}
      </div>
    </CommitteeShell>
  ));
});

committee.post('/calls', requirePerm('applications'), async (c) => {
  const f = await form(c);
  await c.env.DB.prepare('INSERT INTO calls (title, summary, closes_on) VALUES (?, ?, ?)').bind(f.title, f.summary || null, f.closes_on || null).run();
  return c.redirect(withMsg('/committee/applications', 'Call added.'));
});
committee.post('/calls/:id', requirePerm('applications'), async (c) => {
  const f = await form(c);
  await c.env.DB.prepare('UPDATE calls SET closes_on = ?, live = ? WHERE id = ?').bind(f.closes_on || null, f.live ? 1 : 0, Number(c.req.param('id'))).run();
  return c.redirect(withMsg(`/committee/applications?call=${c.req.param('id')}`, 'Saved.'));
});
committee.post('/applications/:id', requirePerm('applications'), async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const db = c.env.DB;
  const id = Number(c.req.param('id'));
  const a = await db.prepare('SELECT a.*, c.title AS call FROM applications a JOIN calls c ON c.id = a.call_id WHERE a.id = ?').bind(id).first<any>();
  if (!a) return c.redirect('/committee/applications');
  const status = ['new', 'shortlisted', 'accepted', 'declined'].includes(f.status) ? f.status : a.status;
  await db.prepare('UPDATE applications SET status = ?, committee_notes = ? WHERE id = ?').bind(status, f.notes || null, id).run();
  if (status !== a.status && (status === 'accepted' || status === 'declined')) {
    await sendTemplate(c.env, s, a.email, status === 'accepted' ? 'application_accepted' : 'application_declined', { name: a.name, call: a.call });
    if (status === 'accepted') {
      const existing = await db.prepare('SELECT id, roles FROM people WHERE email = ?').bind(a.email).first<any>();
      if (existing) {
        const roles = new Set<string>(JSON.parse(existing.roles));
        roles.add('artist');
        await db.prepare('UPDATE people SET roles = ? WHERE id = ?').bind(JSON.stringify([...roles]), existing.id).run();
      } else {
        await db.prepare(`INSERT INTO people (name, email, phone, roles) VALUES (?, ?, ?, '["artist"]')`).bind(a.name, a.email, a.phone || null).run();
      }
    }
  }
  await audit(db, { personId: me(c).id, action: 'application.status', entity: 'application', entityId: id, before: { status: a.status }, after: { status } });
  return c.redirect(withMsg(`/committee/applications?call=${a.call_id}&id=${id}`, 'Saved.'));
});
committee.get('/upload', requirePerm('applications'), async (c) => {
  const key = c.req.query('key') ?? '';
  if (!key.startsWith('applications/') || !c.env.UPLOADS) return c.notFound();
  const obj = await c.env.UPLOADS.get(key);
  if (!obj) return c.notFound();
  return serveUpload(obj, 'private, max-age=3600');
});

// ---------- Registers ----------
committee.get('/registers', requirePerm('registers'), async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const now = today(s.gallery.timezone);
  const wwcc = (await db.prepare(`SELECT p.id, p.name, w.check_number, w.role_note, w.verified_on, w.reverify_by FROM people p LEFT JOIN wwcc w ON w.person_id = p.id WHERE p.active = 1 AND p.roles NOT LIKE '["artist"]' ORDER BY p.name`).all<any>()).results ?? [];
  const keys = (await db.prepare('SELECT k.*, p.name FROM keys_register k LEFT JOIN people p ON p.id = k.holder_id ORDER BY k.label').all<any>()).results ?? [];
  const people = (await db.prepare(`SELECT id, name FROM people WHERE active = 1 ORDER BY name`).all<any>()).results ?? [];
  const concerns = can(c, 'child_safety.view') ? (await db.prepare('SELECT x.*, p.name FROM child_safety_concerns x LEFT JOIN people p ON p.id = x.recorded_by ORDER BY created_at DESC').all<any>()).results ?? [] : null;
  const show = ['keys', 'child-safety'].includes(c.req.query('show') ?? '') ? c.req.query('show')! : 'checks';
  return render(c, 'Registers', (
    <CommitteeShell active="Records" tab="Registers">
      <h1>Registers</h1>
      <Flash msg={msg(c)} />
      <nav class="filters" aria-label="Show">{[['checks', "Working With Children Checks"], ['keys', 'Keys'], ['child-safety', 'Child safety concerns']].map(([k, l]) => <a href={`/committee/registers?show=${k}`} aria-current={show === k ? 'page' : undefined}>{l}</a>)}</nav>
      {show === 'checks' ? <section class="box">
        <h2>Working With Children Checks</h2>
        <div class="scroll-x"><table class="data"><thead><tr><th>Name</th><th>Check number</th><th>Verified</th><th>Re-verify by</th><th></th></tr></thead><tbody>
          {wwcc.map((w: any) => (
            <tr>
              <td>{w.name}</td>
              <td colspan={4}>
                <form method="post" action={`/committee/wwcc/${w.id}`} class="row" style="gap:6px">
                  <input name="check_number" value={w.check_number ?? ''} placeholder="Number" style="max-width:160px" autocorrect="off" />
                  <input type="date" name="verified_on" value={w.verified_on ?? ''} style="max-width:170px" aria-label="Verified on" />
                  <input type="date" name="reverify_by" value={w.reverify_by ?? ''} style="max-width:170px" aria-label="Re-verify by" />
                  {w.reverify_by && w.reverify_by < addDays(now, 60) ? <Pill color="red">Due soon</Pill> : null}
                  <button class="btn btn-sm">Save</button>
                </form>
              </td>
            </tr>
          ))}
        </tbody></table></div>
      </section> : null}
      {show === 'keys' ? <section class="box">
        <h2>Keys</h2>
        <table class="data"><thead><tr><th>Key</th><th>Opens</th><th>Holder</th><th>Status</th><th></th></tr></thead><tbody>
          {keys.map((k: any) => (
            <tr><td><b>{k.label}</b></td><td>{k.opens}</td><td>{k.name ?? 'In the safe'}{k.issued_on ? <><br /><small>since {prettyDate(k.issued_on)}{k.signed ? ' · signed' : ''}</small></> : null}</td><td><Pill color={k.status === 'lost' ? 'red' : k.status === 'issued' ? 'mustard' : 'cream'}>{k.status}</Pill></td>
              <td><form method="post" action={`/committee/keys/${k.id}`} class="row" style="gap:6px">
                <select name="holder" aria-label="Who has this key" style="max-width:180px"><option value="">In the safe</option>{people.map((p: any) => <option value={p.id} selected={p.id === k.holder_id}>{p.name}</option>)}</select>
                <label class="check"><input type="checkbox" name="signed" value="1" checked={!!k.signed} />Signed</label>
                <button class="btn btn-sm" name="action" value="save">Save</button><button class="btn btn-sm btn-danger" name="action" value="lost" data-confirm={`Mark key ${k.label} as lost?`} data-confirm-text={`Opens: ${k.opens}`} data-confirm-yes="Yes, it is lost">Lost</button>
              </form></td></tr>
          ))}
        </tbody></table>
        <AddForm title="Add a key"><form method="post" action="/committee/keys" class="row" style="align-items:end"><label class="field">Label<input name="label" required placeholder="K-05" /></label><label class="field grow">Opens<input name="opens" required placeholder="Front door" /></label><button class="btn btn-primary">Add key</button></form></AddForm>
      </section> : null}
      {show === 'child-safety' ? <section class="box">
        <h2>Child safety concerns</h2>
        <p class="small muted">Anyone on the committee can record a concern. Only the Child Safe Officer and president can read them.</p>
        <form method="post" action="/committee/concerns" class="stack"><label class="field">Record a concern<textarea name="body" required /></label><button class="btn btn-primary">Record securely</button></form>
        {concerns ? concerns.map((x: any) => <div class="card"><small class="muted">{prettyStamp(x.created_at, s.gallery.timezone)} · {x.name ?? 'Unknown'}</small><p style="white-space:pre-line">{x.body}</p></div>) : <p class="small">You can record, but not read, concerns.</p>}
      </section> : null}
    </CommitteeShell>
  ));
});
committee.post('/wwcc/:id', requirePerm('registers'), async (c) => {
  const f = await form(c);
  await c.env.DB.prepare(`INSERT INTO wwcc (person_id, check_number, verified_on, reverify_by, verified_by) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(person_id) DO UPDATE SET check_number = excluded.check_number, verified_on = excluded.verified_on, reverify_by = excluded.reverify_by, verified_by = excluded.verified_by`)
    .bind(Number(c.req.param('id')), f.check_number || null, f.verified_on || null, f.reverify_by || null, me(c).id).run();
  if (f.check_number && f.verified_on) await c.env.DB.prepare(`INSERT OR IGNORE INTO induction_steps (person_id, step) VALUES (?, 'wwcc')`).bind(Number(c.req.param('id'))).run();
  await audit(c.env.DB, { personId: me(c).id, action: 'wwcc.update', entity: 'person', entityId: c.req.param('id') });
  return c.redirect(withMsg('/committee/registers', 'Saved.'));
});
committee.post('/keys', requirePerm('registers'), async (c) => {
  const f = await form(c);
  await c.env.DB.prepare('INSERT INTO keys_register (label, opens) VALUES (?, ?)').bind(f.label, f.opens).run();
  return c.redirect(withMsg('/committee/registers', 'Key added.'));
});
committee.post('/keys/:id', requirePerm('registers'), async (c) => {
  const f = await form(c);
  const s = c.get('settings');
  const holder = f.holder ? Number(f.holder) : null;
  const status = f.action === 'lost' ? 'lost' : holder ? 'issued' : 'safe';
  await c.env.DB.prepare('UPDATE keys_register SET holder_id = ?, issued_on = CASE WHEN ? IS NULL THEN NULL WHEN holder_id IS ? THEN issued_on ELSE ? END, signed = ?, status = ? WHERE id = ?')
    .bind(holder, holder, holder, today(s.gallery.timezone), f.signed ? 1 : 0, status, Number(c.req.param('id'))).run();
  await audit(c.env.DB, { personId: me(c).id, action: `key.${status}`, entity: 'key', entityId: c.req.param('id'), after: f });
  return c.redirect(withMsg('/committee/registers', 'Saved.'));
});
committee.post('/concerns', async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  if (!f.body) return c.redirect('/committee/registers');
  await c.env.DB.prepare('INSERT INTO child_safety_concerns (body, recorded_by) VALUES (?, ?)').bind(f.body, me(c).id).run();
  const { sendEmail } = await import('../lib/email');
  await sendEmail(c.env, s, await recipientsFor(c.env.DB, s.alerts.child_safety), 'Child safety concern recorded', `${me(c).name} has recorded a child safety concern in the portal. Please sign in to read it. (Details are not included in email.)`);
  return c.redirect(withMsg('/committee/registers', 'Recorded. The Child Safe Officer has been notified.'));
});

// ---------- Volunteers ----------
committee.get('/contacts', (c) => c.redirect('/committee/people/phone-list'));
committee.get('/volunteers', (c) => c.redirect('/committee/people'));

committee.post('/volunteers', requirePerm('people.manage'), async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const email = f.email.toLowerCase();
  const back = backOr(f, '/committee/people');
  if (!f.name || !email) return c.redirect(withMsg(back, 'A name and email are needed.'));
  const exists = await c.env.DB.prepare('SELECT id FROM people WHERE email = ?').bind(email).first<{ id: number }>();
  if (exists) return c.redirect(withMsg(`/committee/people/${exists.id}`, 'Someone with that email already has a portal login. Here they are.'));
  const roles = Object.keys(s.roles).filter((r) => f[`role_${r}`]);
  if (!(await rolesChangeAllowed(c, [], roles.length ? roles : ['volunteer']))) return c.redirect(withMsg(back, ROLES_REFUSED));
  const r = await c.env.DB.prepare(`INSERT INTO people (name, email, phone, roles, inducted) VALUES (?, ?, ?, ?, ?)`)
    .bind(f.name, email, f.phone || null, JSON.stringify(roles.length ? roles : ['volunteer']), f.skip_induction ? 1 : 0).run();
  const id = Number(r.meta.last_row_id);
  if (f.skip_induction) await c.env.DB.prepare(`INSERT OR IGNORE INTO induction_steps (person_id, step) VALUES (?, 'signoff')`).bind(id).run();
  // Link their membership, if they're already a member.
  const memberId = Number(f.member_id) || null;
  if (memberId) await c.env.DB.prepare('UPDATE members SET person_id = ? WHERE id = ?').bind(id, memberId).run();
  else await c.env.DB.prepare('UPDATE members SET person_id = ? WHERE email = ? AND person_id IS NULL').bind(id, email).run();
  await audit(c.env.DB, { personId: me(c).id, action: 'person.create', entity: 'person', entityId: id, after: { name: f.name, email, roles, skipInduction: !!f.skip_induction } });
  if (f.skip_induction) await audit(c.env.DB, { personId: me(c).id, action: 'person.signoff', entity: 'person', entityId: id });
  if (f.welcome) {
    const { token } = await createLoginToken(c.env.DB, id, 60 * 24 * 7);
    await sendTemplate(c.env, s, email, 'welcome', { name: f.name.split(' ')[0], link: `${c.env.BASE_URL}/sign-in/${token}` });
  }
  return c.redirect(withMsg(`/committee/people/${id}`, `${f.name} can now use the portal.${f.welcome ? ' Welcome email sent. Tell them it may land in their Junk or Spam folder: search for "Rain Moth".' : ''}${f.skip_induction ? ' Signed off for solo shifts.' : ''}`));
});

const backTo = (id: number, m: string) => withMsg(`/committee/people/${id}`, m);

const ROLES_REFUSED = 'Not saved: only the chair, treasurer or secretary can give or take away roles other than volunteer and artist.';
const PROTECTED_REFUSED = 'Not done: this person has a committee or office-bearer role, so only the chair, treasurer or secretary can do this.';

/** Volunteer and artist can be changed by anyone who manages people; other roles need "Change roles". */
async function rolesChangeAllowed(c: Parameters<typeof canEditRoles>[0], before: string[], after: string[]): Promise<boolean> {
  const changed = [...before.filter((r) => !after.includes(r)), ...after.filter((r) => !before.includes(r))];
  if (changed.every((r) => EVERYDAY_ROLES.includes(r))) return true;
  return canEditRoles(c);
}

committee.post('/volunteers/:id/roles', requirePerm('people.manage'), async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const id = Number(c.req.param('id'));
  const roles = Object.keys(s.roles).filter((r) => f[`role_${r}`]);
  const before = await c.env.DB.prepare('SELECT roles FROM people WHERE id = ?').bind(id).first<{ roles: string }>();
  // Don't let someone lock the committee out by removing their own committee role.
  if (id === me(c).id && !roles.includes('committee') && JSON.parse(before?.roles ?? '[]').includes('committee')) return c.redirect(backTo(id, 'Not saved: you can’t remove your own committee role. Ask another committee member.'));
  const saved = roles.length ? roles : ['volunteer'];
  const was: string[] = JSON.parse(before?.roles ?? '[]');
  if (!(await rolesChangeAllowed(c, was, saved))) return c.redirect(backTo(id, ROLES_REFUSED));
  await c.env.DB.prepare('UPDATE people SET roles = ? WHERE id = ?').bind(JSON.stringify(saved), id).run();
  await audit(c.env.DB, { personId: me(c).id, action: 'person.roles', entity: 'person', entityId: id, before: before?.roles, after: { roles: saved } });
  return c.redirect(backTo(id, 'Roles saved.'));
});

// Each person sets their own tablet PIN at the tablet. The committee can only clear a forgotten one.
committee.post('/volunteers/:id/pin/clear', requirePerm('people.manage'), async (c) => {
  const id = Number(c.req.param('id'));
  if (id !== me(c).id && !(await canManagePerson(c, id))) return c.redirect(backTo(id, PROTECTED_REFUSED));
  await c.env.DB.prepare('UPDATE people SET pin_hash = NULL, pin_fails = 0, pin_locked_until = NULL WHERE id = ?').bind(id).run();
  await audit(c.env.DB, { personId: me(c).id, action: 'person.pin_clear', entity: 'person', entityId: id });
  return c.redirect(backTo(id, 'PIN cleared. They choose a new one next time they pick their name on the tablet.'));
});

committee.post('/volunteers/:id/remove', requirePerm('people.manage'), async (c) => {
  const id = Number(c.req.param('id'));
  if (id === me(c).id) return c.redirect(backTo(id, 'You can’t remove yourself.'));
  if (!(await canManagePerson(c, id))) return c.redirect(backTo(id, PROTECTED_REFUSED));
  await c.env.DB.prepare('UPDATE people SET active = 0 WHERE id = ?').bind(id).run();
  await endAllSessions(c.env.DB, id);
  await c.env.DB.prepare('UPDATE devices SET current_person_id = NULL WHERE current_person_id = ?').bind(id).run();
  await c.env.DB.prepare('UPDATE regular_shifts SET active = 0 WHERE person_id = ?').bind(id).run();
  await audit(c.env.DB, { personId: me(c).id, action: 'person.remove', entity: 'person', entityId: id });
  return c.redirect(backTo(id, 'Access removed. They have been signed out everywhere.'));
});
committee.post('/volunteers/:id/restore', requirePerm('people.manage'), async (c) => {
  if (!(await canRestorePerson(c, Number(c.req.param('id'))))) return c.redirect(backTo(Number(c.req.param('id')), PROTECTED_REFUSED));
  await c.env.DB.prepare('UPDATE people SET active = 1 WHERE id = ?').bind(Number(c.req.param('id'))).run();
  await audit(c.env.DB, { personId: me(c).id, action: 'person.restore', entity: 'person', entityId: c.req.param('id') });
  return c.redirect(backTo(Number(c.req.param('id')), 'Access restored.'));
});
committee.post('/volunteers/:id/link', requirePerm('people.manage'), async (c) => {
  const s = c.get('settings');
  const p = await c.env.DB.prepare('SELECT id, name, email FROM people WHERE id = ? AND active = 1').bind(Number(c.req.param('id'))).first<any>();
  if (p?.email) {
    const { sendSignIn } = await import('./auth');
    await sendSignIn(c, p, '/', 60 * 24);
  }
  return c.redirect(backTo(Number(c.req.param('id')), 'Sign-in link sent.'));
});
committee.post('/volunteers/:id/signoff', async (c) => {
  const f = await form(c);
  const id = Number(c.req.param('id'));
  if (!edit(c)) return c.redirect(backOr(f, `/committee/people/${id}`));
  await c.env.DB.prepare('UPDATE people SET inducted = 1 WHERE id = ?').bind(id).run();
  await c.env.DB.prepare(`INSERT OR IGNORE INTO induction_steps (person_id, step) VALUES (?, 'signoff')`).bind(id).run();
  await audit(c.env.DB, { personId: me(c).id, action: 'person.signoff', entity: 'person', entityId: id });
  return c.redirect(withMsg(backOr(f, `/committee/people/${id}`), 'Signed off for solo shifts.'));
});
committee.post('/devices/:id/revoke', requirePerm('people.manage'), async (c) => {
  await c.env.DB.prepare(`UPDATE devices SET revoked_at = datetime('now'), current_person_id = NULL WHERE id = ?`).bind(Number(c.req.param('id'))).run();
  await audit(c.env.DB, { personId: me(c).id, action: 'device.revoke', entity: 'device', entityId: c.req.param('id') });
  return c.redirect(withMsg('/committee/people/tablets', 'Tablet revoked. It can no longer open the desk screens.'));
});
