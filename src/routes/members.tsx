/** @jsxImportSource hono/jsx */
// Committee › Members — the register of members (constitution rules 6–10).
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../env';
import { render, form, msg, withMsg } from '../lib/page';
import { CommitteeShell, AddForm, Flash, Pill, MoneyInput } from '../views/ui';
import { requireSignIn, requirePerm, can } from '../lib/auth';
import { money, toCents } from '../lib/money';
import { today, prettyDate, prettyStamp } from '../lib/time';
import { audit } from '../lib/audit';
import { sendTemplate } from '../lib/email';
import {
  type MemberRow, type MemberStatus, STATUS_LABEL, GOOD_STANDING, memberStatus, quote, lapseDate, nextMemberNo, memberEvent, getMember,
  recordPayment, reversePayment, howToPay,
} from '../lib/membership';
import { toCsv } from './committee';
import { RoleTicks } from './people';

export const members = new Hono<AppEnv>();
members.use('*', requireSignIn, requirePerm('committee.view'));

type C = Context<AppEnv>;
const me = (c: C) => c.get('person')!;
const canManage = (c: C) => can(c, 'people.manage');
const canTakeMoney = (c: C) => can(c, 'people.manage') || can(c, 'money.edit');
const PILL: Record<MemberStatus, 'olive' | 'red' | 'mustard' | 'cream' | 'grey' | 'dark'> = {
  current: 'olive', honorary: 'olive', overdue: 'mustard', lapsed: 'red', unpaid: 'mustard', applied: 'cream', applied_paid: 'cream', reinstate: 'mustard', declined: 'grey', ended: 'grey',
};

const typeName = (c: C, id: string) => c.get('settings').membership.types.find((t) => t.id === id)?.name ?? id;

// ---------- List ----------
members.get('/', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const now = today(s.gallery.timezone);
  const filter = c.req.query('show') ?? 'all';
  const q = (c.req.query('q') ?? '').trim().toLowerCase();
  const rows = (await db.prepare('SELECT * FROM members ORDER BY name').all<MemberRow>()).results ?? [];
  const withStatus = rows.map((m) => ({ m, st: memberStatus(m, now, s.membership.grace_months) }));
  const counts = withStatus.reduce((acc, x) => ((acc[x.st] = (acc[x.st] ?? 0) + 1), acc), {} as Record<string, number>);
  const waiting = withStatus.filter((x) => x.st === 'applied' || x.st === 'applied_paid' || x.st === 'reinstate');
  const shown = withStatus.filter((x) => {
    if (q && !`${x.m.name} ${x.m.member_no} ${x.m.email ?? ''} ${x.m.town ?? ''}`.toLowerCase().includes(q)) return false;
    if (filter === 'all') return x.st !== 'ended' && x.st !== 'declined';
    if (filter === 'good') return GOOD_STANDING.includes(x.st);
    return x.st === filter;
  });
  const good = withStatus.filter((x) => GOOD_STANDING.includes(x.st)).length;
  return render(c, 'Members', (
    <CommitteeShell active="People" tab="Members">
      <div class="row" style="justify-content:space-between"><h1>Members</h1>
        <div class="row"><a class="btn btn-sm" href="/committee/members/register">Register of members</a><a class="btn btn-sm" href="/committee/members/register.csv">Download register (CSV)</a></div></div>
      <Flash msg={msg(c)} />
      <div class="cards">
        <div class="stat"><small>Members in good standing</small><div class="big-number">{good}</div></div>
        <div class={`stat ${counts.overdue ? 'mustard' : ''}`}><small>Overdue (still members)</small><div class="big-number">{counts.overdue ?? 0}</div></div>
        <div class={`stat ${waiting.length ? 'mustard' : ''}`}><small>Waiting for committee</small><div class="big-number">{waiting.length}</div></div>
        <div class="stat"><small>Membership year</small><div class="big-number" style="font-size:1.375rem">From 1 {['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][s.membership.year_start_month - 1]}</div></div>
      </div>

      {waiting.length ? (
        <section class="box">
          <h2>Waiting for the committee</h2>
          <p class="small muted">Rule 6.5: each applicant is nominated, seconded and voted on at an ordinary committee meeting. Rule 9.3: a member who lapsed can be reinstated on terms the committee decides.</p>
          {waiting.map(({ m, st }) => (
            <form method="post" action={`/committee/members/${m.id}/decide`} class="card stack">
              <div class="row" style="justify-content:space-between"><span><b>{m.name}</b> <small class="muted">{m.member_no} · {typeName(c, m.type)} · {m.town ?? 'town not given'}</small></span><Pill color={PILL[st]}>{STATUS_LABEL[st]}</Pill></div>
              {canManage(c) ? <>
                <div class="grid3">
                  <label class="field">Committee meeting date<input type="date" name="meeting_date" value={now} required /></label>
                  {st === 'reinstate' ? <label class="field" style="grid-column:1 / -1">Terms (optional)<input name="note" /></label> : <>
                    <label class="field">Nominated by<input name="nominated_by" required /></label>
                    <label class="field">Seconded by<input name="seconded_by" required /></label>
                  </>}
                </div>
                <div class="row">
                  <button class="btn btn-olive btn-sm" name="decision" value="approve" data-confirm={st === 'reinstate' ? `Reinstate ${m.name}?` : `Approve ${m.name}?`} data-confirm-text={'They will be emailed.'} data-confirm-yes="Yes">{st === 'reinstate' ? 'Reinstate' : 'Approved by the committee'}</button>
                  {st !== 'reinstate' ? <button class="btn btn-danger btn-sm" name="decision" value="decline" formnovalidate data-confirm={`Not approve ${m.name}?`} data-confirm-text={'This records the committee\'s decision.'} data-confirm-yes="Yes, not approved">Not approved</button> : null}
                  <a class="btn-link" href={`/committee/members/${m.id}`}>Open</a>
                </div>
              </> : null}
            </form>
          ))}
        </section>
      ) : null}

      <section class="box">
        <form method="get" class="row" style="align-items:end">
          <label class="field">Show<select name="show">
            {[['all', 'Everyone except ended'], ['good', 'In good standing'], ['current', 'Current'], ['overdue', 'Overdue'], ['lapsed', 'Lapsed'], ['unpaid', 'Waiting for payment'], ['honorary', 'Honorary life'], ['ended', 'Ended'], ['declined', 'Not approved']].map(([v, l]) => <option value={v} selected={v === filter}>{l}</option>)}
          </select></label>
          <label class="field grow">Search<input name="q" value={c.req.query('q') ?? ''} placeholder="Name, number, email or town" /></label>
          <button class="btn">Show</button>
        </form>
        <div class="scroll-x"><table class="data"><thead><tr><th>Number</th><th>Name</th><th>Type</th><th>Paid until</th><th>Status</th><th></th></tr></thead><tbody>
          {shown.map(({ m, st }) => (
            <tr><td>{m.member_no}</td><td><b>{m.name}</b><br /><small class="muted">{m.email ?? ''}{m.person_id ? ' · portal login' : ''}</small></td><td>{typeName(c, m.type)}</td>
              <td>{m.honorary ? 'Not needed' : m.paid_until ? prettyDate(m.paid_until) : 'Not paid'}</td><td><Pill color={PILL[st]}>{STATUS_LABEL[st]}</Pill></td>
              <td><a class="btn btn-sm" href={`/committee/members/${m.id}`}>Open</a></td></tr>
          ))}
        </tbody></table></div>
        {shown.length === 0 ? <p class="muted">Nobody matches.</p> : null}
      </section>

      {canManage(c) ? (
        <AddForm title="Add a member" id="add">
          <p class="small muted">For paper forms or people joining in person. Members don't need a portal login. If their email matches a volunteer or artist, they're linked automatically.</p>
          <form method="post" action="/committee/members" class="stack">
            <div class="grid3">
              <label class="field">Name<input name="name" required autocomplete="off" data-bwignore="true" data-1p-ignore data-lpignore="true" /></label>
              <label class="field">Email<input type="email" name="email" autocomplete="off" data-bwignore="true" data-1p-ignore data-lpignore="true" /></label>
              <label class="field">Phone<input name="phone" inputmode="tel" autocomplete="off" data-bwignore="true" data-1p-ignore data-lpignore="true" /></label>
              <label class="field">Address<input name="address" autocomplete="off" data-bwignore="true" data-1p-ignore data-lpignore="true" /></label>
              <label class="field">Town<input name="town" autocomplete="off" data-bwignore="true" data-1p-ignore data-lpignore="true" /></label>
              <label class="field">Type<select name="type">{s.membership.types.map((t) => <option value={t.id}>{t.name}, {money(t.fee_cents)} a year</option>)}</select></label>
            </div>
            <label class="check"><input type="checkbox" name="existing" value="1" />Already a member (approved before the portal). Enter their details on the next page</label>
            <div><button class="btn btn-primary">Add</button></div>
          </form>
        </AddForm>
      ) : null}
    </CommitteeShell>
  ));
});

/** Create a member (used by the committee page, the desk and the website). */
export async function createMember(c: C, f: Record<string, string>, by: number | null, source: string): Promise<MemberRow> {
  const s = c.get('settings');
  const db = c.env.DB;
  const type = s.membership.types.some((t) => t.id === f.type) ? f.type : s.membership.types[0].id;
  const email = (f.email ?? '').trim().toLowerCase() || null;
  const person = email ? await db.prepare('SELECT id FROM people WHERE email = ?').bind(email).first<{ id: number }>() : null;
  const no = await nextMemberNo(db, s);
  const r = await db.prepare('INSERT INTO members (member_no, name, email, phone, address, town, type, person_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(no, f.name.trim(), email, f.phone || null, f.address || null, f.town || null, type, person?.id ?? null).run();
  const id = Number(r.meta.last_row_id);
  await memberEvent(db, id, 'applied', `Application (${source})`, by);
  await audit(db, { personId: by, action: 'member.create', entity: 'member', entityId: id, after: { name: f.name, source } });
  return (await getMember(db, id))!;
}

members.post('/', requirePerm('people.manage'), async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  if (!f.name) return c.redirect(withMsg('/committee/members', 'A name is needed.'));
  const m = await createMember(c, f, me(c).id, f.existing ? 'entered by committee, existing member' : 'entered by committee');
  if (f.existing) {
    await c.env.DB.prepare('UPDATE members SET approved_at = ?, notes = ? WHERE id = ?').bind(today(s.gallery.timezone), 'Member before the portal, approval date not recorded', m.id).run();
    await memberEvent(c.env.DB, m.id, 'approved', 'Existing member entered into the portal', me(c).id);
  }
  return c.redirect(withMsg(`/committee/members/${m.id}`, f.existing ? 'Added. Now record what they have paid up to.' : `Added as ${m.member_no}. They'll show as waiting for the committee.`));
});

// ---------- Committee decision (6.5) / reinstatement (9.3) ----------
members.post('/:id/decide', requirePerm('people.manage'), async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const f = await form(c);
  const m = await getMember(db, Number(c.req.param('id')));
  if (!m) return c.redirect('/committee/members');
  const st = memberStatus(m, today(s.gallery.timezone), s.membership.grace_months);
  if (f.decision === 'decline') {
    await db.prepare(`UPDATE members SET declined_at = datetime('now'), meeting_date = ? WHERE id = ?`).bind(f.meeting_date || null, m.id).run();
    await memberEvent(db, m.id, 'declined', `Not approved at committee meeting ${f.meeting_date || ''}`.trim(), me(c).id);
    return c.redirect(withMsg('/committee/members', `${m.name}: recorded as not approved.${m.paid_until ? ' They had paid, so please arrange a refund.' : ''}`));
  }
  if (st === 'reinstate') {
    await db.prepare('UPDATE members SET reinstate_pending = 0 WHERE id = ?').bind(m.id).run();
    await memberEvent(db, m.id, 'reinstated', `Reinstated at committee meeting ${f.meeting_date}${f.note ? `. Terms: ${f.note}` : ''}`, me(c).id);
    return c.redirect(withMsg('/committee/members', `${m.name} reinstated.`));
  }
  if (!f.nominated_by || !f.seconded_by) return c.redirect(withMsg('/committee/members', 'Please record who nominated and seconded.'));
  await db.prepare('UPDATE members SET approved_at = ?, meeting_date = ?, nominated_by = ?, seconded_by = ? WHERE id = ?').bind(f.meeting_date, f.meeting_date, f.nominated_by, f.seconded_by, m.id).run();
  await memberEvent(db, m.id, 'approved', `Approved at committee meeting ${f.meeting_date}; nominated by ${f.nominated_by}, seconded by ${f.seconded_by}`, me(c).id);
  const after = (await getMember(db, m.id))!;
  if (after.email) {
    const q = quote(s, after, today(s.gallery.timezone));
    const status = after.paid_until ? `Your membership is paid until ${prettyDate(after.paid_until, true)}.` : `Your subscription is ${money(q.amount)} (to ${prettyDate(q.to, true)}).\n\n${howToPay(s, after.member_no)}`;
    await sendTemplate(c.env, s, after.email, 'membership_approved', { name: after.name.split(' ')[0], member_no: after.member_no, status });
  }
  return c.redirect(withMsg('/committee/members', `${m.name} approved.`));
});

// ---------- One member ----------
members.get('/:id{[0-9]+}', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const m = await getMember(db, Number(c.req.param('id')));
  if (!m) return c.notFound();
  const now = today(s.gallery.timezone);
  const st = memberStatus(m, now, s.membership.grace_months);
  const q = quote(s, m, now);
  const pays = (await db.prepare('SELECT p.*, x.name AS by_name FROM membership_payments p LEFT JOIN people x ON x.id = p.recorded_by WHERE member_id = ? ORDER BY id DESC').bind(m.id).all<any>()).results ?? [];
  const events = (await db.prepare('SELECT e.*, x.name AS by_name FROM member_events e LEFT JOIN people x ON x.id = e.by_person WHERE member_id = ? ORDER BY id DESC').bind(m.id).all<any>()).results ?? [];
  const people = (await db.prepare('SELECT id, name, email FROM people WHERE active = 1 ORDER BY name').all<any>()).results ?? [];
  const tz = s.gallery.timezone;
  const manage = canManage(c);
  return render(c, m.name, (
    <CommitteeShell active="People" tab="Members">
      <a class="btn-link" href="/committee/members">‹ All members</a>
      <div class="row" style="justify-content:space-between"><h1>{m.name} <small class="muted" style="font-size:1.125rem">{m.member_no}</small></h1><Pill color={PILL[st]}>{STATUS_LABEL[st]}</Pill></div>
      <Flash msg={msg(c)} />
      <div class="cols">
        <section class="box">
          <h2>Membership</h2>
          <p>{m.honorary ? 'Honorary Life Member: no fees (rule 9.2).' : m.paid_until ? <>Paid until <b>{prettyDate(m.paid_until, true)}</b>.{st === 'overdue' ? <> Membership ends on {prettyDate(lapseDate(m.paid_until, s.membership.grace_months), true)} if unpaid (rule 9.3).</> : null}</> : 'No subscription paid yet.'}</p>
          {!m.honorary && !m.ended_at ? <p>Next subscription: <b>{money(q.amount)}</b> covering {prettyDate(q.from)} – {prettyDate(q.to)}{q.proRata ? ` (${q.months} of 12 months)` : ''}.</p> : null}
          {m.approved_at ? <p class="small muted">Approved {m.meeting_date ? `at the committee meeting on ${prettyDate(m.meeting_date, true)}` : ''}{m.nominated_by ? ` · nominated by ${m.nominated_by}, seconded by ${m.seconded_by}` : ''}.</p> : null}
          {m.ended_at ? <p class="notice notice-info">{m.end_kind === 'resigned' ? 'Resigned' : 'Membership terminated'} on {prettyDate(m.ended_at.slice(0, 10), true)}{m.end_reason ? `: ${m.end_reason}` : ''}.</p> : null}

          {canTakeMoney(c) && !m.honorary && !m.ended_at && !m.declined_at ? (
            <form method="post" action={`/committee/members/${m.id}/pay`} class="stack card">
              <h3>Record a payment</h3>
              <p class="small muted">For bank transfers (reference {m.member_no}). Desk payments by cash or card are recorded automatically from Sales.</p>
              <div class="grid3">
                <MoneyInput name="amount" label="Amount received" value={(q.amount / 100).toFixed(2)} required say="$" />
                <label class="field">How<select name="method" data-say=""><option value="bank">Bank transfer</option><option value="cash">Cash (given to treasurer)</option><option value="waived">Waived by committee</option></select></label>
                <label class="field">Date received<input type="date" name="paid_on" value={now} required /></label>
              </div>
              <div class="grid2">
                <label class="field">Bank reference (optional)<input name="reference" /></label>
                <label class="field">Covers until<input type="date" name="cover_to" value={q.to} /><span class="hint">Normally the end of the membership year.</span></label>
              </div>
              <div><button class="btn btn-primary" data-confirm={`Record this payment from ${m.name}?`} data-confirm-text="Their membership is marked as paid." data-confirm-yes="Yes, record it">Record payment</button></div>
            </form>
          ) : null}
        </section>

        <section class="box">
          <h2>Details</h2>
          <form method="post" action={`/committee/members/${m.id}/details`} class="stack">
            <fieldset disabled={!manage} style="border:0;padding:0;margin:0" class="stack">
              <label class="field">Name<input name="name" value={m.name} required /></label>
              <div class="grid2"><label class="field">Email<input type="email" name="email" value={m.email ?? ''} /></label><label class="field">Phone<input name="phone" value={m.phone ?? ''} /></label></div>
              <div class="grid2"><label class="field">Address<input name="address" value={m.address ?? ''} /></label><label class="field">Town<input name="town" value={m.town ?? ''} /></label></div>
              <div class="grid2">
                <label class="field">Type<select name="type">{s.membership.types.map((t) => <option value={t.id} selected={t.id === m.type}>{t.name}</option>)}</select></label>
                <label class="field">Portal login<select name="person_id"><option value="">None</option>{people.map((p: any) => <option value={p.id} selected={p.id === m.person_id}>{p.name}{p.email ? ` (${p.email})` : ''}</option>)}</select></label>
              </div>
              <label class="field">Notes<textarea name="notes" rows={2}>{m.notes ?? ''}</textarea></label>
              {manage ? <div><button class="btn">Save details</button></div> : null}
            </fieldset>
          </form>
        </section>
      </div>

      <section class="box" id="access">
        <h2>Portal access</h2>
        {m.person_id ? (
          <div class="row"><span class="grow">Has a portal login.</span><a class="btn btn-sm" href={`/committee/people/${m.person_id}`}>Open their page</a></div>
        ) : !manage ? <p class="muted">No portal login.</p> : !m.email ? (
          <p class="muted">No portal login. Add their email under Details first, then you can give them access here.</p>
        ) : (
          <form method="post" action="/committee/volunteers" class="stack">
            <p class="small muted">Members don't need a login. Give one to anyone who will volunteer, sit on the committee or sell work in the gallery.</p>
            <input type="hidden" name="name" value={m.name} /><input type="hidden" name="email" value={m.email} /><input type="hidden" name="phone" value={m.phone ?? ''} />
            <input type="hidden" name="member_id" value={m.id} /><input type="hidden" name="back" value={`/committee/members/${m.id}`} />
            <RoleTicks c={c} />
            <label class="check"><input type="checkbox" name="skip_induction" value="1" checked />Already an experienced volunteer: skip induction and sign them off for solo shifts</label>
            <label class="check"><input type="checkbox" name="welcome" value="1" checked />Send a welcome email with a sign-in link to {m.email}</label>
            <div><button class="btn btn-primary">Give portal access</button></div>
          </form>
        )}
      </section>

      {manage ? (
        <AddForm title="Change membership">
          <p class="muted">Honorary life membership, resignation and termination.</p>
          <div class="cols">
            {!m.honorary && !m.ended_at ? (
              <form method="post" action={`/committee/members/${m.id}/honorary`} class="card stack">
                <h3>Honorary Life Member (rule 6.4)</h3>
                <p class="small">Needs a resolution of three-quarters of the committee, for outstanding service to the arts over more than ten years.</p>
                <label class="field">Date of the resolution<input type="date" name="date" required /></label>
                <label class="check"><input type="checkbox" required />Three-quarters of the committee voted in favour</label>
                <div><button class="btn btn-sm" data-confirm={`Make ${m.name} an Honorary Life Member?`} data-confirm-text={'They will not pay fees again.'} data-confirm-yes="Yes, record it">Confer Honorary Life Membership</button></div>
              </form>
            ) : null}
            {!m.ended_at ? (
              <form method="post" action={`/committee/members/${m.id}/resign`} class="card stack">
                <h3>Resignation (rule 7)</h3>
                <p class="small">Takes effect when the written notice is received.</p>
                <label class="field">Written notice received on<input type="date" name="date" value={now} required /></label>
                <div><button class="btn btn-sm" data-confirm={`Record that ${m.name} has resigned?`} data-confirm-text={'Their membership ends on the date you entered.'} data-confirm-yes="Yes, record it">Record resignation</button></div>
              </form>
            ) : null}
            {!m.ended_at ? (
              <form method="post" action={`/committee/members/${m.id}/terminate`} class="card stack">
                <h3>Termination (rule 8)</h3>
                <label class="field">Reason<select name="reason"><option>Convicted of an indictable offence</option><option>Did not comply with the rules</option><option>Membership fees in arrears</option><option>Conduct injurious or prejudicial to the WCAC</option></select></label>
                <label class="field">Committee resolution date<input type="date" name="date" value={now} required /></label>
                <label class="check"><input type="checkbox" name="heard" value="1" required />The member was given a full and fair opportunity to present their case (8.2)</label>
                <label class="field">Details<textarea name="details" rows={2} /></label>
                <div><button class="btn btn-danger btn-sm" data-confirm={`Record that ${m.name}'s membership is terminated?`} data-confirm-text={'Only do this after the committee has voted (rule 8).'} data-confirm-yes="Yes, record it">Record termination</button></div>
                <p class="small muted">Rule 8.3: the member must be advised in writing. Send that letter yourself; this records the decision.</p>
              </form>
            ) : (
              <form method="post" action={`/committee/members/${m.id}/restore`} class="card stack">
                <h3>Undo</h3><p class="small">Recorded by mistake?</p>
                <div><button class="btn btn-sm">Restore membership record</button></div>
              </form>
            )}
          </div>
        </AddForm>
      ) : null}

      <div class="cols">
        <section class="box">
          <h2>Payments</h2>
          {pays.length === 0 ? <p class="muted">None yet.</p> : (
            <table class="data"><thead><tr><th>Received</th><th>Amount</th><th>How</th><th>Covers</th><th></th></tr></thead><tbody>
              {pays.map((p: any) => (
                <tr style={p.reversed_at ? 'opacity:.5;text-decoration:line-through' : ''}><td>{prettyDate(p.paid_on)}</td><td>{money(p.amount_cents)}</td><td>{p.method}{p.reference ? ` · ${p.reference}` : ''}{p.sale_id ? ` · sale ${p.sale_id}` : ''}</td><td>{prettyDate(p.period_from)} – {prettyDate(p.period_to)}</td>
                  <td>{canTakeMoney(c) && !p.reversed_at && !p.sale_id ? <form method="post" action={`/committee/members/${m.id}/payments/${p.id}/reverse`}><button class="btn-link" data-confirm={'Undo this payment?'} data-confirm-text={`${money(p.amount_cents)}, received ${prettyDate(p.paid_on)}`} data-confirm-yes="Yes, undo it">Entered by mistake</button></form> : null}</td></tr>
              ))}
            </tbody></table>
          )}
          <p class="small muted">A desk payment is undone with Fix a sale on the tablet.</p>
        </section>
        <section class="box">
          <h2>History</h2>
          <p class="small muted">Particulars of membership decisions (rule 10.2).</p>
          {events.map((e: any) => <div class="card"><small class="muted">{prettyStamp(e.at, tz)}{e.by_name ? ` · ${e.by_name}` : ''}</small><br /><b>{e.kind}</b>{e.note ? `: ${e.note}` : ''}</div>)}
        </section>
      </div>
    </CommitteeShell>
  ));
});

members.post('/:id/details', requirePerm('people.manage'), async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const id = Number(c.req.param('id'));
  const before = await getMember(c.env.DB, id);
  if (!before || !f.name) return c.redirect(`/committee/members/${id}`);
  const type = s.membership.types.some((t) => t.id === f.type) ? f.type : before.type;
  await c.env.DB.prepare('UPDATE members SET name = ?, email = ?, phone = ?, address = ?, town = ?, type = ?, person_id = ?, notes = ? WHERE id = ?')
    .bind(f.name, f.email.toLowerCase() || null, f.phone || null, f.address || null, f.town || null, type, f.person_id ? Number(f.person_id) : null, f.notes || null, id).run();
  if (type !== before.type) await memberEvent(c.env.DB, id, 'updated', `Type changed from ${typeName(c, before.type)} to ${typeName(c, type)}`, me(c).id);
  await audit(c.env.DB, { personId: me(c).id, action: 'member.update', entity: 'member', entityId: id, before, after: f });
  return c.redirect(withMsg(`/committee/members/${id}`, 'Saved.'));
});

members.post('/:id/pay', async (c) => {
  if (!canTakeMoney(c)) return c.redirect(withMsg(`/committee/members/${c.req.param('id')}`, 'Only the treasurer or committee can record payments.'));
  const s = c.get('settings');
  const f = await form(c);
  const id = Number(c.req.param('id'));
  const amount = f.method === 'waived' ? 0 : toCents(f.amount);
  if (amount == null || amount < 0 || !f.paid_on) return c.redirect(withMsg(`/committee/members/${id}`, 'Please check the amount and date.'));
  const method = (['bank', 'cash', 'waived'].includes(f.method) ? f.method : 'bank') as 'bank' | 'cash' | 'waived';
  const r = await recordPayment(c.env.DB, s, id, { amount, method, paidOn: f.paid_on, reference: f.reference || null, by: me(c).id, coverTo: f.cover_to || null });
  await audit(c.env.DB, { personId: me(c).id, action: 'member.payment', entity: 'member', entityId: id, after: { amount, method, ...r } });
  const m = (await getMember(c.env.DB, id))!;
  if (m.email && amount > 0) await sendTemplate(c.env, s, m.email, 'membership_paid', { name: m.name.split(' ')[0], amount: money(amount), member_no: m.member_no, until: prettyDate(r.to, true) });
  return c.redirect(withMsg(`/committee/members/${id}`, `Payment recorded. Paid until ${prettyDate(r.to, true)}.${m.reinstate_pending ? ' They had lapsed, so they are waiting for the committee to reinstate them.' : ''}`));
});

members.post('/:id/payments/:pid/reverse', async (c) => {
  if (!canTakeMoney(c)) return c.redirect(`/committee/members/${c.req.param('id')}`);
  await reversePayment(c.env.DB, Number(c.req.param('pid')), me(c).id, 'entered by mistake');
  return c.redirect(withMsg(`/committee/members/${c.req.param('id')}`, 'Payment reversed.'));
});

members.post('/:id/honorary', requirePerm('people.manage'), async (c) => {
  const f = await form(c);
  const id = Number(c.req.param('id'));
  await c.env.DB.prepare('UPDATE members SET honorary = 1, reinstate_pending = 0, approved_at = COALESCE(approved_at, ?) WHERE id = ?').bind(f.date, id).run();
  await memberEvent(c.env.DB, id, 'honorary', `Honorary Life Membership conferred by committee resolution on ${f.date} (rule 6.4)`, me(c).id);
  return c.redirect(withMsg(`/committee/members/${id}`, 'Honorary Life Membership recorded.'));
});

members.post('/:id/resign', requirePerm('people.manage'), async (c) => {
  const f = await form(c);
  const id = Number(c.req.param('id'));
  await c.env.DB.prepare(`UPDATE members SET ended_at = ?, end_kind = 'resigned', end_reason = 'Written notice received' WHERE id = ?`).bind(f.date, id).run();
  await memberEvent(c.env.DB, id, 'resigned', `Written notice of resignation received ${f.date} (rule 7)`, me(c).id);
  return c.redirect(withMsg(`/committee/members/${id}`, 'Resignation recorded.'));
});

members.post('/:id/terminate', requirePerm('people.manage'), async (c) => {
  const f = await form(c);
  const id = Number(c.req.param('id'));
  if (!f.heard) return c.redirect(withMsg(`/committee/members/${id}`, 'Rule 8.2: the member must be given the chance to present their case first.'));
  await c.env.DB.prepare(`UPDATE members SET ended_at = ?, end_kind = 'terminated', end_reason = ? WHERE id = ?`).bind(f.date, f.reason, id).run();
  await memberEvent(c.env.DB, id, 'terminated', `Committee resolution ${f.date}: ${f.reason}. Member given opportunity to present their case.${f.details ? ` ${f.details}` : ''}`, me(c).id);
  return c.redirect(withMsg(`/committee/members/${id}`, 'Termination recorded. Remember to advise the member in writing (rule 8.3).'));
});

members.post('/:id/restore', requirePerm('people.manage'), async (c) => {
  const id = Number(c.req.param('id'));
  await c.env.DB.prepare('UPDATE members SET ended_at = NULL, end_kind = NULL, end_reason = NULL, declined_at = NULL WHERE id = ?').bind(id).run();
  await memberEvent(c.env.DB, id, 'updated', 'Ended/declined status undone', me(c).id);
  return c.redirect(withMsg(`/committee/members/${id}`, 'Restored.'));
});

// ---------- Register (rule 10) ----------
async function registerRows(c: C) {
  const s = c.get('settings');
  const now = today(s.gallery.timezone);
  const rows = (await c.env.DB.prepare('SELECT * FROM members WHERE approved_at IS NOT NULL ORDER BY name').all<MemberRow>()).results ?? [];
  return rows.map((m) => ({ m, st: memberStatus(m, now, s.membership.grace_months) }));
}

members.get('/register', async (c) => {
  const rows = await registerRows(c);
  const s = c.get('settings');
  return render(c, 'Register of members', (
    <CommitteeShell active="Records" tab="Register of members">
      <div class="row no-print"><a class="btn-link" href="/committee/members">‹ Members</a><button class="btn btn-sm" onclick="window.print()">Print</button></div>
      <h1>Register of members: {s.gallery.organisation}</h1>
      <p class="small muted">Rule 10: kept by the committee and available for inspection by any member. As at {prettyDate(today(s.gallery.timezone), true)}.</p>
      <table class="data"><thead><tr><th>No.</th><th>Name</th><th>Address</th><th>Type</th><th>Approved</th><th>Paid until</th><th>Status</th></tr></thead><tbody>
        {rows.map(({ m, st }) => <tr><td>{m.member_no}</td><td>{m.name}</td><td>{[m.address, m.town].filter(Boolean).join(', ')}</td><td>{m.honorary ? 'Honorary Life' : typeName(c, m.type)}</td><td>{m.meeting_date ? prettyDate(m.meeting_date) : m.approved_at ? prettyDate(m.approved_at.slice(0, 10)) : ''}</td><td>{m.honorary ? 'Not needed' : m.paid_until ? prettyDate(m.paid_until) : ''}</td><td>{STATUS_LABEL[st]}{m.ended_at ? ` (${prettyDate(m.ended_at.slice(0, 10))})` : ''}</td></tr>)}
      </tbody></table>
    </CommitteeShell>
  ));
});

members.get('/register.csv', async (c) => {
  const rows = await registerRows(c);
  const csv = toCsv(rows.map(({ m, st }) => ({
    member_no: m.member_no, name: m.name, email: m.email, phone: m.phone, address: m.address, town: m.town, type: m.honorary ? 'Honorary Life' : typeName(c, m.type),
    applied: m.applied_at.slice(0, 10), approved_meeting: m.meeting_date ?? m.approved_at?.slice(0, 10), nominated_by: m.nominated_by, seconded_by: m.seconded_by,
    paid_until: m.paid_until, status: STATUS_LABEL[st], ended: m.ended_at?.slice(0, 10), end_kind: m.end_kind, end_reason: m.end_reason,
  })));
  return c.body(csv, 200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="wcac-register-of-members.csv"' });
});
