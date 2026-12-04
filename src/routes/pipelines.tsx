/** @jsxImportSource hono/jsx */
// Committee › To do › Pipelines, Committee meeting and Month end.
// A pipeline is a recurring job shown as stages with a count in each. Click a stage to see who or
// what is sitting there; each has the one button that moves it on.
import { Hono, type Context } from 'hono';
import type { Child } from 'hono/jsx';
import type { AppEnv } from '../env';
import { render, form, msg, withMsg } from '../lib/page';
import { CommitteeShell, Flash, Pill } from '../views/ui';
import { requireSignIn, requirePerm, can } from '../lib/auth';
import { today, addDays, prettyDate, prettyStamp } from '../lib/time';
import { money } from '../lib/money';
import { audit } from '../lib/audit';
import { sendTemplate } from '../lib/email';
import { memberStatus, quote, howToPay, lapseDate, getMember, STATUS_LABEL, GOOD_STANDING, type MemberRow } from '../lib/membership';
import { everyone } from './people';
import { artistPayoutsDue, backOr } from './committee';
import { tinBalance } from '../lib/cash';
import { decideMember } from './members';

type C = Context<AppEnv>;
const me = (c: C) => c.get('person')!;

export const pipelines = new Hono<AppEnv>();
pipelines.use('*', requireSignIn, requirePerm('committee.view'));

/** One thing sitting in a stage, with the button that moves it on. */
type Card = { title: string; detail?: string; href?: string; action?: Child };
type Stage = { id: string; label: string; hint: string; cards: Card[]; done?: boolean };
type Pipeline = { id: string; title: string; intro: string; stages: Stage[] };

const Post = ({ action, label, back, hidden, primary }: { action: string; label: string; back: string; hidden?: Record<string, string>; primary?: boolean }) => (
  <form method="post" action={action}>
    <input type="hidden" name="back" value={back} />
    {Object.entries(hidden ?? {}).map(([k, v]) => <input type="hidden" name={k} value={v} />)}
    <button class={`btn btn-sm ${primary ? 'btn-olive' : ''}`}>{label}</button>
  </form>
);
const Go = ({ href, label }: { href: string; label: string }) => <a class="btn btn-sm" href={href}>{label}</a>;

// ---------- Building each pipeline ----------
async function volunteerPipeline(c: C, back: string): Promise<Pipeline> {
  const s = c.get('settings');
  const db = c.env.DB;
  const now = today(s.gallery.timezone);
  const rows = (await everyone(c)).filter((r) => r.kind === 'person' && r.active && r.roles.includes('volunteer'));
  const booked = new Set(((await db.prepare(`SELECT DISTINCT person_id FROM shift_signups WHERE date >= ?`).bind(now).all<{ person_id: number }>()).results ?? []).map((x) => x.person_id));
  const everDid = new Set(((await db.prepare(`SELECT DISTINCT person_id FROM shift_logs`).all<{ person_id: number }>()).results ?? []).map((x) => x.person_id));
  const recent = new Set(((await db.prepare(`SELECT DISTINCT person_id FROM shift_logs WHERE date >= ?`).bind(addDays(now, -90)).all<{ person_id: number }>()).results ?? []).map((x) => x.person_id));
  const st: Stage[] = [
    { id: 'invited', label: 'Not started', hint: 'Added, but they have never signed in or done a shift. Check they got their welcome email.', cards: [] },
    { id: 'induction', label: 'In induction', hint: 'Started, but not yet signed off for solo shifts.', cards: [] },
    { id: 'member', label: 'Not a financial member', hint: 'Signed off, but their membership is not paid up.', cards: [] },
    { id: 'noshift', label: 'Nothing booked', hint: 'Ready to go, but no shift booked and none in the last 3 months.', cards: [] },
    { id: 'active', label: 'On the roster', hint: 'Has a shift booked or did one recently.', cards: [], done: true },
  ];
  const edit = can(c, 'committee.edit') || can(c, 'roster.manage');
  const manage = can(c, 'people.manage');
  for (const r of rows) {
    const href = `/committee/people/${r.id}`;
    const card: Card = { title: r.name, href };
    const good = !!r.status && GOOD_STANDING.includes(r.status);
    if (!r.inducted && !r.lastSeen && !everDid.has(r.id)) {
      card.detail = r.email ?? 'No email address';
      if (manage && r.email) card.action = <Post action={`/committee/volunteers/${r.id}/link`} label="Send a new sign-in link" back={back} />;
      st[0].cards.push(card);
    } else if (!r.inducted) {
      card.detail = r.lastSeen ? `Last signed in ${prettyStamp(r.lastSeen, s.gallery.timezone)}` : 'Has done shifts on the tablet';
      if (edit) card.action = <Post action={`/committee/volunteers/${r.id}/signoff`} label="Sign off for solo shifts" back={back} primary />;
      st[1].cards.push(card);
    } else if (!good) {
      card.detail = r.status ? STATUS_LABEL[r.status] : 'Not on the members list';
      card.action = <Go href={r.member ? `/committee/members/${r.member.id}` : href} label={r.member ? 'Open membership' : 'Add as a member'} />;
      st[2].cards.push(card);
    } else if (!booked.has(r.id) && !recent.has(r.id)) {
      card.detail = r.phone ?? r.email ?? '';
      card.action = <Go href="/roster?all=1" label="Find them a shift" />;
      st[3].cards.push(card);
    } else {
      card.detail = booked.has(r.id) ? 'Shift booked' : 'Did a shift in the last 3 months';
      st[4].cards.push(card);
    }
  }
  return { id: 'volunteer', title: 'New volunteers', intro: 'From being added to being on the roster.', stages: st };
}

async function membershipPipeline(c: C, back: string): Promise<Pipeline> {
  const s = c.get('settings');
  const now = today(s.gallery.timezone);
  const rows = (await c.env.DB.prepare('SELECT * FROM members WHERE declined_at IS NULL AND ended_at IS NULL ORDER BY name').all<MemberRow>()).results ?? [];
  const st: Stage[] = [
    { id: 'decision', label: 'Waiting for committee', hint: 'Applications and reinstatements to decide at the next meeting (rules 6.5 and 9.3).', cards: [] },
    { id: 'unpaid', label: 'Approved, not paid', hint: 'Approved by the committee but no subscription received yet.', cards: [] },
    { id: 'due', label: 'Renewal due', hint: `Paid up, but due within ${s.membership.reminder_days_before} days. Reminders go out by themselves; you can also send one now.`, cards: [] },
    { id: 'overdue', label: 'Overdue', hint: `Past their renewal date. They stop being a member ${s.membership.grace_months} months after it (rule 9.3).`, cards: [] },
    { id: 'current', label: 'Members', hint: 'Paid up, or Honorary Life Members.', cards: [], done: true },
    { id: 'lapsed', label: 'Lapsed', hint: 'No longer members. Paying again needs committee reinstatement.', cards: [], done: true },
  ];
  const manage = can(c, 'people.manage');
  for (const m of rows) {
    const status = memberStatus(m, now, s.membership.grace_months);
    const href = `/committee/members/${m.id}`;
    const card: Card = { title: `${m.name}`, detail: `${m.member_no} · ${STATUS_LABEL[status]}`, href };
    if (['applied', 'applied_paid', 'reinstate'].includes(status)) {
      card.action = <Go href="/committee/meeting" label="Decide at the meeting" />;
      st[0].cards.push(card);
    } else if (status === 'unpaid') {
      card.action = <Go href={href} label="Record a payment" />;
      st[1].cards.push(card);
    } else if (status === 'current' && m.paid_until && m.paid_until <= addDays(now, s.membership.reminder_days_before)) {
      card.detail = `${m.member_no} · paid until ${prettyDate(m.paid_until)}`;
      card.action = <>{manage && m.email ? <Post action={`/committee/pipelines/remind/${m.id}`} label="Send a reminder now" back={back} /> : null}<Go href={href} label="Record a payment" /></>;
      st[2].cards.push(card);
    } else if (status === 'overdue') {
      card.detail = `${m.member_no} · was due ${prettyDate(addDays(m.paid_until!, 1))}`;
      card.action = <>{manage && m.email ? <Post action={`/committee/pipelines/remind/${m.id}`} label="Send a reminder now" back={back} /> : null}<Go href={href} label="Record a payment" /></>;
      st[3].cards.push(card);
    } else if (status === 'lapsed') {
      st[5].cards.push(card);
    } else {
      st[4].cards.push(card);
    }
  }
  return { id: 'membership', title: 'Membership', intro: 'From applying to renewing.', stages: st };
}

async function artistPipeline(c: C): Promise<Pipeline> {
  const db = c.env.DB;
  const apps = can(c, 'applications') ? (await db.prepare(`SELECT id, name, status, created_at FROM applications WHERE status IN ('new', 'shortlisted') ORDER BY created_at`).all<any>()).results ?? [] : [];
  const byStatus = (await db.prepare(`SELECT i.artist_id, p.name, i.status, COUNT(*) AS n FROM items i JOIN people p ON p.id = i.artist_id WHERE i.kind = 'artwork' AND i.status IN ('expected', 'in_gallery', 'reserved', 'returning') GROUP BY i.artist_id, i.status ORDER BY p.name`).all<any>()).results ?? [];
  const pay = can(c, 'money.view') ? await artistPayoutsDue(db) : [];
  const pieces = (n: number) => `${n} piece${n === 1 ? '' : 's'}`;
  const group = (status: string, action: (r: any) => Child, detail: (r: any) => string) => byStatus.filter((r: any) => r.status === status).map((r: any) => ({ title: r.name, detail: detail(r), href: `/committee/people/${r.artist_id}`, action: action(r) }));
  const stock = (r: any) => <Go href={`/committee/stock?status=all&artist=${r.artist_id}`} label="Their stock" />;
  const st: Stage[] = [
    { id: 'applied', label: 'Applied', hint: 'Applications to exhibit that need a decision.', cards: apps.map((a: any) => ({ title: a.name, detail: `${a.status === 'shortlisted' ? 'Shortlisted' : 'New'} · ${prettyDate(a.created_at.slice(0, 10))}`, action: <Go href="/committee/applications" label="Review" /> })) },
    { id: 'expected', label: 'Pieces listed', hint: 'The artist has listed pieces in their portal. Numbers are given at drop-off on the tablet.', cards: group('expected', stock, (r) => `${pieces(r.n)} to bring in`) },
    { id: 'showing', label: 'On display', hint: 'In the gallery, for sale.', cards: group('in_gallery', stock, (r) => pieces(r.n)), done: true },
    { id: 'reddot', label: 'Sold, waiting for collection', hint: 'Red dot sales. The artist is paid once the buyer has collected.', cards: group('reserved', stock, (r) => `${pieces(r.n)} with a red dot`) },
    { id: 'topay', label: 'Artist to be paid', hint: 'Sold and collected; the artist has not been paid yet.', cards: pay.map((p: any) => ({ title: p.name, detail: `${money(Math.round(p.owed))}${p.last4 ? '' : ' · no bank details yet'}`, href: `/committee/people/${p.artist_id}`, action: <Go href="/committee/money" label="Pay" /> })) },
    { id: 'returning', label: 'Going back to the artist', hint: 'Unsold pieces waiting for the artist to collect.', cards: group('returning', stock, (r) => `${pieces(r.n)} to collect`) },
  ];
  return { id: 'artist', title: 'Artists and their work', intro: 'From applying to exhibit to being paid or collecting unsold work.', stages: st };
}

const NEXT: Record<string, [string, string]> = { open: ['booked', 'Booked in'], booked: ['fixed', 'Mark fixed'], fixed: ['closed', 'Close'] };
async function maintenancePipeline(c: C, back: string): Promise<Pipeline> {
  const hide = can(c, 'incidents.view') ? '' : `AND kind != 'incident'`;
  const rows = (await c.env.DB.prepare(`SELECT * FROM reports WHERE (status != 'closed' OR created_at >= datetime('now', '-60 days')) ${hide} ORDER BY created_at`).all<any>()).results ?? [];
  const tz = c.get('settings').gallery.timezone;
  const edit = can(c, 'reports.manage');
  const card = (r: any): Card => ({
    title: `${r.kind === 'incident' ? 'Incident' : r.kind === 'hazard' ? 'Hazard' : 'Repair'}: ${r.description}`,
    detail: `${prettyStamp(r.created_at, tz)}${r.status_note ? ` · ${r.status_note}` : ''}`,
    href: `/committee/records#report-${r.id}`,
    action: edit && NEXT[r.status] ? <Post action={`/committee/reports/${r.id}`} label={NEXT[r.status][1]} back={back} hidden={{ status: NEXT[r.status][0], note: r.status_note ?? '' }} primary /> : undefined,
  });
  const by = (status: string) => rows.filter((r: any) => r.status === status).map(card);
  return {
    id: 'maintenance', title: 'Maintenance and incidents', intro: 'Reported on the tablet, then booked in, fixed and closed. Add a note on the Records page.',
    stages: [
      { id: 'open', label: 'Reported', hint: 'Nobody has dealt with these yet.', cards: by('open') },
      { id: 'booked', label: 'Booked in', hint: 'Someone is organised to fix it.', cards: by('booked') },
      { id: 'fixed', label: 'Fixed', hint: 'Fixed; close once checked.', cards: by('fixed') },
      { id: 'closed', label: 'Closed', hint: 'Closed in the last 60 days.', cards: by('closed'), done: true },
    ],
  };
}

const StageStrip = ({ p, selected }: { p: Pipeline; selected?: string }) => (
  <nav class="stages" aria-label={`${p.title} stages`}>
    {p.stages.map((st, i) => (
      <>
        {i ? <span class="stage-arrow" aria-hidden="true">›</span> : null}
        <a class={`stage ${st.cards.length && !st.done ? 'waiting' : ''}`} href={`/committee/pipelines?p=${p.id}&stage=${st.id}#${p.id}`} aria-current={selected === st.id ? 'true' : undefined}>
          <span class="big-number">{st.cards.length}</span><span>{st.label}</span>
        </a>
      </>
    ))}
  </nav>
);

const StageList = ({ st }: { st: Stage }) => (
  <div class="stack" style="gap:8px">
    <p class="small muted" style="margin:0">{st.hint}</p>
    {st.cards.length === 0 ? <p class="muted">Nobody here.</p> : st.cards.map((x) => (
      <div class="todo"><div>{x.href ? <a href={x.href}><b>{x.title}</b></a> : <b>{x.title}</b>}{x.detail ? <small class="muted">{x.detail}</small> : null}</div><div class="row">{x.action}</div></div>
    ))}
  </div>
);

pipelines.get('/', async (c) => {
  const pick = c.req.query('p');
  const stage = c.req.query('stage');
  const back = `/committee/pipelines${pick ? `?p=${pick}&stage=${stage ?? ''}` : ''}`;
  const all = [await volunteerPipeline(c, back), await membershipPipeline(c, back), await artistPipeline(c), await maintenancePipeline(c, back)];
  return render(c, 'Pipelines', (
    <CommitteeShell active="To do" tab="Pipelines">
      <h1>Pipelines</h1>
      <p class="muted">Each row is a job the committee does again and again. Red boxes have something waiting. Click a box to see who or what is in it.</p>
      <Flash msg={msg(c)} />
      {all.map((p) => {
        const open = p.id === pick ? p.stages.find((x) => x.id === stage) : undefined;
        return (
          <section class="box" id={p.id}>
            <div class="row" style="justify-content:space-between"><h2>{p.title}</h2><span class="small muted">{p.intro}</span></div>
            <StageStrip p={p} selected={open?.id} />
            {open ? <><h3 style="margin:8px 0 0">{open.label}</h3><StageList st={open} /></> : null}
          </section>
        );
      })}
      <section class="box">
        <div class="row" style="justify-content:space-between"><h2>Month end</h2><a class="btn btn-sm" href="/committee/month-end">Open the checklist</a></div>
        <p class="small muted" style="margin:0">Takings checked, cash banked, artists paid, tin reconciled, visitor numbers sent.</p>
      </section>
    </CommitteeShell>
  ));
});

pipelines.post('/remind/:id', requirePerm('people.manage'), async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const m = await getMember(c.env.DB, Number(c.req.param('id')));
  const back = backOr(f, '/committee/pipelines?p=membership');
  if (!m?.email || !m.paid_until) return c.redirect(withMsg(back, 'No reminder sent: no email address or nothing to renew.'));
  const now = today(s.gallery.timezone);
  const status = memberStatus(m, now, s.membership.grace_months);
  const q = quote(s, m, now);
  const vars = { name: m.name.split(' ')[0], member_no: m.member_no, until: prettyDate(m.paid_until, true), amount: money(q.amount), how_to_pay: howToPay(s, m.member_no), grace: s.membership.grace_months, lapse_on: prettyDate(lapseDate(m.paid_until, s.membership.grace_months), true) };
  await sendTemplate(c.env, s, m.email, status === 'overdue' ? 'membership_overdue' : 'membership_due', vars);
  await audit(c.env.DB, { personId: me(c).id, action: 'member.remind', entity: 'member', entityId: m.id });
  return c.redirect(withMsg(back, `Reminder sent to ${m.name}.`));
});

// ---------- Committee meeting pack ----------
export const meeting = new Hono<AppEnv>();
meeting.use('*', requireSignIn, requirePerm('committee.view'));

meeting.get('/', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const tz = s.gallery.timezone;
  const now = today(tz);
  const members = ((await db.prepare('SELECT * FROM members WHERE declined_at IS NULL AND ended_at IS NULL ORDER BY applied_at').all<MemberRow>()).results ?? [])
    .map((m) => ({ m, st: memberStatus(m, now, s.membership.grace_months) }))
    .filter((x) => ['applied', 'applied_paid', 'reinstate'].includes(x.st));
  const apps = can(c, 'applications') ? (await db.prepare(`SELECT a.*, k.title AS call_title FROM applications a LEFT JOIN calls k ON k.id = a.call_id WHERE a.status IN ('new', 'shortlisted') ORDER BY a.created_at`).all<any>()).results ?? [] : [];
  const hide = can(c, 'incidents.view') ? '' : `AND kind != 'incident'`;
  const reports = (await db.prepare(`SELECT * FROM reports WHERE status IN ('open', 'booked') ${hide} ORDER BY created_at`).all<any>()).results ?? [];
  const concerns = can(c, 'child_safety.view') ? (await db.prepare(`SELECT COUNT(*) AS n FROM child_safety_concerns WHERE created_at >= datetime('now', '-90 days')`).first<{ n: number }>())?.n ?? 0 : null;
  const pay = can(c, 'money.view') ? await artistPayoutsDue(db) : [];
  const manage = can(c, 'people.manage');
  return render(c, 'Committee meeting', (
    <CommitteeShell active="To do" tab="Committee meeting">
      <div class="row no-print" style="justify-content:space-between"><h1>Committee meeting</h1><button class="btn btn-sm" type="button" onclick="window.print()">Print</button></div>
      <h1 class="print-only">Rain Moth Gallery committee meeting: items for decision</h1>
      <p class="muted">Everything waiting for a committee decision, as at {prettyDate(now, true)}. Print it for the meeting, then record the decisions here afterwards.</p>
      <Flash msg={msg(c)} />

      <section class="box">
        <h2>Membership applications and reinstatements ({members.length})</h2>
        {members.length === 0 ? <p class="muted">None waiting.</p> : (
          <form method="post" action="/committee/meeting/members" class="stack">
            <div class="scroll-x"><table class="data"><thead><tr><th>Name</th><th>Applied</th><th>Paid</th><th>Decision</th><th>Nominated by</th><th>Seconded by</th></tr></thead><tbody>
              {members.map(({ m, st }) => (
                <tr>
                  <td><a href={`/committee/members/${m.id}`}><b>{m.name}</b></a><br /><small class="muted">{m.member_no} · {s.membership.types.find((t) => t.id === m.type)?.name ?? m.type}{st === 'reinstate' ? ' · asking to be reinstated' : ''}</small></td>
                  <td>{prettyDate(m.applied_at.slice(0, 10))}</td>
                  <td>{m.paid_until ? 'Yes' : 'No'}</td>
                  <td><select name={`d_${m.id}`} disabled={!manage} style="min-width:150px"><option value="">Leave for now</option><option value="approve">{st === 'reinstate' ? 'Reinstate' : 'Approve'}</option><option value="decline">Not approved</option></select></td>
                  <td>{st === 'reinstate' ? <span class="muted">Not needed</span> : <input name={`n_${m.id}`} placeholder="Same as below" disabled={!manage} style="min-width:140px" />}</td>
                  <td>{st === 'reinstate' ? <span class="muted">Not needed</span> : <input name={`s_${m.id}`} placeholder="Same as below" disabled={!manage} style="min-width:140px" />}</td>
                </tr>
              ))}
            </tbody></table></div>
            {manage ? (
              <div class="no-print stack">
                <div class="grid3" style="align-items:end">
                  <label class="field">Meeting date<input type="date" name="meeting_date" value={now} required /></label>
                  <label class="field">Nominated by (everyone else)<input name="nominated_by" /></label>
                  <label class="field">Seconded by (everyone else)<input name="seconded_by" /></label>
                </div>
                <div><button class="btn btn-primary">Record decisions</button></div>
                <p class="small muted">Approved members are emailed with how to pay. Anyone left as "Leave for now" stays on this list.</p>
              </div>
            ) : null}
          </form>
        )}
      </section>

      {can(c, 'applications') ? (
        <section class="box">
          <div class="row" style="justify-content:space-between"><h2>Artist applications ({apps.length})</h2><a class="btn btn-sm no-print" href="/committee/applications">Decide on the Applications page</a></div>
          {apps.length === 0 ? <p class="muted">None waiting.</p> : (
            <table class="data"><thead><tr><th>Artist</th><th>For</th><th>Medium</th><th>Status</th></tr></thead><tbody>
              {apps.map((a: any) => <tr><td><b>{a.name}</b><br /><small class="muted">{a.town ?? ''}</small></td><td>{a.call_title ?? ''}</td><td>{a.medium ?? ''}</td><td>{a.status === 'shortlisted' ? 'Shortlisted' : 'New'}</td></tr>)}
            </tbody></table>
          )}
        </section>
      ) : null}

      <section class="box">
        <h2>Repairs, hazards and incidents still open ({reports.length})</h2>
        {reports.length === 0 ? <p class="muted">None.</p> : (
          <table class="data"><thead><tr><th>What</th><th>Reported</th><th>Status</th></tr></thead><tbody>
            {reports.map((r: any) => <tr><td><b>{r.kind === 'incident' ? 'Incident' : r.kind === 'hazard' ? 'Hazard' : 'Repair'}</b>: {r.description}</td><td>{prettyStamp(r.created_at, tz)}</td><td>{r.status === 'booked' ? 'Booked in' : 'Not dealt with'}{r.status_note ? `: ${r.status_note}` : ''}</td></tr>)}
          </tbody></table>
        )}
      </section>

      {pay.length ? (
        <section class="box">
          <h2>Artist payments due ({pay.length})</h2>
          <table class="data"><thead><tr><th>Artist</th><th>Owed</th></tr></thead><tbody>{pay.map((p: any) => <tr><td>{p.name}</td><td>{money(Math.round(p.owed))}</td></tr>)}</tbody></table>
        </section>
      ) : null}

      {concerns !== null ? (
        <section class="box">
          <h2>Child safety</h2>
          <p>{concerns === 0 ? 'No concerns recorded in the last 90 days.' : `${concerns} concern${concerns === 1 ? '' : 's'} recorded in the last 90 days. Details are in Records › Registers (not printed here).`}</p>
        </section>
      ) : null}
    </CommitteeShell>
  ));
});

meeting.post('/members', requirePerm('people.manage'), async (c) => {
  const f = await form(c);
  const ids = Object.keys(f).filter((k) => k.startsWith('d_') && f[k]).map((k) => Number(k.slice(2)));
  if (!ids.length) return c.redirect(withMsg('/committee/meeting', 'No decisions chosen, so nothing was recorded.'));
  const out: string[] = [];
  for (const id of ids) {
    const m = await getMember(c.env.DB, id);
    if (!m) continue;
    const r = await decideMember(c, m, { decision: f[`d_${id}`], meeting_date: f.meeting_date, nominated_by: f[`n_${id}`] || f.nominated_by, seconded_by: f[`s_${id}`] || f.seconded_by });
    out.push(r.msg);
  }
  return c.redirect(withMsg('/committee/meeting', out.join(' ')));
});

// ---------- Month end ----------
export const monthEnd = new Hono<AppEnv>();
monthEnd.use('*', requireSignIn, requirePerm('committee.view'));

const STEPS: { id: string; title: string; how: string }[] = [
  { id: 'takings', title: 'Takings differences checked', how: 'Look at each shift where the cash or EFTPOS didn’t match and follow up.' },
  { id: 'banked', title: 'Cash banked', how: 'Cash taken out of the tin for banking is recorded on the tablet (Treasurer › Banking).' },
  { id: 'artists', title: 'Artists paid', how: 'Everyone owed for sold and collected work has been paid.' },
  { id: 'tin', title: 'Cash tin counted and matches', how: 'Count the tin and compare with what the portal says it should hold.' },
  { id: 'visitors', title: 'Visitor numbers sent', how: 'Download the visitor report for the VIO, if it’s due.' },
];
const monthName = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString('en-AU', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const prevMonth = (ym: string) => { const [y, m] = ym.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; };

monthEnd.get('/', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const tz = s.gallery.timezone;
  const now = today(tz);
  // Before the 15th, the month to close off is last month.
  const fallback = Number(now.slice(8)) < 15 ? prevMonth(now.slice(0, 7)) : now.slice(0, 7);
  const ym = /^\d{4}-\d{2}$/.test(c.req.query('m') ?? '') ? c.req.query('m')! : fallback;
  const from = `${ym}-01`, to = `${ym}-31`;
  const done = new Map(((await db.prepare(`SELECT e.*, p.name FROM month_end e LEFT JOIN people p ON p.id = e.done_by WHERE month = ?`).bind(ym).all<any>()).results ?? []).map((x: any) => [x.step, x]));
  const money_ = can(c, 'money.view');
  const diffs = money_ ? (await db.prepare(`SELECT COUNT(*) AS n FROM shift_logs WHERE ended_at IS NOT NULL AND date BETWEEN ? AND ? AND (ABS(COALESCE(cash_counted_cents,0) - COALESCE(cash_expected_cents,0)) > 0 OR ABS(COALESCE(eftpos_slip_cents,0) - COALESCE(eftpos_expected_cents,0)) > 0)`).bind(from, to).first<{ n: number }>())?.n ?? 0 : null;
  const banked = money_ ? await db.prepare(`SELECT COUNT(*) AS n, SUM(-amount_cents) AS total FROM cash_movements WHERE kind = 'banking' AND substr(at, 1, 7) = ?`).bind(ym).first<{ n: number; total: number | null }>() : null;
  const pay = money_ ? await artistPayoutsDue(db) : null;
  const tin = money_ ? await tinBalance(db) : null;
  const info: Record<string, Child> = {
    takings: diffs === null ? null : <>{diffs} shift{diffs === 1 ? '' : 's'} with a difference this month. <a href="/committee/money#differences">Look at them</a></>,
    banked: banked === null ? null : <>{banked?.n ? `${banked.n} banking${banked.n === 1 ? '' : 's'} recorded, ${money(banked.total ?? 0)} in total.` : 'No banking recorded this month.'}</>,
    artists: pay === null ? null : <>{pay.length ? <>{pay.length} artist{pay.length === 1 ? '' : 's'} still owed {money(Math.round(pay.reduce((t: number, p: any) => t + p.owed, 0)))}. <a href="/committee/money">Pay them</a></> : 'Nobody is owed anything right now.'}</>,
    tin: tin === null ? null : <>The tin should hold {money(tin)} right now. <a href="/committee/money">Cash tin</a></>,
    visitors: <><a href="/committee/reports">Reports for the VIO and AGM</a></>,
  };
  const count = STEPS.filter((x) => done.has(x.id)).length;
  const months = Array.from({ length: 6 }, (_, i) => { let m = now.slice(0, 7); for (let k = 0; k < i; k++) m = prevMonth(m); return m; });
  const edit = can(c, 'money.edit') || can(c, 'committee.edit');
  return render(c, 'Month end', (
    <CommitteeShell active="To do" tab="Month end">
      <div class="row" style="justify-content:space-between"><h1>Month end: {monthName(ym)}</h1><Pill color={count === STEPS.length ? 'olive' : 'mustard'}>{count} of {STEPS.length} done</Pill></div>
      <Flash msg={msg(c)} />
      <nav class="filters" aria-label="Month">{months.map((m) => <a href={`/committee/month-end?m=${m}`} aria-current={m === ym ? 'page' : undefined}>{monthName(m)}</a>)}</nav>
      <section class="box">
        <div class="todo-group">
          {STEPS.map((x) => {
            const d = done.get(x.id);
            return (
              <div class={`todo ${d ? '' : 'urgent'}`} style={d ? 'opacity:.85' : undefined}>
                <div><b>{d ? '✓ ' : ''}{x.title}</b><small class="muted">{d ? `Done by ${d.name ?? 'someone'} on ${prettyStamp(d.done_at, tz)}` : x.how}</small>{!d && info[x.id] ? <small>{info[x.id]}</small> : null}</div>
                <div class="row">{edit ? (
                  <form method="post" action={`/committee/month-end/${ym}/${x.id}`}><input type="hidden" name="done" value={d ? '0' : '1'} /><button class={`btn btn-sm ${d ? '' : 'btn-olive'}`}>{d ? 'Undo' : 'Mark done'}</button></form>
                ) : null}</div>
              </div>
            );
          })}
        </div>
        {!money_ ? <p class="small muted">Money figures are only shown to people with money permission.</p> : null}
      </section>
    </CommitteeShell>
  ));
});

monthEnd.post('/:ym{[0-9]{4}-[0-9]{2}}/:step', async (c) => {
  if (!(can(c, 'money.edit') || can(c, 'committee.edit'))) return c.redirect('/committee/month-end');
  const f = await form(c);
  const ym = c.req.param('ym');
  const step = c.req.param('step');
  if (!STEPS.some((x) => x.id === step)) return c.redirect('/committee/month-end');
  if (f.done === '1') await c.env.DB.prepare(`INSERT OR REPLACE INTO month_end (month, step, done_by) VALUES (?, ?, ?)`).bind(ym, step, me(c).id).run();
  else await c.env.DB.prepare(`DELETE FROM month_end WHERE month = ? AND step = ?`).bind(ym, step).run();
  await audit(c.env.DB, { personId: me(c).id, action: f.done === '1' ? 'month_end.done' : 'month_end.undo', entity: 'month_end', entityId: `${ym}:${step}` });
  return c.redirect(withMsg(`/committee/month-end?m=${ym}`, f.done === '1' ? 'Marked done.' : 'Marked not done.'));
});
