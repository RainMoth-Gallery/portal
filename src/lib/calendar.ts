// Putting closures, one-off shifts and What's on notes on the calendar, and taking them off.
// Every screen saves through here, so emails and the change history can't drift apart.
import type { Context } from 'hono';
import type { AppEnv } from '../env';
import type { ExtraShift, Settings } from './defaults';
import { can } from './auth';
import { audit } from './audit';
import { sendEmail, recipientsFor } from './email';
import { closureFor, insertSignupIfRoom, removeSignup, shiftsForDate } from './roster';
import { prettyDate, prettyTime, today } from './time';

type C = Context<AppEnv>;
type Volunteer = { id: number; name: string; email: string | null };

export const canEditCalendar = (c: C) => can(c, 'committee.edit') || can(c, 'roster.manage');

export function shiftText(s: Settings, date: string, slot: string) {
  const def = shiftsForDate(s, date).find((d) => d.id === slot);
  return `${prettyDate(date, true)}, ${def ? `${prettyTime(def.start)} – ${prettyTime(def.end)}` : slot}`;
}

/** Tell someone the committee has put them on, or taken them off, a shift. */
export async function tellPerson(c: C, to: { name: string; email: string | null }, on: boolean, date: string, slot: string) {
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

export async function createClosure(c: C, x: { from: string; to: string; reason: string; banner: boolean; notify: boolean; record: unknown }) {
  const s = c.get('settings');
  const db = c.env.DB;
  const r = await db.prepare('INSERT INTO closures (date_from, date_to, reason, show_banner, created_by) VALUES (?, ?, ?, ?, ?)').bind(x.from, x.to, x.reason, x.banner ? 1 : 0, c.get('person')!.id).run();
  await audit(db, { personId: c.get('person')!.id, action: 'closure.create', entity: 'closure', entityId: r.meta.last_row_id, after: x.record });
  if (!x.notify) return;
  const emails = await rosteredEmails(db, x.from, x.to);
  if (emails.length) {
    await sendEmail(c.env, s, emails, `Gallery closed ${prettyDate(x.from)}${x.to !== x.from ? ` – ${prettyDate(x.to)}` : ''}`, `The gallery will be closed: ${x.reason}.\n\nYou don't need to come in for your shift.`, { optional: 'closures' });
  }
}

/** Who is emailed when these days are closed. */
export async function rosteredEmails(db: D1Database, from: string, to: string): Promise<string[]> {
  const rows = await db.prepare('SELECT DISTINCT p.email FROM shift_signups s JOIN people p ON p.id = s.person_id WHERE s.date BETWEEN ? AND ? AND p.email IS NOT NULL').bind(from, to).all<{ email: string }>();
  return (rows.results ?? []).map((r) => r.email);
}

export async function createNote(c: C, x: { from: string; to: string; text: string }) {
  const r = await c.env.DB.prepare('INSERT INTO day_notes (date_from, date_to, text, created_by) VALUES (?, ?, ?, ?)').bind(x.from, x.to, x.text, c.get('person')!.id).run();
  await audit(c.env.DB, { personId: c.get('person')!.id, action: 'roster.whats_on_add', entity: 'day_note', entityId: Number(r.meta.last_row_id), after: x });
}

export type OneOff = {
  label: string; date: string; start: string; end: string; volunteers: number; max: number; note: string; public: boolean;
  notify: boolean;
  /** People already lined up: put straight onto the shift. */
  lined?: Volunteer[];
};

/**
 * Add a one-off shift (public = also an extra opening on the website). Volunteers are only asked
 * for the places that nobody is lined up for.
 */
export async function createOneOff(c: C, x: OneOff) {
  const s = c.get('settings');
  const db = c.env.DB;
  const me = c.get('person')!.id;
  const r = await db.prepare(`INSERT INTO extra_shifts (date, start, "end", label, volunteers, max, note, public, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(x.date, x.start, x.end, x.label, x.volunteers, x.max, x.note || null, x.public ? 1 : 0, me).run();
  const id = Number(r.meta.last_row_id);
  await audit(db, { personId: me, action: 'roster.one_off_add', entity: 'extra_shift', entityId: id, after: { date: x.date, start: x.start, end: x.end, label: x.label, volunteers: x.volunteers, max: x.max, public: x.public } });
  // So the emails below can describe the shift that has just been added.
  s.extras.push({ id, date: x.date, start: x.start, end: x.end, label: x.label, volunteers: x.volunteers, max: x.max, note: x.note || null, public: x.public ? 1 : 0 });
  const closed = await closureFor(db, x.date);
  const slot = `x${id}`;
  const on: Volunteer[] = [];
  for (const p of x.lined ?? []) {
    const signup = await insertSignupIfRoom(db, x.date, slot, p.id, 'coordinator', x.max);
    if (!signup) continue;
    on.push(p);
    await audit(db, { personId: me, action: 'roster.assign', entity: 'shift_signup', entityId: signup, after: { date: x.date, slot, person: p.id } });
    if (x.notify && !closed) await tellPerson(c, p, true, x.date, slot);
  }
  const need = x.volunteers - on.length;
  let sent = false;
  if (x.notify && !closed && need > 0) {
    const already = new Set(on.map((p) => p.email?.toLowerCase()));
    const to = (await recipientsFor(db, ['volunteer'])).filter((e) => !already.has(e.toLowerCase()));
    const when = `${prettyDate(x.date, true)}, ${prettyTime(x.start)} – ${prettyTime(x.end)}`;
    await sendEmail(c.env, s, to, `Extra shift: ${x.label}, ${prettyDate(x.date, true)}`,
      `Hi,\n\nThe gallery needs ${need === 1 ? 'a volunteer' : `${need} volunteers`} for an extra shift:\n\n${x.label}\n${when}${x.note ? `\n\n${x.note}` : ''}\n\nTo take it, open the portal and go to Shifts: ${c.env.BASE_URL}/roster\n\nThank you.`,
      { optional: 'one_off' });
    sent = true;
  }
  return { id, closed, sent, on };
}

export type OnShift = { id: number; date: string; slot: string; person_id: number; source: string; name: string; email: string | null };

export async function onOneOff(db: D1Database, id: number): Promise<OnShift[]> {
  return (await db.prepare('SELECT s.id, s.date, s.slot, s.person_id, s.source, p.name, p.email FROM shift_signups s JOIN people p ON p.id = s.person_id WHERE s.slot = ? ORDER BY s.created_at').bind(`x${id}`).all<OnShift>()).results ?? [];
}

/** Remove a one-off shift. Anyone on it comes off and, if it is still to come, is emailed. */
export async function removeOneOff(c: C, x: ExtraShift): Promise<OnShift[]> {
  const s = c.get('settings');
  const db = c.env.DB;
  const people = await onOneOff(db, x.id);
  const when = `${prettyDate(x.date, true)}, ${prettyTime(x.start)} – ${prettyTime(x.end)}`;
  for (const p of people) {
    await removeSignup(db, p);
    if (p.email && x.date >= today(s.gallery.timezone)) {
      await sendEmail(c.env, s, p.email, `Cancelled: ${x.label}, ${prettyDate(x.date, true)}`, `Hi ${p.name.split(' ')[0]},\n\nThe extra shift "${x.label}" on ${when} has been cancelled. You don't need to come in for it.\n\nYour shifts: ${c.env.BASE_URL}/my-shifts`);
    }
  }
  await db.prepare('DELETE FROM extra_shifts WHERE id = ?').bind(x.id).run();
  await audit(db, { personId: c.get('person')!.id, action: 'roster.one_off_remove', entity: 'extra_shift', entityId: x.id, before: { ...x, people: people.map((p) => p.person_id) } });
  return people;
}

/** Volunteers the committee can put on a shift. */
export async function activeVolunteers(db: D1Database) {
  const rows = await db.prepare('SELECT id, name, email, inducted, roles FROM people WHERE active = 1 ORDER BY name').all<Volunteer & { inducted: number; roles: string }>();
  return (rows.results ?? []).filter((v) => JSON.parse(v.roles || '[]').includes('volunteer'));
}
