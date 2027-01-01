import { shiftMax, type ExtraShift, type Settings, type ShiftDef } from './defaults';
import { addDays, daysBetween, prettyTime, today, weekday } from './time';
import { volunteerBlocked } from './membership';

/** regularId = expected from their regular shift, but not booked in yet (signupId is 0). */
export type SlotPerson = { id: number; name: string; signupId: number; source: string; regularId?: number };
export type Slot = {
  note?: string;
  oneOff?: boolean;
  date: string;
  slot: string;
  label: string;
  start: string;
  end: string;
  needed: number;
  max: number;           // most people allowed
  people: SlotPerson[];
  open: number;          // places still needed before the shift is covered
  room: number;          // places left before the shift is full (includes optional ones)
  past: boolean;
};
export type Day = { date: string; closed: boolean; closureReason: string | null; slots: Slot[]; whatsOn: string[] };

export function shiftsForDate(settings: Settings, date: string): ShiftDef[] {
  const d = settings.hours[weekday(date)];
  const weekly = d && d.open ? d.shifts : [];
  const extras = (settings.extras ?? []).filter((x) => x.date === date).map(extraDef);
  return extras.length ? [...weekly, ...extras].sort((a, b) => a.start.localeCompare(b.start)) : weekly;
}

/** A one-off shift as a normal shift. Its slot id is 'x' + its row id. */
export function extraDef(x: ExtraShift): ShiftDef {
  return { id: `x${x.id}`, label: x.label, start: x.start, end: x.end, volunteers: x.volunteers, ...(x.max ? { max: x.max } : {}), ...(x.note ? { note: x.note } : {}), oneOff: true };
}

/** Is a date inside a closure? */
export async function closureFor(db: D1Database, date: string): Promise<string | null> {
  const r = await db.prepare('SELECT reason FROM closures WHERE ? BETWEEN date_from AND date_to LIMIT 1').bind(date).first<{ reason: string }>();
  return r?.reason ?? null;
}

/** The last day volunteers can put themselves down for. */
export const lastSignupDay = (settings: Settings, now: string) => addDays(now, settings.roster.signup_weeks_ahead * 7);

type Regular = { id: number; person_id: number; weekday: number; slot: string; every_weeks: number; anchor_date: string };

/** Does a regular shift ("every 2nd Saturday") fall on this date? */
function fallsOn(r: Regular, date: string): boolean {
  if (weekday(date) !== r.weekday) return false;
  const weeks = Math.floor(daysBetween(r.anchor_date, date) / 7);
  return weeks >= 0 && weeks % Math.max(1, r.every_weeks) === 0;
}

/**
 * Regular shifts are only booked in for the sign-up weeks. For later days, add who is expected
 * to the roster without saving anything, leaving out the same people materialiseRegulars would.
 */
export async function expectRegulars(db: D1Database, settings: Settings, days: Day[]): Promise<void> {
  const last = lastSignupDay(settings, today(settings.gallery.timezone));
  const later = days.filter((d) => d.date > last && d.slots.length);
  if (!later.length) return;
  const from = later[0].date;
  const to = later[later.length - 1].date;
  const [regs, skips, away] = await Promise.all([
    db.prepare('SELECT r.id, r.person_id, r.weekday, r.slot, r.every_weeks, r.anchor_date, p.name FROM regular_shifts r JOIN people p ON p.id = r.person_id WHERE r.active = 1 ORDER BY r.id').all<Regular & { name: string }>(),
    db.prepare('SELECT regular_id, date FROM regular_skips WHERE date BETWEEN ? AND ?').bind(from, to).all<{ regular_id: number; date: string }>(),
    db.prepare('SELECT person_id, date_from, date_to FROM time_away WHERE date_to >= ? AND date_from <= ?').bind(from, to).all<{ person_id: number; date_from: string; date_to: string }>(),
  ]);
  const skipped = new Set((skips.results ?? []).map((x) => `${x.regular_id} ${x.date}`));
  const blocked = new Map<number, boolean>();
  for (const r of regs.results ?? []) {
    if (!blocked.has(r.person_id)) blocked.set(r.person_id, !!(await volunteerBlocked(db, settings, r.person_id)));
    if (blocked.get(r.person_id)) continue;
    for (const d of later) {
      if (!fallsOn(r, d.date) || skipped.has(`${r.id} ${d.date}`)) continue;
      if ((away.results ?? []).some((a) => a.person_id === r.person_id && d.date >= a.date_from && d.date <= a.date_to)) continue;
      const x = d.slots.find((s) => s.slot === r.slot);
      if (!x || !x.room || x.people.some((p) => p.id === r.person_id)) continue;
      x.people.push({ id: r.person_id, name: r.name, signupId: 0, source: 'regular', regularId: r.id });
      x.open = Math.max(0, x.open - 1);
      x.room -= 1;
    }
  }
}

/** Who is expected on one later shift from their regular shifts. Empty once they are booked in. */
export async function expectedOn(db: D1Database, settings: Settings, date: string, slot: string): Promise<SlotPerson[]> {
  const days = await buildRoster(db, settings, date, date);
  await expectRegulars(db, settings, days);
  return days[0].slots.find((x) => x.slot === slot)?.people.filter((p) => p.regularId) ?? [];
}

/**
 * Turn regular shifts ("every 2nd Saturday") into real sign-ups for the coming weeks.
 * Safe to run any number of times. Skips closures, time away and dates the volunteer dropped.
 */
export async function materialiseRegulars(db: D1Database, settings: Settings) {
  const tz = settings.gallery.timezone;
  const from = today(tz);
  const to = lastSignupDay(settings, from);
  const regs = await db.prepare('SELECT id, person_id, weekday, slot, every_weeks, anchor_date FROM regular_shifts WHERE active = 1').all<Regular>();
  const blockedCache = new Map<number, boolean>();
  for (const r of regs.results ?? []) {
    if (!blockedCache.has(r.person_id)) blockedCache.set(r.person_id, !!(await volunteerBlocked(db, settings, r.person_id)));
    if (blockedCache.get(r.person_id)) continue; // lapsed members' regular shifts pause until they renew
    for (let d = from; d <= to; d = addDays(d, 1)) {
      if (!fallsOn(r, d)) continue;
      const def = shiftsForDate(settings, d).find((s) => s.id === r.slot);
      if (!def) continue;
      if (await closureFor(db, d)) continue;
      const skip = await db.prepare('SELECT 1 FROM regular_skips WHERE regular_id = ? AND date = ?').bind(r.id, d).first();
      if (skip) continue;
      const away = await db.prepare('SELECT 1 FROM time_away WHERE person_id = ? AND ? BETWEEN date_from AND date_to').bind(r.person_id, d).first();
      if (away) continue;
      // Only adds them if the shift isn't already full (regulars respect "Most allowed").
      await insertSignupIfRoom(db, d, r.slot, r.person_id, 'regular', shiftMax(def));
    }
  }
}

/**
 * Add someone to a shift only while it has room, in one statement so two people
 * tapping the last place at once can't both get it. Returns the new id, or null if full
 * (or they were already on it).
 */
export async function insertSignupIfRoom(db: D1Database, date: string, slot: string, personId: number, source: string, max: number): Promise<number | null> {
  const r = await db
    .prepare(`INSERT OR IGNORE INTO shift_signups (date, slot, person_id, source)
              SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM shift_signups WHERE date = ? AND slot = ?) < ?`)
    .bind(date, slot, personId, source, date, slot, max)
    .run();
  return r.meta.changes ? Number(r.meta.last_row_id) : null;
}

/** Build the roster for a range of dates. */
export async function buildRoster(db: D1Database, settings: Settings, from: string, to: string): Promise<Day[]> {
  const tz = settings.gallery.timezone;
  const now = today(tz);
  const signups = await db
    .prepare(`SELECT s.id, s.date, s.slot, s.source, p.id AS pid, p.name FROM shift_signups s JOIN people p ON p.id = s.person_id
              WHERE s.date BETWEEN ? AND ? ORDER BY s.created_at`)
    .bind(from, to)
    .all<{ id: number; date: string; slot: string; source: string; pid: number; name: string }>();
  const closures = await db
    .prepare('SELECT date_from, date_to, reason FROM closures WHERE date_to >= ? AND date_from <= ?')
    .bind(from, to)
    .all<{ date_from: string; date_to: string; reason: string }>();
  const notes = await whatsOnBetween(db, from, to);
  const days: Day[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const closure = (closures.results ?? []).find((c) => d >= c.date_from && d <= c.date_to);
    const defs = closure ? [] : shiftsForDate(settings, d);
    const slots: Slot[] = defs.map((def) => {
      const people = (signups.results ?? [])
        .filter((s) => s.date === d && s.slot === def.id)
        .map((s) => ({ id: s.pid, name: s.name, signupId: s.id, source: s.source }));
      return {
        date: d, slot: def.id, label: def.label, note: def.note, oneOff: def.oneOff, start: def.start, end: def.end, needed: def.volunteers, max: shiftMax(def),
        people, open: Math.max(0, def.volunteers - people.length), room: Math.max(0, shiftMax(def) - people.length), past: d < now,
      };
    });
    days.push({ date: d, closed: !!closure || (!settings.hours[weekday(d)]?.open && slots.length === 0), closureReason: closure?.reason ?? null, slots, whatsOn: notes.get(d) ?? [] });
  }
  return days;
}

export type SignupCheck = { ok: true } | { ok: false; reason: string };

export async function canSignUp(db: D1Database, settings: Settings, personId: number, inducted: boolean, date: string, slotId: string): Promise<SignupCheck> {
  const tz = settings.gallery.timezone;
  const now = today(tz);
  if (date < now) return { ok: false, reason: 'That shift has already passed.' };
  if (daysBetween(now, date) > settings.roster.signup_weeks_ahead * 7) return { ok: false, reason: 'That date isn’t open for sign-up yet.' };
  const def = shiftsForDate(settings, date).find((s) => s.id === slotId);
  if (!def) return { ok: false, reason: 'The gallery isn’t open then.' };
  if (await closureFor(db, date)) return { ok: false, reason: 'The gallery is closed that day.' };
  const blocked = await volunteerBlocked(db, settings, personId);
  if (blocked) return { ok: false, reason: blocked };
  const rows = await db.prepare('SELECT s.person_id, p.inducted FROM shift_signups s JOIN people p ON p.id = s.person_id WHERE s.date = ? AND s.slot = ?').bind(date, slotId).all<{ person_id: number; inducted: number }>();
  const list = rows.results ?? [];
  if (list.some((r) => r.person_id === personId)) return { ok: false, reason: 'You’re already on that shift.' };
  if (list.length >= shiftMax(def)) return { ok: false, reason: 'That shift is full now.' };
  if (settings.roster.require_induction_for_solo && !inducted && !list.some((r) => r.inducted)) {
    return { ok: false, reason: 'Until the committee signs you off, please pick a shift where an experienced volunteer is already rostered.' };
  }
  return { ok: true };
}

export function canDrop(settings: Settings, date: string): SignupCheck {
  const days = daysBetween(today(settings.gallery.timezone), date);
  if (days < 0) return { ok: false, reason: 'That shift has passed.' };
  if (days < settings.roster.drop_days_before) {
    return { ok: false, reason: `Shifts can only be dropped ${settings.roster.drop_days_before} or more days ahead. Ask for cover, or phone the roster coordinator.` };
  }
  return { ok: true };
}

/** Which slot is "now" on the tablet, and which comes next today. */
export function currentSlot(settings: Settings, date: string, minutes: number): ShiftDef | null {
  const defs = shiftsForDate(settings, date);
  return defs.find((s) => toMin(s.start) <= minutes && minutes < toMin(s.end)) ?? defs.find((s) => minutes < toMin(s.start)) ?? defs[defs.length - 1] ?? null;
}
function toMin(t: string) {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + (m || 0);
}

/**
 * Take someone off a shift. Their swap requests for it go too (the database won't delete a
 * shift that swap requests still point at). A regular shift is remembered as skipped that day
 * so it isn't added straight back.
 */
export async function removeSignup(db: D1Database, row: { id: number; date: string; slot: string; person_id: number; source: string }) {
  if (row.source === 'regular') {
    const reg = await db.prepare('SELECT id FROM regular_shifts WHERE person_id = ? AND slot = ? AND weekday = ? AND active = 1').bind(row.person_id, row.slot, weekday(row.date)).first<{ id: number }>();
    if (reg) await db.prepare('INSERT OR IGNORE INTO regular_skips (regular_id, date) VALUES (?, ?)').bind(reg.id, row.date).run();
  }
  await db.batch([
    db.prepare('DELETE FROM swap_requests WHERE signup_id = ?').bind(row.id),
    db.prepare('DELETE FROM shift_signups WHERE id = ?').bind(row.id),
  ]);
}

/**
 * "What's on" for each date in a range: the committee's day notes plus any workshops.
 * Returns a map of date to lines, workshops first by start time.
 */
export async function whatsOnBetween(db: D1Database, from: string, to: string): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const add = (d: string, t: string) => out.set(d, [...(out.get(d) ?? []), t]);
  const ws = (await db.prepare('SELECT title, date, start_time, end_time FROM workshops WHERE cancelled_at IS NULL AND date BETWEEN ? AND ? ORDER BY date, start_time').bind(from, to)
    .all<{ title: string; date: string; start_time: string | null; end_time: string | null }>()).results ?? [];
  for (const w of ws) add(w.date, `Workshop: ${w.title}${w.start_time ? `, ${prettyTime(w.start_time)}${w.end_time ? ` to ${prettyTime(w.end_time)}` : ''}` : ''}`);
  const notes = (await db.prepare('SELECT date_from, date_to, text FROM day_notes WHERE date_to >= ? AND date_from <= ? ORDER BY date_from, id').bind(from, to)
    .all<{ date_from: string; date_to: string; text: string }>().catch(() => ({ results: [] as { date_from: string; date_to: string; text: string }[] }))).results ?? [];
  for (const n of notes) for (let d = n.date_from < from ? from : n.date_from; d <= n.date_to && d <= to; d = addDays(d, 1)) add(d, n.text);
  return out;
}
