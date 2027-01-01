/** @jsxImportSource hono/jsx */
// Committee › People: everyone in one list (portal logins and members), one page per person,
// Friends of the Rain Moth (the newsletter list), the phone list and the gallery tablets.
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../env';
import { render, form, msg, withMsg } from '../lib/page';
import { CommitteeShell, AddForm, Flash, Pill, areasFor } from '../views/ui';
import { parsePrefs, OPTIONAL_EMAILS } from '../lib/email';
import { EmailPrefsFields, prefsFromForm } from './phone';
import { requireSignIn, requirePerm, can, permissionsOf, rowToPerson, canManagePerson } from '../lib/auth';
import { today, addDays, prettyDate, prettyStamp } from '../lib/time';
import { money } from '../lib/money';
import { audit } from '../lib/audit';
import { memberStatus, STATUS_LABEL, GOOD_STANDING, type MemberRow, type MemberStatus } from '../lib/membership';
import { ContactsList } from './contacts';
import { toCsv, backOr } from './committee';

export const people = new Hono<AppEnv>();
people.use('*', requireSignIn, requirePerm('committee.view'));
export const committeeSearch = new Hono<AppEnv>();
committeeSearch.use('*', requireSignIn, requirePerm('committee.view'));

type C = Context<AppEnv>;
const me = (c: C) => c.get('person')!;
const manage = (c: C) => can(c, 'people.manage');
const noFill = { autocomplete: 'off', 'data-bwignore': 'true', 'data-1p-ignore': true, 'data-lpignore': 'true' } as const;

const pieces = (n: number | null | undefined) => `${n ?? 0} piece${n === 1 ? '' : 's'}`;
const ROLE_LABEL = (r: string) => r.replace(/_/g, ' ').replace(/^./, (x) => x.toUpperCase());
const MEMBER_PILL: Record<MemberStatus, 'olive' | 'red' | 'mustard' | 'cream' | 'grey'> = {
  current: 'olive', honorary: 'olive', overdue: 'mustard', lapsed: 'red', unpaid: 'mustard', applied: 'cream', applied_paid: 'cream', reinstate: 'mustard', declined: 'grey', ended: 'grey',
};

type PersonRow = { id: number; name: string; email: string | null; phone: string | null; roles: string; active: number; inducted: number; last_seen_at: string | null };
type Row = {
  kind: 'person' | 'member'; id: number; href: string; name: string; email: string | null; phone: string | null;
  roles: string[]; active: boolean; inducted: boolean; login: boolean; member: MemberRow | null; status: MemberStatus | null; lastSeen: string | null;
};

/** Everyone: portal logins, plus members who don't have one. Membership is matched by link, then by email. */
async function everyone(c: C): Promise<Row[]> {
  const s = c.get('settings');
  const db = c.env.DB;
  const now = today(s.gallery.timezone);
  const ppl = (await db.prepare('SELECT id, name, email, phone, roles, active, inducted, last_seen_at FROM people ORDER BY name').all<PersonRow>()).results ?? [];
  const mems = (await db.prepare('SELECT * FROM members ORDER BY ended_at IS NOT NULL, id DESC').all<MemberRow>()).results ?? [];
  const used = new Set<number>();
  const rows: Row[] = ppl.map((p) => {
    const m = mems.find((x) => x.person_id === p.id) ?? (p.email ? mems.find((x) => !x.person_id && x.email?.toLowerCase() === p.email!.toLowerCase()) : undefined) ?? null;
    if (m) used.add(m.id);
    return {
      kind: 'person', id: p.id, href: `/committee/people/${p.id}`, name: p.name, email: p.email, phone: p.phone, roles: JSON.parse(p.roles || '[]'),
      active: !!p.active, inducted: !!p.inducted, login: true, member: m, status: m ? memberStatus(m, now, s.membership.grace_months) : null, lastSeen: p.last_seen_at,
    };
  });
  for (const m of mems) {
    if (used.has(m.id) || m.person_id) continue;
    rows.push({ kind: 'member', id: m.id, href: `/committee/members/${m.id}`, name: m.name, email: m.email, phone: m.phone, roles: [], active: false, inducted: false, login: false, member: m, status: memberStatus(m, now, s.membership.grace_months), lastSeen: null });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

const FILTERS: [string, string, (r: Row) => boolean][] = [
  ['all', 'Everyone', (r) => (r.kind === 'person' ? r.active : r.status !== 'ended' && r.status !== 'declined')],
  ['volunteers', 'Volunteers', (r) => r.active && r.roles.includes('volunteer')],
  ['committee', 'Committee', (r) => r.active && r.roles.includes('committee')],
  ['artists', 'Artists', (r) => r.active && r.roles.includes('artist')],
  ['members', 'Members in good standing', (r) => !!r.status && GOOD_STANDING.includes(r.status)],
  ['not_member', 'Not a member', (r) => r.active && !(r.status && GOOD_STANDING.includes(r.status))],
  ['induction', 'Still in induction', (r) => r.active && r.roles.includes('volunteer') && !r.inducted],
  ['no_login', 'Members without a login', (r) => !r.login && r.status !== 'ended' && r.status !== 'declined'],
  ['removed', 'Access removed', (r) => r.kind === 'person' && !r.active],
];

/** Tick boxes for roles, used when adding someone or giving a member access. */
export const RoleTicks = ({ c, checked = ['volunteer'] }: { c: C; checked?: string[] }) => (
  <fieldset style="border:0;padding:0;margin:0" class="stack">
    <legend class="field-label">What they do</legend>
    <div class="row" style="gap:6px 18px">
      {Object.keys(c.get('settings').roles).map((r) => <label class="check"><input type="checkbox" name={`role_${r}`} value="1" checked={checked.includes(r)} />{ROLE_LABEL(r)}</label>)}
    </div>
  </fieldset>
);

// ---------- Everyone ----------
people.get('/', async (c) => {
  const show = FILTERS.some(([k]) => k === c.req.query('show')) ? c.req.query('show')! : 'all';
  const q = (c.req.query('q') ?? '').trim().toLowerCase();
  const rows = await everyone(c);
  const test = FILTERS.find(([k]) => k === show)![2];
  const shown = rows.filter(test).filter((r) => !q || `${r.name} ${r.email ?? ''} ${r.phone ?? ''} ${r.member?.member_no ?? ''} ${r.member?.town ?? ''}`.toLowerCase().includes(q));
  const link = (k: string) => `/committee/people?show=${k}${q ? `&q=${encodeURIComponent(q)}` : ''}`;
  return render(c, 'People', (
    <CommitteeShell active="People" tab="Everyone">
      <div class="row" style="justify-content:space-between"><h1>People</h1>{manage(c) ? <a class="btn btn-primary btn-sm" href="#add">Add someone</a> : null}</div>
      <Flash msg={msg(c)} />
      <nav class="filters" aria-label="Show">
        {FILTERS.map(([k, label, t]) => <a href={link(k)} aria-current={k === show ? 'page' : undefined}>{label} ({rows.filter(t).length})</a>)}
      </nav>
      <form method="get" class="row" style="align-items:end">
        <input type="hidden" name="show" value={show} />
        <label class="field grow">Search<input name="q" value={c.req.query('q') ?? ''} placeholder="Name, email, phone, member number or town" {...noFill} /></label>
        <button class="btn">Find</button>{q ? <a class="btn" href={link(show).replace(/&q=.*/, '')}>Clear</a> : null}
      </form>
      <section class="box">
        <div class="scroll-x"><table class="data"><thead><tr><th>Name</th><th>What they do</th><th>Membership</th><th>Portal</th><th></th></tr></thead><tbody>
          {shown.map((r) => (
            <tr>
              <td><a href={r.href}><b>{r.name}</b></a><br /><small class="muted" style="overflow-wrap:anywhere">{[r.email, r.phone].filter(Boolean).join(' · ') || 'No contact details'}</small></td>
              <td>{r.roles.length ? r.roles.map(ROLE_LABEL).join(', ') : <span class="muted">Member only</span>}</td>
              <td>{r.status ? <><Pill color={MEMBER_PILL[r.status]}>{STATUS_LABEL[r.status]}</Pill><br /><small class="muted">{r.member!.member_no}</small></> : <span class="muted">Not a member</span>}</td>
              <td>{r.kind === 'member' ? <span class="muted">No login</span> : !r.active ? <Pill color="grey">Access removed</Pill> : <>{r.roles.includes('volunteer') && !r.inducted ? <Pill color="mustard">In induction</Pill> : <span>Has a login</span>}</>}</td>
              <td><a class="btn btn-sm" href={r.href}>Open</a></td>
            </tr>
          ))}
        </tbody></table></div>
        {shown.length === 0 ? <p class="muted">Nobody matches.</p> : null}
      </section>
      {manage(c) ? (
        <AddForm title="Add someone" id="add">
          <p class="small muted">Gives them a portal login. If they're already a member (same email), the two are linked. To add a member who doesn't need a login, use <a href="/committee/members#add">Members › Add a member</a>.</p>
          <form method="post" action="/committee/volunteers" class="stack">
            <input type="hidden" name="back" value="/committee/people" />
            <div class="grid3">
              <label class="field">Name<input name="name" required autocorrect="off" {...noFill} /></label>
              <label class="field">Email<input type="email" name="email" required autocorrect="off" autocapitalize="none" {...noFill} /></label>
              <label class="field">Phone<input name="phone" inputmode="tel" {...noFill} /></label>
            </div>
            <RoleTicks c={c} />
            <label class="check"><input type="checkbox" name="skip_induction" value="1" />Already an experienced volunteer: skip induction and sign them off for solo shifts</label>
            <label class="check"><input type="checkbox" name="welcome" value="1" checked />Send a welcome email with a sign-in link</label>
            <div><button class="btn btn-primary">Add</button></div>
          </form>
        </AddForm>
      ) : null}
    </CommitteeShell>
  ));
});

// ---------- One person ----------
people.get('/:id{[0-9]+}', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const tz = s.gallery.timezone;
  const id = Number(c.req.param('id'));
  const p = await db.prepare('SELECT id, name, email, phone, roles, active, inducted, emergency_contact, last_seen_at, created_at, email_prefs, pin_hash IS NOT NULL AS has_pin FROM people WHERE id = ?').bind(id).first<any>();
  if (!p) return c.notFound();
  const row = (await everyone(c)).find((r) => r.kind === 'person' && r.id === id)!;
  const roles: string[] = row.roles;
  const done = new Set(((await db.prepare('SELECT step FROM induction_steps WHERE person_id = ?').bind(id).all<{ step: string }>()).results ?? []).map((x) => x.step));
  const yearAgo = addDays(today(tz), -365);
  const work = await db.prepare(`SELECT COUNT(*) AS shifts, ROUND(SUM((julianday(COALESCE(ended_at, started_at)) - julianday(started_at)) * 24), 1) AS hours, MAX(date) AS last FROM shift_logs WHERE person_id = ? AND date >= ? AND COALESCE(end_kind, '') != 'cancelled'`).bind(id, yearAgo).first<{ shifts: number; hours: number | null; last: string | null }>();
  const wwcc = await db.prepare('SELECT check_number, verified_on, reverify_by FROM wwcc WHERE person_id = ?').bind(id).first<any>();
  const isArtist = roles.includes('artist');
  const art = isArtist ? await db.prepare(`SELECT SUM(status = 'in_gallery') AS showing, SUM(status IN ('reserved', 'sold')) AS sold, SUM(status = 'returning') AS collecting FROM items WHERE artist_id = ?`).bind(id).first<any>() : null;
  const owed = isArtist ? (await db.prepare(`SELECT SUM(ROUND(l.price_cents * l.qty * (100 - COALESCE(i.commission_pct, 0)) / 100.0)) AS owed FROM sale_lines l JOIN sales s ON s.id = l.sale_id JOIN items i ON i.id = l.item_id
      WHERE s.status = 'ok' AND i.artist_id = ? AND NOT EXISTS (SELECT 1 FROM payouts p, json_each(p.sale_line_ids) j WHERE j.value = l.id)`).bind(id).first<{ owed: number | null }>())?.owed ?? 0 : 0;
  const ed = manage(c);
  const back = `/committee/people/${id}`;
  const areas = areasFor(permissionsOf(rowToPerson({ ...p, tips_hidden: '[]' }), s));
  return render(c, p.name, (
    <CommitteeShell active="People" tab="Everyone">
      <a class="btn-link" href="/committee/people">‹ Everyone</a>
      <div class="row" style="justify-content:space-between">
        <h1>{p.name}</h1>
        <div class="row">{p.active ? null : <Pill color="grey">Access removed</Pill>}{roles.map((r) => <Pill color="cream">{ROLE_LABEL(r)}</Pill>)}</div>
      </div>
      <Flash msg={msg(c)} />
      <div class="cols">
        <section class="box">
          <h2>Details</h2>
          <form method="post" action={`/committee/people/${id}/details`} class="stack">
            <fieldset disabled={!ed} style="border:0;padding:0;margin:0" class="stack">
              <label class="field">Name<input name="name" value={p.name} required {...noFill} /></label>
              <div class="grid2">
                <label class="field">Email<input type="email" name="email" value={p.email ?? ''} required {...noFill} /></label>
                <label class="field">Phone<input name="phone" value={p.phone ?? ''} inputmode="tel" {...noFill} /></label>
              </div>
              <label class="field">Emergency contact<input name="emergency_contact" value={p.emergency_contact ?? ''} {...noFill} /></label>
              {ed ? <div><button class="btn">Save details</button></div> : null}
            </fieldset>
          </form>
        </section>

        <section class="box">
          <h2>Membership</h2>
          {row.member ? (
            <>
              <div class="row"><Pill color={MEMBER_PILL[row.status!]}>{STATUS_LABEL[row.status!]}</Pill><span class="muted">{row.member.member_no}</span></div>
              <p>{row.member.honorary ? 'Honorary Life Member.' : row.member.paid_until ? <>Paid until <b>{prettyDate(row.member.paid_until, true)}</b>.</> : 'Not paid yet.'}</p>
              <div><a class="btn btn-sm" href={`/committee/members/${row.member.id}`}>Open membership</a></div>
            </>
          ) : (
            <>
              <p>Not a member yet.</p>
              {ed ? (
                <form method="post" action="/committee/members" class="stack">
                  <input type="hidden" name="name" value={p.name} /><input type="hidden" name="email" value={p.email ?? ''} /><input type="hidden" name="phone" value={p.phone ?? ''} />
                  <label class="field">Type<select name="type">{s.membership.types.map((t) => <option value={t.id}>{t.name}, {money(t.fee_cents)} a year</option>)}</select></label>
                  <label class="check"><input type="checkbox" name="existing" value="1" />Already a member (approved before the portal)</label>
                  <div><button class="btn btn-sm">Add to the members list</button></div>
                </form>
              ) : null}
            </>
          )}
        </section>
      </div>

      <div class="cols">
        <section class="box">
          <h2>Portal access</h2>
          <dl class="facts">
            <dt>Status</dt><dd>{p.active ? 'Can sign in' : 'Access removed'}</dd>
            <dt>Last seen</dt><dd>{p.last_seen_at ? prettyStamp(p.last_seen_at, tz) : 'Never signed in'}</dd>
            <dt>Tablet PIN</dt><dd>{p.has_pin ? 'Set' : 'Not set yet. They choose one on the tablet after picking their name.'}</dd>
            <dt>Emails turned off</dt><dd>{(() => { const pr = parsePrefs(p.email_prefs); const off = OPTIONAL_EMAILS.filter((o) => pr[o.key] === false).map((o) => o.label); return off.length ? off.join(', ') : 'None'; })()}</dd>
          </dl>
          {ed && p.email && areas.some((a) => a !== 'artist') ? (
            <details class="card">
              <summary><b>Change which emails they get</b></summary>
              <form method="post" action={`/committee/people/${id}/emails`} class="stack" style="margin-top:12px">
                <EmailPrefsFields prefs={parsePrefs(p.email_prefs)} areas={areas} />
                <div><button class="btn btn-sm">Save email settings</button></div>
              </form>
            </details>
          ) : null}
          {ed ? (
            <details class="card">
              <summary><b>Change roles, PIN or access</b></summary>
              <div class="stack" style="margin-top:12px">
                <form method="post" action={`/committee/volunteers/${id}/roles`} class="stack">
                  <RoleTicks c={c} checked={roles} />
                  <div><button class="btn btn-sm">Save roles</button></div>
                </form>
                {p.has_pin ? (
                  <form method="post" action={`/committee/volunteers/${id}/pin/clear`} class="row" style="align-items:center">
                    <span class="muted">Forgotten their tablet PIN?</span>
                    <button class="btn btn-sm btn-danger" data-confirm={`Clear ${p.name}'s tablet PIN?`} data-confirm-text="They choose a new one next time they pick their name on the tablet." data-confirm-yes="Yes, clear it">Clear PIN</button>
                  </form>
                ) : null}
                <div class="row">
                  {p.active && p.email ? <form method="post" action={`/committee/volunteers/${id}/link`}><button class="btn btn-sm" data-confirm={`Email ${p.name} a sign-in link?`} data-confirm-text={p.email ?? ''} data-confirm-yes="Yes, send it">Email a sign-in link</button></form> : null}
                  {p.active ? <form method="post" action={`/committee/volunteers/${id}/remove`}><button class="btn btn-sm btn-danger" data-confirm={`Remove ${p.name}'s access?`} data-confirm-text={'They are signed out everywhere and their regular shifts stop. You can restore access later.'} data-confirm-yes="Yes, remove access">Remove access</button></form>
                    : <form method="post" action={`/committee/volunteers/${id}/restore`}><button class="btn btn-sm">Restore access</button></form>}
                </div>
              </div>
            </details>
          ) : null}
        </section>

        {roles.includes('volunteer') ? (
          <section class="box">
            <h2>Volunteering</h2>
            {p.inducted ? <p><Pill color="olive">Signed off for solo shifts</Pill></p> : (
              <>
                <p><Pill color="mustard">Still in induction</Pill></p>
                <ul class="small" style="margin:0;padding-left:20px">
                  {s.induction.steps.map((st) => <li>{done.has(st.id) ? '✓ ' : ''}{st.title}{done.has(st.id) ? '' : <span class="muted"> (not done)</span>}</li>)}
                </ul>
                {can(c, 'committee.edit') || can(c, 'roster.manage') ? (
                  <form method="post" action={`/committee/volunteers/${id}/signoff`}><input type="hidden" name="back" value={back} /><button class="btn btn-sm btn-olive" data-confirm={`Sign off ${p.name} for solo shifts?`} data-confirm-text={'Any induction steps not done are skipped, and they can be in the gallery alone.'} data-confirm-yes="Yes, sign off">Sign off for solo shifts</button></form>
                ) : null}
                <p class="small muted">Signing off skips any steps not done. Use it for experienced volunteers.</p>
              </>
            )}
            <dl class="facts">
              <dt>Last 12 months</dt><dd>{work?.shifts ?? 0} shifts, {work?.hours ?? 0} hours</dd>
              <dt>Last shift</dt><dd>{work?.last ? prettyDate(work.last, true) : 'None yet'}</dd>
              <dt>WWCC</dt><dd>{wwcc?.check_number ? `${wwcc.check_number}${wwcc.reverify_by ? `, re-verify by ${prettyDate(wwcc.reverify_by)}` : ''}` : 'Not recorded'}{can(c, 'registers') ? <> · <a href="/committee/registers">Registers</a></> : null}</dd>
            </dl>
          </section>
        ) : null}
      </div>

      {isArtist ? (
        <section class="box">
          <h2>Artist</h2>
          <dl class="facts">
            <dt>In the gallery</dt><dd>{pieces(art?.showing)}</dd>
            <dt>Sold</dt><dd>{pieces(art?.sold)}</dd>
            <dt>Waiting to collect</dt><dd>{pieces(art?.collecting)}</dd>
            {can(c, 'money.view') ? <><dt>Owed to them</dt><dd>{money(owed)}</dd></> : null}
          </dl>
          <div class="row"><a class="btn btn-sm" href={`/committee/stock?status=all&artist=${id}`}>Their stock</a>{can(c, 'money.view') && owed ? <a class="btn btn-sm" href="/committee/money">Pay them</a> : null}</div>
        </section>
      ) : null}
    </CommitteeShell>
  ));
});

people.post('/:id{[0-9]+}/details', requirePerm('people.manage'), async (c) => {
  const f = await form(c);
  const id = Number(c.req.param('id'));
  const email = (f.email ?? '').toLowerCase();
  if (!f.name || !email) return c.redirect(withMsg(`/committee/people/${id}`, 'Not saved: a name and email are needed.'));
  const clash = await c.env.DB.prepare('SELECT id FROM people WHERE email = ? AND id != ?').bind(email, id).first();
  if (clash) return c.redirect(withMsg(`/committee/people/${id}`, 'Not saved: someone else already uses that email.'));
  const before = await c.env.DB.prepare('SELECT name, email, phone, emergency_contact FROM people WHERE id = ?').bind(id).first<{ email: string | null }>();
  // A new email address means whoever reads that inbox can sign in as this person.
  if (before && (before.email ?? '').toLowerCase() !== email && id !== me(c).id && !(await canManagePerson(c, id))) {
    return c.redirect(withMsg(`/committee/people/${id}`, 'Not saved: only the chair, treasurer or secretary can change the email of someone with a committee or office-bearer role.'));
  }
  await c.env.DB.prepare('UPDATE people SET name = ?, email = ?, phone = ?, emergency_contact = ? WHERE id = ?').bind(f.name, email, f.phone || null, f.emergency_contact || null, id).run();
  await audit(c.env.DB, { personId: me(c).id, action: 'person.update', entity: 'person', entityId: id, before, after: { name: f.name, email, phone: f.phone, emergency_contact: f.emergency_contact } });
  return c.redirect(withMsg(`/committee/people/${id}`, 'Details saved.'));
});

// ---------- Friends of the Rain Moth (newsletter list) ----------
const SOURCE: Record<string, string> = { tablet: 'Gallery tablet', committee: 'Entered by committee' };

people.post('/:id{[0-9]+}/emails', requirePerm('people.manage'), async (c) => {
  const id = Number(c.req.param('id'));
  const p = await c.env.DB.prepare('SELECT id, name, email, phone, roles, active, inducted, tips_hidden, email_prefs FROM people WHERE id = ?').bind(id).first<any>();
  if (!p) return c.notFound();
  const areas = areasFor(permissionsOf(rowToPerson(p), c.get('settings')));
  const before = parsePrefs(p.email_prefs);
  const after = prefsFromForm(await form(c), before, areas);
  await c.env.DB.prepare('UPDATE people SET email_prefs = ? WHERE id = ?').bind(JSON.stringify(after), id).run();
  await audit(c.env.DB, { personId: c.get('person')!.id, action: 'email_prefs.update', entity: 'person', entityId: id, before, after });
  return c.redirect(withMsg(`/committee/people/${id}`, 'Email settings saved.'));
});

people.get('/friends', async (c) => {
  const s = c.get('settings');
  const tz = s.gallery.timezone;
  const show = c.req.query('show') === 'unsubscribed' ? 'unsubscribed' : 'subscribed';
  const q = (c.req.query('q') ?? '').trim().toLowerCase();
  const all = (await c.env.DB.prepare('SELECT * FROM mailing_list ORDER BY created_at DESC').all<any>()).results ?? [];
  const subscribed = all.filter((x: any) => !x.unsubscribed_at);
  const shown = (show === 'subscribed' ? subscribed : all.filter((x: any) => x.unsubscribed_at))
    .filter((x: any) => !q || `${x.first_name ?? ''} ${x.email} ${x.postcode ?? ''}`.toLowerCase().includes(q));
  return render(c, 'Friends of the Rain Moth', (
    <CommitteeShell active="People" tab="Friends of the Rain Moth">
      <div class="row" style="justify-content:space-between"><h1>Friends of the Rain Moth</h1><a class="btn btn-sm" href="/committee/people/friends.csv">Download the list (CSV)</a></div>
      <p class="muted">The newsletter list. Anyone can join, member or not. Visitors sign up on the gallery tablet (Friends of the Rain Moth button on the desk home).</p>
      <Flash msg={msg(c)} />
      <div class="cards">
        <div class="stat"><small>On the list</small><div class="big-number">{subscribed.length}</div></div>
        <div class="stat"><small>Joined in the last 30 days</small><div class="big-number">{subscribed.filter((x: any) => x.created_at >= addDays(today(tz), -30)).length}</div></div>
        <div class="stat"><small>Unsubscribed</small><div class="big-number">{all.length - subscribed.length}</div></div>
      </div>
      <nav class="filters" aria-label="Show"><a href="/committee/people/friends" aria-current={show === 'subscribed' ? 'page' : undefined}>On the list</a><a href="/committee/people/friends?show=unsubscribed" aria-current={show === 'unsubscribed' ? 'page' : undefined}>Unsubscribed</a></nav>
      <form method="get" class="row" style="align-items:end">
        <input type="hidden" name="show" value={show} />
        <label class="field grow">Search<input name="q" value={c.req.query('q') ?? ''} placeholder="Name, email or postcode" {...noFill} /></label>
        <button class="btn">Find</button>
      </form>
      <section class="box">
        <div class="scroll-x"><table class="data"><thead><tr><th>Name</th><th>Email</th><th>Postcode</th><th>Joined</th><th>How</th><th></th></tr></thead><tbody>
          {shown.map((x: any) => (
            <tr>
              <td>{x.first_name ?? ''}</td><td style="overflow-wrap:anywhere">{x.email}</td><td>{x.postcode ?? ''}</td>
              <td>{prettyStamp(x.created_at, tz)}{x.unsubscribed_at ? <><br /><small class="muted">Unsubscribed {prettyStamp(x.unsubscribed_at, tz)}</small></> : null}</td>
              <td><span title={`Agreed to: ${x.consent_text}`}>{SOURCE[x.source] ?? x.source ?? 'Gallery tablet'}</span></td>
              <td>{manage(c) && !x.unsubscribed_at ? <form method="post" action={`/committee/people/friends/${x.id}/unsubscribe`}><button class="btn btn-sm btn-danger" data-confirm={`Unsubscribe ${x.email}?`} data-confirm-text="They stop getting Friends of the Rain Moth emails." data-confirm-yes="Yes, unsubscribe">Unsubscribe</button></form> : null}</td>
            </tr>
          ))}
        </tbody></table></div>
        {shown.length === 0 ? <p class="muted">{q ? 'Nobody matches.' : show === 'subscribed' ? 'Nobody on the list yet.' : 'Nobody has unsubscribed.'}</p> : null}
      </section>
      {manage(c) ? (
        <section class="box">
          <h2>Add someone (paper sign-up sheet)</h2>
          <form method="post" action="/committee/people/friends" class="stack">
            <div class="grid3">
              <label class="field">First name<input name="first_name" {...noFill} /></label>
              <label class="field">Email<input type="email" name="email" required autocapitalize="none" {...noFill} /></label>
              <label class="field">Postcode (optional)<input name="postcode" inputmode="numeric" {...noFill} /></label>
            </div>
            <label class="check"><input type="checkbox" name="consent" value="1" required />They agreed to: “{s.privacy.mailing_list_note}”</label>
            <div><button class="btn btn-primary">Add to the list</button></div>
          </form>
          <p class="small muted">Only add people who signed up themselves. The wording is in Settings › Privacy.</p>
        </section>
      ) : null}
    </CommitteeShell>
  ));
});

people.post('/friends', requirePerm('people.manage'), async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const email = (f.email ?? '').toLowerCase();
  if (!email || !f.consent) return c.redirect(withMsg('/committee/people/friends', 'Not added: an email and their agreement are needed.'));
  await c.env.DB.prepare(`INSERT INTO mailing_list (first_name, email, postcode, consent_text, source) VALUES (?, ?, ?, ?, 'committee')
    ON CONFLICT(email) DO UPDATE SET unsubscribed_at = NULL, consent_text = excluded.consent_text, first_name = COALESCE(excluded.first_name, first_name)`)
    .bind(f.first_name || null, email, f.postcode || null, s.privacy.mailing_list_note).run();
  await audit(c.env.DB, { personId: me(c).id, action: 'friends.add', entity: 'mailing_list', after: { email } });
  return c.redirect(withMsg('/committee/people/friends', `${email} added.`));
});

people.post('/friends/:id/unsubscribe', requirePerm('people.manage'), async (c) => {
  const id = Number(c.req.param('id'));
  await c.env.DB.prepare(`UPDATE mailing_list SET unsubscribed_at = datetime('now') WHERE id = ? AND unsubscribed_at IS NULL`).bind(id).run();
  await audit(c.env.DB, { personId: me(c).id, action: 'friends.unsubscribe', entity: 'mailing_list', entityId: id });
  return c.redirect(withMsg('/committee/people/friends', 'Unsubscribed.'));
});

people.get('/friends.csv', async (c) => {
  const rows = (await c.env.DB.prepare(`SELECT first_name, email, postcode, created_at AS joined FROM mailing_list WHERE unsubscribed_at IS NULL ORDER BY created_at`).all<any>()).results ?? [];
  await audit(c.env.DB, { personId: me(c).id, action: 'friends.export', entity: 'mailing_list', after: { rows: rows.length } });
  return c.body(toCsv(rows) || 'first_name,email,postcode,joined', 200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="friends-of-the-rain-moth.csv"' });
});

// ---------- Phone list ----------
people.get('/phone-list', async (c) => render(c, 'Phone list', (
  <CommitteeShell active="People" tab="Phone list">
    <div class="stack" style="max-width:900px">
      <h1>Phone list</h1>
      <ContactsList c={c} base="/committee/people/phone-list" full />
    </div>
  </CommitteeShell>
)));

// ---------- Gallery tablets ----------
people.get('/tablets', async (c) => {
  const s = c.get('settings');
  const tz = s.gallery.timezone;
  const devices = (await c.env.DB.prepare(`SELECT d.*, (SELECT GROUP_CONCAT(p.name, ', ') FROM shift_logs l JOIN people p ON p.id = l.person_id WHERE l.device_id = d.id AND l.ended_at IS NULL) AS person FROM devices d WHERE d.revoked_at IS NULL ORDER BY d.registered_at`).all<any>()).results ?? [];
  const code = c.req.query('code');
  return render(c, 'Gallery tablets', (
    <CommitteeShell active="People" tab="Tablets">
      <h1>Gallery tablets</h1>
      <Flash msg={msg(c)} />
      <p class="muted">Only registered tablets can open the front desk screens.</p>
      <section class="box">
        {devices.length === 0 ? <p class="muted">No tablet registered yet.</p> : devices.map((d: any) => (
          <div class="row card"><span class="grow"><b>{d.name}</b><br /><small>Registered {prettyStamp(d.registered_at, tz)} · last used {d.last_used_at ? prettyStamp(d.last_used_at, tz) : 'never'}{d.person ? ` · ${d.person} on shift` : ''}</small></span>
            {manage(c) ? <form method="post" action={`/committee/devices/${d.id}/revoke`}><button class="btn btn-sm btn-danger" data-confirm={`Stop ${d.name} working?`} data-confirm-text={'It will need a new setup code before it can be used at the desk again.'} data-confirm-yes="Yes, stop it">Revoke (lost or replaced)</button></form> : null}</div>
        ))}
        {code ? <div class="notice notice-ok">Setup code: <b style="font-size:1.75rem;letter-spacing:.2em">{code}</b><br /><small>On the tablet, open {c.env.BASE_URL}/desk/setup and enter this code. It works once, for 30 minutes.</small></div> : null}
        {manage(c) ? <form method="post" action="/committee/devices/code"><button class="btn">Set up a new tablet</button></form> : null}
      </section>
    </CommitteeShell>
  ));
});

// ---------- Search (header box) ----------
committeeSearch.get('/', async (c) => {
  const q = (c.req.query('q') ?? '').trim();
  if (!q) return c.redirect('/committee');
  const like = `%${q}%`;
  const db = c.env.DB;
  const rows = (await everyone(c)).filter((r) => `${r.name} ${r.email ?? ''} ${r.phone ?? ''} ${r.member?.member_no ?? ''}`.toLowerCase().includes(q.toLowerCase()));
  const items = (await db.prepare(`SELECT i.id, i.code, i.title, i.status, p.name AS artist FROM items i LEFT JOIN people p ON p.id = i.artist_id WHERE i.code LIKE ? OR i.title LIKE ? ORDER BY i.created_at DESC LIMIT 20`).bind(like, like).all<any>()).results ?? [];
  const friends = (await db.prepare(`SELECT id, first_name, email FROM mailing_list WHERE unsubscribed_at IS NULL AND (email LIKE ? OR first_name LIKE ?) LIMIT 10`).bind(like, like).all<any>()).results ?? [];
  const total = rows.length + items.length + friends.length;
  if (rows.length === 1 && total === 1) return c.redirect(rows[0].href);
  if (items.length === 1 && total === 1) return c.redirect(`/committee/stock?status=all&q=${encodeURIComponent(items[0].code ?? items[0].title)}`);
  return render(c, 'Find', (
    <CommitteeShell active="To do">
      <h1>Results for “{q}”</h1>
      {total === 0 ? <p class="muted">Nothing found. Try part of a name, an email, a member number or an item number.</p> : null}
      {rows.length ? (
        <section class="box"><h2>People</h2>
          {rows.map((r) => <a class="shift" href={r.href}><span><b>{r.name}</b><small>{[r.roles.map(ROLE_LABEL).join(', '), r.member ? `${r.member.member_no} · ${STATUS_LABEL[r.status!]}` : '', r.email].filter(Boolean).join(' · ')}</small></span><span>›</span></a>)}
        </section>
      ) : null}
      {items.length ? (
        <section class="box"><h2>Stock</h2>
          {items.map((i: any) => <a class="shift" href={`/committee/stock?status=all&q=${encodeURIComponent(i.code ?? i.title)}`}><span><b>{i.code ?? 'No number yet'} {i.title}</b><small>{i.artist ?? 'Shop item'} · {i.status.replace(/_/g, ' ')}</small></span><span>›</span></a>)}
        </section>
      ) : null}
      {friends.length ? (
        <section class="box"><h2>Friends of the Rain Moth</h2>
          {friends.map((x: any) => <a class="shift" href={`/committee/people/friends?q=${encodeURIComponent(x.email)}`}><span><b>{x.first_name ?? x.email}</b><small>{x.email}</small></span><span>›</span></a>)}
        </section>
      ) : null}
    </CommitteeShell>
  ));
});
