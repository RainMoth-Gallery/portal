// Membership rules (WCAC constitution, rules 6–10). The amounts, year start, grace period and
// pro rata rule are committee settings; this file only does the arithmetic and record keeping.
import type { Settings } from './defaults';
import type { Person } from '../env';
import { addDays, today } from './time';
import { formatCode } from './numbers';

export type MemberRow = {
  id: number;
  member_no: string;
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  town: string | null;
  type: string;
  person_id: number | null;
  applied_at: string;
  approved_at: string | null;
  meeting_date: string | null;
  nominated_by: string | null;
  seconded_by: string | null;
  declined_at: string | null;
  paid_until: string | null;
  honorary: number;
  reinstate_pending: number;
  ended_at: string | null;
  end_kind: string | null;
  end_reason: string | null;
  notes: string | null;
};

export type MemberStatus = 'current' | 'overdue' | 'lapsed' | 'honorary' | 'unpaid' | 'applied' | 'applied_paid' | 'reinstate' | 'declined' | 'ended';

export const STATUS_LABEL: Record<MemberStatus, string> = {
  current: 'Current',
  overdue: 'Overdue (still a member)',
  lapsed: 'Lapsed (no longer a member)',
  honorary: 'Honorary Life Member',
  unpaid: 'Approved, waiting for payment',
  applied: 'Applied, waiting for committee',
  applied_paid: 'Paid, waiting for committee',
  reinstate: 'Paid after lapsing, committee to reinstate',
  declined: 'Not approved',
  ended: 'Ended',
};

/** Members in good standing: can vote, volunteer and get the member commission rate. */
export const GOOD_STANDING: MemberStatus[] = ['current', 'overdue', 'honorary'];

// ---------- dates ----------
const pad = (n: number) => String(n).padStart(2, '0');
function ymd(y: number, m: number, d: number) {
  return `${y}-${pad(m)}-${pad(d)}`;
}

export function addMonths(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return ymd(ny, nm, Math.min(d, last));
}

/** Start of the membership year that contains `date`. */
export function periodStart(date: string, startMonth: number): string {
  const [y, m] = date.split('-').map(Number);
  return m >= startMonth ? ymd(y, startMonth, 1) : ymd(y - 1, startMonth, 1);
}

/** Last day of the membership year that contains `date`. */
export function periodEnd(date: string, startMonth: number): string {
  return addDays(addMonths(periodStart(date, startMonth), 12), -1);
}

/** Calendar months touched from `from` to `to`, inclusive. */
export function monthsCovered(from: string, to: string): number {
  const [fy, fm] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  return Math.max(0, (ty - fy) * 12 + (tm - fm) + 1);
}

export type Quote = { from: string; to: string; months: number; amount: number; fee: number; proRata: boolean };

/**
 * What the next subscription covers and costs.
 * - New member: from today to the end of this membership year, pro rata by month (rule 6.2).
 * - Existing member: from the day after they are paid to, to the end of that membership year.
 *   That is normally a full year; after the committee moves the year start (e.g. January → July)
 *   it is automatically the part-year needed to line up with the new date.
 * - Someone who lapsed (rule 9.3) has stopped being a member, so re-joining is priced like a new member.
 *   The committee can still set other terms when it reinstates them (rule 9.3), by changing the amount.
 */
export function quote(settings: Settings, m: Pick<MemberRow, 'type' | 'paid_until' | 'honorary'>, onDate: string): Quote {
  const ms = settings.membership;
  const fee = ms.types.find((t) => t.id === m.type)?.fee_cents ?? ms.types[0]?.fee_cents ?? 0;
  const thisYearStart = periodStart(onDate, ms.year_start_month);
  let from: string;
  let isNew = false;
  if (!m.paid_until || lapseDate(m.paid_until, ms.grace_months) <= onDate) {
    from = onDate;
    isNew = true;
  } else {
    from = addDays(m.paid_until, 1);
    if (from < thisYearStart) from = thisYearStart;
  }
  const to = periodEnd(from, ms.year_start_month);
  const months = monthsCovered(from, to);
  let amount = fee;
  const partYear = months < 12;
  if (m.honorary) amount = 0;
  else if (partYear && (ms.pro_rata || !isNew)) {
    // Part-years are charged by the month: new members (rule 6.2) and the changeover year.
    amount = (fee * months) / 12;
    if (ms.round_to_dollar) amount = Math.round(amount / 100) * 100;
    else amount = Math.round(amount);
  }
  return { from, to, months, amount, fee, proRata: partYear };
}

export function memberStatus(m: MemberRow, onDate: string, graceMonths: number): MemberStatus {
  if (m.ended_at) return 'ended';
  if (m.declined_at) return 'declined';
  if (m.honorary) return 'honorary';
  if (!m.approved_at) return m.paid_until ? 'applied_paid' : 'applied';
  if (m.reinstate_pending) return 'reinstate';
  if (!m.paid_until) return 'unpaid';
  if (m.paid_until >= onDate) return 'current';
  return onDate < lapseDate(m.paid_until, graceMonths) ? 'overdue' : 'lapsed';
}

/** Rule 9.3: membership ends when unpaid for more than `graceMonths` after the due date. */
export function lapseDate(paidUntil: string, graceMonths: number): string {
  return addMonths(addDays(paidUntil, 1), graceMonths);
}

export function howToPay(settings: Settings, memberNo: string): string {
  const b = settings.membership.bank;
  const lines = ['• At the gallery: cash or card at the front desk.'];
  if (b.bsb && b.account) lines.push(`• Bank transfer: ${b.account_name}, BSB ${b.bsb}, account ${b.account}. Reference: ${memberNo}`);
  return lines.join('\n');
}

// ---------- database ----------
export async function nextMemberNo(db: D1Database, settings: Settings): Promise<string> {
  const ms = settings.membership;
  await db.prepare(`INSERT INTO settings (key, value) VALUES ('membership', ?) ON CONFLICT(key) DO NOTHING`).bind(JSON.stringify(ms)).run();
  for (let tries = 0; tries < 50; tries++) {
    const row = await db
      .prepare(`UPDATE settings SET value = json_set(value, '$.member_no_next', COALESCE(json_extract(value, '$.member_no_next'), 1) + 1) WHERE key = 'membership' RETURNING json_extract(value, '$.member_no_next') - 1 AS n`)
      .first<{ n: number }>();
    const code = formatCode(ms.member_no_prefix, ms.member_no_digits, row?.n ?? 1);
    if (!(await db.prepare('SELECT 1 FROM members WHERE member_no = ?').bind(code).first())) return code;
  }
  throw new Error('Could not find a free member number');
}

export async function memberEvent(db: D1Database, memberId: number, kind: string, note: string | null, by: number | null) {
  await db.prepare('INSERT INTO member_events (member_id, kind, note, by_person) VALUES (?, ?, ?, ?)').bind(memberId, kind, note, by).run();
}

export async function getMember(db: D1Database, id: number): Promise<MemberRow | null> {
  return db.prepare('SELECT * FROM members WHERE id = ?').bind(id).first<MemberRow>();
}

/** The membership linked to a portal login — by link first, then by matching email (and remember the link). */
export async function memberForPerson(db: D1Database, person: Pick<Person, 'id' | 'email'>): Promise<MemberRow | null> {
  const linked = await db.prepare('SELECT * FROM members WHERE person_id = ? ORDER BY ended_at IS NOT NULL, id DESC LIMIT 1').bind(person.id).first<MemberRow>();
  if (linked) return linked;
  if (!person.email) return null;
  const byEmail = await db.prepare('SELECT * FROM members WHERE email = ? AND person_id IS NULL ORDER BY ended_at IS NOT NULL, id DESC LIMIT 1').bind(person.email).first<MemberRow>();
  if (byEmail) await db.prepare('UPDATE members SET person_id = ? WHERE id = ?').bind(person.id, byEmail.id).run();
  return byEmail ? { ...byEmail, person_id: person.id } : null;
}

export async function personStatus(db: D1Database, settings: Settings, person: Pick<Person, 'id' | 'email'>): Promise<{ member: MemberRow | null; status: MemberStatus | null }> {
  const member = await memberForPerson(db, person);
  return { member, status: member ? memberStatus(member, today(settings.gallery.timezone), settings.membership.grace_months) : null };
}

/** Is this person a member in good standing? (Used for commission and the volunteer shift rule.) */
export async function inGoodStanding(db: D1Database, settings: Settings, person: Pick<Person, 'id' | 'email'>): Promise<boolean> {
  const { status } = await personStatus(db, settings, person);
  return !!status && GOOD_STANDING.includes(status);
}

/** Record a subscription payment and move "paid until" forward. Returns the payment id and what it covered. */
export async function recordPayment(
  db: D1Database,
  settings: Settings,
  memberId: number,
  p: { amount: number; method: 'cash' | 'eftpos' | 'bank' | 'waived' | 'voucher'; paidOn: string; reference?: string | null; saleId?: number | null; by?: number | null; coverTo?: string | null },
): Promise<{ id: number; from: string; to: string }> {
  const m = await getMember(db, memberId);
  if (!m) throw new Error('Member not found');
  const onDate = today(settings.gallery.timezone);
  const q = quote(settings, m, onDate);
  const to = p.coverTo && p.coverTo >= q.from ? p.coverTo : q.to;
  const before = memberStatus(m, onDate, settings.membership.grace_months);
  const r = await db
    .prepare('INSERT INTO membership_payments (member_id, amount_cents, method, period_from, period_to, prev_paid_until, paid_on, reference, sale_id, recorded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(memberId, p.amount, p.method, q.from, to, m.paid_until, p.paidOn, p.reference ?? null, p.saleId ?? null, p.by ?? null)
    .run();
  // Rule 9.3: someone who had stopped being a member needs the committee to reinstate them.
  const reinstate = before === 'lapsed' ? 1 : m.reinstate_pending;
  await db.prepare('UPDATE members SET paid_until = ?, reinstate_pending = ? WHERE id = ?').bind(to, reinstate, memberId).run();
  await memberEvent(db, memberId, 'paid', `${p.method} ${(p.amount / 100).toFixed(2)} covering ${q.from} to ${to}${p.reference ? ` (ref ${p.reference})` : ''}${before === 'lapsed' ? '. Paid after lapsing; committee to reinstate' : ''}`, p.by ?? null);
  return { id: Number(r.meta.last_row_id), from: q.from, to };
}

/** Undo a payment (e.g. the desk sale was cancelled or refunded). */
export async function reversePayment(db: D1Database, paymentId: number, by: number | null, reason: string) {
  const p = await db.prepare('SELECT * FROM membership_payments WHERE id = ? AND reversed_at IS NULL').bind(paymentId).first<any>();
  if (!p) return;
  await db.prepare(`UPDATE membership_payments SET reversed_at = datetime('now') WHERE id = ?`).bind(paymentId).run();
  // Only roll back "paid until" if this was the latest payment.
  const later = await db.prepare('SELECT 1 FROM membership_payments WHERE member_id = ? AND id > ? AND reversed_at IS NULL').bind(p.member_id, paymentId).first();
  if (!later) await db.prepare('UPDATE members SET paid_until = ?, reinstate_pending = 0 WHERE id = ?').bind(p.prev_paid_until, p.member_id).run();
  await memberEvent(db, p.member_id, 'reversed', `Payment of ${(p.amount_cents / 100).toFixed(2)} reversed: ${reason}`, by);
}

/**
 * Volunteer shift rule: when the committee turns it on, people who aren't members in good standing
 * can't pick up new shifts. Returns a message to show, or null if they can go ahead.
 */
export async function volunteerBlocked(db: D1Database, settings: Settings, personId: number): Promise<string | null> {
  if (!settings.membership.block_lapsed_volunteers) return null;
  const person = await db.prepare('SELECT id, email FROM people WHERE id = ?').bind(personId).first<{ id: number; email: string | null }>();
  if (!person) return null;
  const { member, status } = await personStatus(db, settings, person);
  if (status && GOOD_STANDING.includes(status)) return null;
  if (!member) return 'Volunteers need to be members of the Arts Centre. Please join from the Membership page first.';
  if (status === 'lapsed' || status === 'reinstate') return 'Your membership has lapsed. Please renew from the Membership page to pick up shifts.';
  if (status === 'applied' || status === 'applied_paid' || status === 'unpaid') return 'Your membership isn’t complete yet. See the Membership page.';
  return 'Your membership has ended, so you can’t pick up shifts. Please talk to the committee.';
}

/** Gallery commission for an artist: the member rate if they're a member in good standing, otherwise the non-member rate. */
export async function commissionFor(db: D1Database, settings: Settings, artistId: number | null): Promise<{ pct: number; member: boolean }> {
  if (!artistId) return { pct: settings.money.non_member_commission_pct, member: false };
  const person = await db.prepare('SELECT id, email FROM people WHERE id = ?').bind(artistId).first<{ id: number; email: string | null }>();
  const member = person ? await inGoodStanding(db, settings, person) : false;
  return { pct: member ? settings.money.default_commission_pct : settings.money.non_member_commission_pct, member };
}
