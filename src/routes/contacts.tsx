/** @jsxImportSource hono/jsx */
// Contacts: the committee and the members list. Shown on the phone, the front desk tablet and the committee pages.
// Committee phone/email and members' phone/email are each controlled in Settings › Privacy.
import type { Context } from 'hono';
import type { AppEnv } from '../env';
import { can } from '../lib/auth';
import { today } from '../lib/time';
import { memberStatus, STATUS_LABEL, GOOD_STANDING, type MemberRow } from '../lib/membership';
import { Pill } from '../views/ui';
import { withQuery } from './shared';

type C = Context<AppEnv>;

/** Position names shown next to committee members, from their roles. Unknown roles are tidied up automatically. */
const POSITION: Record<string, string> = { president: 'President', secretary: 'Secretary', treasurer: 'Treasurer', roster_coordinator: 'Roster coordinator', child_safe_officer: 'Child Safe Officer' };
const nice = (r: string) => POSITION[r] ?? r.replace(/_/g, ' ').replace(/^./, (x) => x.toUpperCase());

export function contactPrivacy(c: C) {
  const p = c.get('settings').privacy as Record<string, unknown>;
  return {
    committeeDetails: p.contacts_committee_details !== false, // default on
    memberDetails: p.contacts_member_details === true, // default off
  };
}

const Tel = ({ v }: { v: string | null }) => (v ? <a href={`tel:${v.replace(/[^\d+]/g, '')}`}>{v}</a> : null);
const Mail = ({ v }: { v: string | null }) => (v ? <a href={`mailto:${v}`} style="overflow-wrap:anywhere">{v}</a> : null);

/**
 * The contacts list. `full` = always show phone and email (committee pages).
 * Volunteers and the tablet see what Settings › Privacy allows.
 */
export async function ContactsList({ c, base, full = false, tablet = false }: { c: C; base: string; full?: boolean; tablet?: boolean }) {
  const db = c.env.DB;
  const s = c.get('settings');
  const tab = c.req.query('tab') === 'members' ? 'members' : 'committee';
  const q = (c.req.query('q') ?? '').trim().toLowerCase();
  const priv = contactPrivacy(c);
  const showCommittee = full || priv.committeeDetails;
  // The front desk tablet is shared, so it never shows more than Settings › Privacy allows, whoever is signed in elsewhere.
  const showMembers = full || priv.memberDetails || (!tablet && can(c, 'committee.view'));

  const people = ((await db.prepare(`SELECT id, name, email, phone, roles FROM people WHERE active = 1 ORDER BY name`).all<{ id: number; name: string; email: string | null; phone: string | null; roles: string }>()).results ?? [])
    .map((p) => ({ ...p, roles: JSON.parse(p.roles || '[]') as string[] }))
    .filter((p) => p.roles.includes('committee') || p.roles.some((r) => r in POSITION));
  // Office bearers first, in a fixed order, then everyone else on the committee
  const order = Object.keys(POSITION);
  const rank = (r: string[]) => Math.min(...r.map((x) => (order.includes(x) ? order.indexOf(x) : 99)), 99);
  people.sort((a, b) => rank(a.roles) - rank(b.roles) || a.name.localeCompare(b.name));

  const now = today(s.gallery.timezone);
  const members = ((await db.prepare(`SELECT * FROM members WHERE approved_at IS NOT NULL AND ended_at IS NULL AND declined_at IS NULL ORDER BY name`).all<MemberRow>()).results ?? [])
    .map((m) => ({ m, st: memberStatus(m, now, s.membership.grace_months) }))
    .filter((x) => GOOD_STANDING.includes(x.st));
  const match = (...v: (string | null | undefined)[]) => !q || v.some((x) => (x ?? '').toLowerCase().includes(q));

  const committee = people.filter((p) => match(p.name, p.roles.join(' ')));
  const mem = members.filter((x) => match(x.m.name, x.m.member_no, x.m.town));

  return (
    <div class="stack">
      <div class="grid2" role="tablist" aria-label="Contacts">
        <a class={`btn ${tab === 'committee' ? 'btn-dark' : ''}`} role="tab" aria-selected={tab === 'committee' ? 'true' : 'false'} href={withQuery(base, 'tab=committee')}>Committee ({people.length})</a>
        <a class={`btn ${tab === 'members' ? 'btn-dark' : ''}`} role="tab" aria-selected={tab === 'members' ? 'true' : 'false'} href={withQuery(base, 'tab=members')}>Members ({members.length})</a>
      </div>
      <form method="get" action={base.split('?')[0]} class="row">
        {base.includes('?') ? base.split('?')[1].split('&').map((kv) => <input type="hidden" name={kv.split('=')[0]} value={decodeURIComponent(kv.split('=')[1] ?? '')} />) : null}
        <input type="hidden" name="tab" value={tab} />
        <label class="field grow">Search<input name="q" value={c.req.query('q') ?? ''} autocomplete="off" data-bwignore="true" data-1p-ignore data-lpignore="true" /></label>
        <button class="btn btn-primary" style="align-self:end">Find</button>
        {q ? <a class="btn" style="align-self:end" href={withQuery(base, `tab=${tab}`)}>Clear</a> : null}
      </form>

      {tab === 'committee' ? (
        committee.length ? (
          <ul class="contact-list">
            {committee.map((p) => {
              const pos = p.roles.filter((r) => r in POSITION).map(nice);
              return (
                <li class="contact">
                  <div><b>{p.name}</b><span class="muted">{pos.length ? pos.join(' · ') : 'Committee member'}</span></div>
                  {showCommittee ? <div class="contact-ways"><Tel v={p.phone} /><Mail v={p.email} /></div> : null}
                </li>
              );
            })}
          </ul>
        ) : <p class="muted">{q ? 'Nobody matches that search.' : 'No committee members are set up yet.'}</p>
      ) : (
        <>
          {!showMembers ? <p class="small muted">Members' phone numbers and emails are only shown to the committee.</p> : null}
          {mem.length ? (
            <ul class="contact-list">
              {mem.map(({ m, st }) => (
                <li class="contact">
                  <div><b>{m.name}</b><span class="muted">{m.member_no}{m.town ? ` · ${m.town}` : ''}</span></div>
                  <div class="contact-ways">
                    {st !== 'current' ? <Pill color={st === 'honorary' ? 'olive' : 'mustard'}>{STATUS_LABEL[st]}</Pill> : null}
                    {showMembers ? <><Tel v={m.phone} /><Mail v={m.email} /></> : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : <p class="muted">{q ? 'Nobody matches that search.' : 'No members yet.'}</p>}
        </>
      )}
    </div>
  );
}
