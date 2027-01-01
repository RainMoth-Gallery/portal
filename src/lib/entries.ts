// One thing on the calendar, and everything that belongs to it. A full event made with "Add to
// calendar" has a website page, perhaps bookings and a volunteer shift, linked by one
// calendar_entries row. Anything older, or with only one piece, is an entry of its own.
// The website page goes through the same publishing as the Website pages.
import type { Context } from 'hono';
import type { AppEnv } from '../env';
import { audit } from './audit';
import { createClosure, createOneOff, onOneOff, removeOneOff, rosteredEmails, type OneOff, type OnShift } from './calendar';
import { priceLabel } from './addflow';
import { webState, type WebState } from './comingup';
import type { ExtraShift } from './defaults';
import { sendEmail } from './email';
import { readFile, WebsiteError } from './github';
import { addDays, daysBetween, prettyDate, prettyTime, today } from './time';
import { EMPTY_EVENT, EVENT_TYPES, readEvent, webAddress, type EventData } from './website';
import { publishChange, type Change } from '../routes/website';

type C = Context<AppEnv>;

export type NewEvent = {
  title: string; date: string; start: string; end: string; type: string; about: string; cents: number;
  /** As the website shows it. */
  price: string;
  /** Where to book, when that is on another website. */
  link: string;
  photoKey: string | null;
  bookings: { places: number; children: boolean } | null;
  shift: Pick<OneOff, 'start' | 'end' | 'volunteers' | 'max' | 'note' | 'notify' | 'lined'> | null;
};

export const getChange = (db: D1Database, id: number | null) =>
  db.prepare('SELECT * FROM website_changes WHERE id = ?').bind(id).first<Change>();

/**
 * Save everything, then put the event on the website. If the website can't be reached the rest
 * stays saved and `error` says why. Null if this check page was already saved.
 */
export async function createEventEntry(c: C, token: string, x: NewEvent): Promise<{ id: number; error: string | null; told: boolean } | null> {
  const db = c.env.DB;
  const me = c.get('person')!.id;
  const made = await db.prepare(`INSERT OR IGNORE INTO calendar_entries (token, title, date, start, "end", type, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(token, x.title, x.date, x.start, x.end, x.type, me).run();
  if (!made.meta.changes) return null;
  const id = Number(made.meta.last_row_id);
  let bookingLink = x.link;
  if (x.bookings) {
    const w = await db.prepare('INSERT INTO workshops (title, date, start_time, end_time, places, price_cents, children) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(x.title, x.date, x.start, x.end, x.bookings.places, x.cents, x.bookings.children ? 1 : 0).run();
    await db.prepare('UPDATE calendar_entries SET workshop_id = ? WHERE id = ?').bind(Number(w.meta.last_row_id), id).run();
    const url = `${c.env.BASE_URL}/workshops/${w.meta.last_row_id}`; // the website's "Book a place"
    if (webAddress(url)) bookingLink = url; // not on a developer's localhost
  }
  const data: EventData = { ...EMPTY_EVENT, title: x.title, type: x.type, date: x.date, startTime: x.start, endTime: x.end, price: x.price, summary: x.about, bookingLink };
  const change = await db.prepare(`INSERT INTO website_changes (action, title, data, photo_key, created_by) VALUES ('add', ?, ?, ?, ?)`).bind(x.title, JSON.stringify(data), x.photoKey, me).run();
  const changeId = Number(change.meta.last_row_id);
  await db.prepare('UPDATE calendar_entries SET change_id = ? WHERE id = ?').bind(changeId, id).run();
  let told = false;
  if (x.shift) {
    const r = await createOneOff(c, { ...x.shift, label: x.title, date: x.date, public: false });
    told = r.sent || (x.shift.notify && !r.closed && r.on.some((p) => p.email));
    await db.prepare('UPDATE calendar_entries SET shift_id = ? WHERE id = ?').bind(r.id, id).run();
  }
  await audit(db, { personId: me, action: 'calendar.entry_add', entity: 'calendar_entry', entityId: id, after: { ...data, bookings: x.bookings } });
  const error = await publishChange(c, (await getChange(db, changeId))!);
  return { id, error, told };
}

// ---------- Reading ----------
export type Kind = 'event' | 'closure' | 'note' | 'shift' | 'workshop';
export const KINDS: Kind[] = ['event', 'closure', 'note', 'shift', 'workshop'];

type Row = { id: number; title: string; date: string; start: string; end: string; type: string; change_id: number | null; workshop_id: number | null; shift_id: number | null };
export type Booking = { id: number; name: string; guardian: string | null; phone: string | null; email: string | null; paid: number; attended: number; photo_consent: number | null; signup: string | null; created_at: string };
export type Workshop = { id: number; title: string; date: string; start_time: string | null; end_time: string | null; places: number | null; price_cents: number | null; children: number; cancelled_at: string | null; bookings: Booking[] };

export type Entry = {
  kind: Kind; id: number; title: string; date: string; last: string;
  row?: Row;
  closure?: { id: number; date_from: string; date_to: string; reason: string; show_banner: number };
  note?: { id: number; date_from: string; date_to: string; text: string };
  shift?: ExtraShift & { on: OnShift[] };
  workshop?: Workshop;
  web?: { change: Change; state: WebState; data: EventData };
};

export async function loadWorkshop(db: D1Database, id: number | null): Promise<Workshop | undefined> {
  const w = await db.prepare('SELECT * FROM workshops WHERE id = ?').bind(id).first<Omit<Workshop, 'bookings'>>();
  if (!w) return undefined;
  const bookings = (await db.prepare('SELECT * FROM workshop_bookings WHERE workshop_id = ? ORDER BY name').bind(w.id).all<Booking>()).results ?? [];
  return { ...w, bookings };
}

/** The entry a piece belongs to, if it was made as part of one. */
export async function entryOf(db: D1Database, kind: Kind, id: number): Promise<number | null> {
  const column = kind === 'workshop' ? 'workshop_id' : kind === 'shift' ? 'shift_id' : null;
  return column ? (await db.prepare(`SELECT id FROM calendar_entries WHERE ${column} = ?`).bind(id).first<{ id: number }>())?.id ?? null : null;
}

async function loadShift(c: C, id: number | null) {
  const x = c.get('settings').extras.find((e) => e.id === id);
  return x ? { ...x, on: await onOneOff(c.env.DB, x.id) } : undefined;
}

/** The event page: what the website says now if it can be read, otherwise what the portal last sent. */
async function loadWeb(c: C, changeId: number | null): Promise<Entry['web']> {
  const change = changeId ? await getChange(c.env.DB, changeId) : null;
  if (!change) return undefined;
  let state = webState({ web_status: change.status, web_action: change.action });
  let data: EventData = { ...EMPTY_EVENT, ...JSON.parse(change.data) };
  if (state === 'live' && change.path) {
    try {
      const text = await readFile(c.env, c.get('settings'), change.path);
      const e = text === null ? null : readEvent(text);
      if (text === null) state = 'off';
      else if (e) { const { draft: _, ...now } = e; data = now; }
    } catch (e) { console.error('entry: website', e); }
  }
  return { change, state, data };
}

export async function loadEntry(c: C, kind: Kind, id: number): Promise<Entry | null> {
  const db = c.env.DB;
  if (kind === 'event') {
    const row = await db.prepare('SELECT * FROM calendar_entries WHERE id = ?').bind(id).first<Row>();
    if (!row) return null;
    const web = await loadWeb(c, row.change_id);
    const w = await loadWorkshop(db, row.workshop_id);
    const d = web?.state === 'live' ? web.data : null;
    const date = d?.date ?? row.date;
    return { kind, id, title: d?.title ?? row.title, date, last: date, row, web, workshop: w?.cancelled_at ? undefined : w, shift: await loadShift(c, row.shift_id) };
  }
  if (kind === 'closure') {
    const x = await db.prepare('SELECT id, date_from, date_to, reason, show_banner FROM closures WHERE id = ?').bind(id).first<NonNullable<Entry['closure']>>();
    return x ? { kind, id, title: x.reason, date: x.date_from, last: x.date_to, closure: x } : null;
  }
  if (kind === 'note') {
    const x = await db.prepare('SELECT id, date_from, date_to, text FROM day_notes WHERE id = ?').bind(id).first<NonNullable<Entry['note']>>();
    return x ? { kind, id, title: x.text, date: x.date_from, last: x.date_to, note: x } : null;
  }
  if (kind === 'shift') {
    const x = await loadShift(c, id);
    return x ? { kind, id, title: x.label, date: x.date, last: x.date, shift: x } : null;
  }
  const w = await loadWorkshop(db, id);
  return w && !w.cancelled_at ? { kind, id, title: w.title, date: w.date, last: w.date, workshop: w } : null;
}

// ---------- The website ----------
/**
 * Send a waiting change (also "Try again"). A change to, or removal of, an existing page goes on
 * top of what the website says now. Returns null when done, or what went wrong.
 */
export async function sendPending(c: C, change: Change): Promise<string | null> {
  const db = c.env.DB;
  if (change.action !== 'add' && (change.status === 'draft' || change.status === 'waiting')) {
    let there: string | null;
    try {
      there = await readFile(c.env, c.get('settings'), change.path!);
    } catch (e) {
      console.error('entry: website', e);
      return e instanceof WebsiteError ? e.message : 'The website couldn’t be reached.';
    }
    if (there === null) {
      // Already gone: a removal is done, and there is nothing left to change.
      const removing = change.action === 'remove';
      await db.prepare(`UPDATE website_changes SET status = ?, after_text = NULL, decided_by = ?, decided_at = datetime('now') WHERE id = ?`).bind(removing ? 'published' : 'declined', c.get('person')!.id, change.id).run();
      return removing ? null : 'It has been taken off the website.';
    }
    await db.prepare('UPDATE website_changes SET before_text = ? WHERE id = ?').bind(there, change.id).run();
    change = { ...change, before_text: there };
  }
  return publishChange(c, change);
}

const waiting = (w: Change) => w.status === 'draft' || w.status === 'waiting';

/** Line up a change to an entry's page, reusing one that hasn't reached the website yet. */
async function lineUp(c: C, row: Row, last: Change, action: 'edit' | 'remove', data: EventData, photoKey: string | null): Promise<Change> {
  const db = c.env.DB;
  let id = last.id;
  if (waiting(last)) {
    const as = last.action === 'add' && action === 'edit' ? 'add' : action;
    await db.prepare(`UPDATE website_changes SET action = ?, title = ?, data = ?, photo_key = ?, status = 'draft', rev = rev + 1, updated_at = datetime('now') WHERE id = ?`).bind(as, data.title, JSON.stringify(data), photoKey, id).run();
    if (last.photo_key && last.photo_key !== photoKey) await c.env.UPLOADS?.delete(last.photo_key);
  } else {
    const made = await db.prepare('INSERT INTO website_changes (action, title, data, path, before_text, photo_key, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(action, data.title, JSON.stringify(data), last.path, last.after_text, photoKey, c.get('person')!.id).run();
    id = Number(made.meta.last_row_id);
    await db.prepare('UPDATE calendar_entries SET change_id = ? WHERE id = ?').bind(id, row.id).run();
  }
  return (await getChange(db, id))!;
}

// ---------- Changing ----------
export type Values = Partial<Record<'name' | 'date' | 'last' | 'start' | 'end' | 'type' | 'about' | 'price' | 'link' | 'nophoto' | 'places' | 'kids' | 'from' | 'to' | 'volunteers' | 'max' | 'note' | 'public' | 'banner' | 'notify', string>>;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const goodTimes = (a?: string, b?: string) => TIME.test(a ?? '') && TIME.test(b ?? '') && b! > a!;
const whole = (v: string | undefined, min: number, max: number) => Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max;

/** What stops this change being saved, or null. `cents` is the typed price (null = not a number). */
export function changeProblem(e: Entry, v: Values, cents: number | null, now: string): string | null {
  const name = v.name ?? '';
  if (!name) return 'Please type a name.';
  if (name.length > (e.shift ? 60 : 120)) return `Please use a shorter name: ${e.shift ? 60 : 120} letters at most.`;
  if (!DATE.test(v.date ?? '')) return 'Please choose a date.';
  const ranged = e.kind === 'closure' || e.kind === 'note';
  const last = ranged ? v.last || v.date! : v.date!;
  // Something already under way keeps its first day.
  if (v.date! < now && v.date !== e.date) return 'Please choose today or a later date.';
  if (!DATE.test(last) || last < v.date!) return 'The last day can’t be before the first.';
  if (last < now) return 'Please choose today or a later date.';
  if (e.kind === 'note' && daysBetween(v.date!, last) > 92) return 'Please keep a note to 3 months or less.';
  if (e.web) {
    if (!EVENT_TYPES.includes(v.type ?? '')) return 'Please choose what kind of event it is.';
    if (!v.about) return 'Please write a description.';
    if (v.price && cents == null) return 'Please type the price as a number.';
    // An address already on the website is left alone, whatever it looks like.
    if (v.link && v.link !== e.web.data.bookingLink && !webAddress(v.link)) return 'That web address doesn’t look right. It should start with https://';
  }
  if ((e.web || e.workshop) && !goodTimes(v.start, v.end) && (e.web || v.start || v.end)) return 'The finish must be after the start.';
  if (e.workshop) {
    if (v.places && !whole(v.places, 1, 500)) return 'Please type a number of places.';
    if (!e.web && v.price && cents == null) return 'Please type the price as a number.';
  }
  if (e.shift) {
    if (!goodTimes(v.from, v.to)) return 'The shift must finish after it starts.';
    if (!whole(v.volunteers, 1, 6) || (v.max && !whole(v.max, 1, 6))) return 'A shift can have 1 to 6 people.';
  }
  return null;
}

/** Tell people with a booking. Returns the names of those with no email address. */
async function tellBookers(c: C, w: Workshop, subject: string, text: string): Promise<string[]> {
  await sendEmail(c.env, c.get('settings'), [...new Set(w.bookings.flatMap((b) => (b.email ? [b.email] : [])))], subject, `Hi,\n\n${text}`);
  return w.bookings.filter((b) => !b.email).map((b) => b.name);
}

const when = (date: string, start: string | null, end: string | null) => `${prettyDate(date, true)}${start ? `, ${prettyTime(start)}${end ? ` – ${prettyTime(end)}` : ''}` : ''}`;

/** Save a change to every piece of an entry. `v` has passed changeProblem. */
export async function changeEntry(c: C, e: Entry, v: Values, cents: number | null, photoKey: string | null): Promise<string> {
  const db = c.env.DB;
  const s = c.get('settings');
  const me = c.get('person')!.id;
  const now = today(s.gallery.timezone);
  const name = v.name!;
  const date = v.date!;
  const notify = !!v.notify;
  const out: string[] = ['Saved.'];
  await audit(db, { personId: me, action: 'calendar.entry_change', entity: e.kind, entityId: e.id, before: { title: e.title, date: e.date, last: e.last }, after: v });

  if (e.closure) {
    const x = e.closure;
    const last = v.last || date;
    await db.prepare('UPDATE closures SET date_from = ?, date_to = ?, reason = ?, show_banner = ? WHERE id = ?').bind(date, last, name, v.banner ? 1 : 0, x.id).run();
    if (notify) {
      // Only the days that weren't closed before are news.
      const added: string[] = [];
      for (let d = date < now ? now : date; d <= last && added.length < 366; d = addDays(d, 1)) if (d < x.date_from || d > x.date_to) added.push(d);
      const emails = new Set<string>();
      for (const d of added) for (const m of await rosteredEmails(db, d, d)) emails.add(m);
      if (emails.size) await sendEmail(c.env, s, [...emails], `Gallery closed ${prettyDate(date)}${last !== date ? ` – ${prettyDate(last)}` : ''}`, `The gallery will be closed: ${name}.\n\nYou don't need to come in for your shift.`, { optional: 'closures' });
    }
  }
  if (e.note) await db.prepare('UPDATE day_notes SET date_from = ?, date_to = ?, text = ? WHERE id = ?').bind(date, v.last || date, name, e.note.id).run();

  if (e.shift) {
    const x = e.shift;
    const volunteers = Number(v.volunteers);
    const max = Math.min(6, Math.max(volunteers, x.on.length, Number(v.max) || volunteers));
    const pub = e.kind === 'shift' ? (v.public ? 1 : 0) : x.public;
    await db.batch([
      db.prepare('UPDATE extra_shifts SET date = ?, start = ?, "end" = ?, label = ?, volunteers = ?, max = ?, note = ?, public = ? WHERE id = ?').bind(date, v.from!, v.to!, name, volunteers, max, v.note || null, pub, x.id),
      db.prepare('UPDATE shift_signups SET date = ? WHERE slot = ?').bind(date, `x${x.id}`),
    ]);
    if (notify && (date !== x.date || v.from !== x.start || v.to !== x.end)) {
      for (const p of x.on) {
        if (p.email) await sendEmail(c.env, s, p.email, `Changed: ${name}, ${prettyDate(date, true)}`, `Hi ${p.name.split(' ')[0]},\n\nThe extra shift "${name}" is now ${when(date, v.from!, v.to!)}. It was ${when(x.date, x.start, x.end)}.\n\nYou are still on it. If you can't make it, tap “I can't make it” in the portal: ${c.env.BASE_URL}/my-shifts`);
      }
    }
  }

  if (e.workshop) {
    const w = e.workshop;
    const start = v.start || null;
    const end = v.end || null;
    await db.prepare('UPDATE workshops SET title = ?, date = ?, start_time = ?, end_time = ?, places = ?, price_cents = ?, children = ? WHERE id = ?')
      .bind(name, date, start, end, Number(v.places) || null, cents ?? w.price_cents, v.kids ? 1 : 0, w.id).run();
    if (notify && w.bookings.length && (date !== w.date || start !== w.start_time || end !== w.end_time)) {
      const ring = await tellBookers(c, w, `Changed: ${name}, ${prettyDate(date, true)}`, `"${name}", which you are booked into, is now ${when(date, start, end)}. It was ${when(w.date, w.start_time, w.end_time)}.\n\nIf you can't make it, please reply to this email.`);
      if (ring.length) out.push(`No email for: ${ring.join(', ')}.`);
    }
  }

  if (e.row) {
    await db.prepare('UPDATE calendar_entries SET title = ?, date = ?, start = ?, "end" = ?, type = ? WHERE id = ?').bind(name, date, v.start!, v.end!, v.type ?? e.row.type, e.row.id).run();
    const web = e.web;
    if (web && web.state !== 'off') {
      const data: EventData = { ...web.data, title: name, type: v.type!, date, startTime: v.start!, endTime: v.end!, summary: v.about!, price: v.price ? priceLabel(v.price) : web.data.price, bookingLink: e.workshop ? web.data.bookingLink : v.link ?? '', image: v.nophoto || photoKey ? '' : web.data.image };
      const photo = v.nophoto ? null : photoKey ?? (waiting(web.change) ? web.change.photo_key : null);
      const same = photo === web.change.photo_key && JSON.stringify(data) === JSON.stringify(web.data);
      if (!same || web.state === 'pending' || web.state === 'leaving') {
        const error = web.change.status === 'publishing' ? 'This is being saved. Look again in a minute.' : await sendPending(c, await lineUp(c, e.row, web.change, 'edit', data, photo));
        if (error) out.push(`Not on the website yet. ${error}`);
      }
    }
  }
  return out.join(' ');
}

// ---------- Removing ----------
/**
 * Take every piece of an entry away. Bookings are kept with the cancelled workshop: `bookings`
 * is its id when there are people to ring or refund.
 */
export async function removeEntry(c: C, e: Entry): Promise<{ message: string; bookings: number | null }> {
  const db = c.env.DB;
  const me = c.get('person')!.id;
  const out: string[] = [`${e.title} removed.`];
  let bookings: number | null = null;
  await audit(db, { personId: me, action: 'calendar.entry_remove', entity: e.kind, entityId: e.id, before: { title: e.title, date: e.date } });

  if (e.closure) {
    await db.prepare('DELETE FROM closures WHERE id = ?').bind(e.closure.id).run();
    await audit(db, { personId: me, action: 'closure.delete', entity: 'closure', entityId: e.closure.id, before: e.closure });
  }
  if (e.note) {
    await db.prepare('DELETE FROM day_notes WHERE id = ?').bind(e.note.id).run();
    await audit(db, { personId: me, action: 'roster.whats_on_remove', entity: 'day_note', entityId: e.note.id, before: e.note });
  }
  if (e.shift) await removeOneOff(c, e.shift);
  if (e.workshop) {
    const w = e.workshop;
    await db.prepare(`UPDATE workshops SET cancelled_at = datetime('now') WHERE id = ?`).bind(w.id).run();
    if (w.bookings.length) {
      bookings = w.id;
      const upcoming = w.date >= today(c.get('settings').gallery.timezone);
      const ring = upcoming ? await tellBookers(c, w, `Cancelled: ${w.title}, ${prettyDate(w.date, true)}`, `"${w.title}" on ${when(w.date, w.start_time, w.end_time)}, which you are booked into, has been cancelled.\n\nIf you have paid, we will be in touch about your money.`) : [];
      if (ring.length) out.push(`Ring: ${ring.join(', ')}.`);
      const paid = w.bookings.filter((b) => b.paid).map((b) => b.name);
      if (paid.length) out.push(`Refund: ${paid.join(', ')}.`);
    }
  }

  if (e.row) {
    let error: string | null = null;
    const web = e.web;
    if (web && web.state !== 'off') {
      if (web.change.status === 'publishing') error = 'It is being saved. Look again in a minute.';
      // Never sent: there is nothing on the website to take off.
      else if (web.change.action === 'add' && waiting(web.change) && !web.change.path) {
        await db.prepare('DELETE FROM website_changes WHERE id = ?').bind(web.change.id).run();
        if (web.change.photo_key) await c.env.UPLOADS?.delete(web.change.photo_key);
      } else error = await sendPending(c, await lineUp(c, e.row, web.change, 'remove', web.data, null));
    }
    if (error) {
      // Kept so the roster's list can offer to try again.
      await db.prepare('UPDATE calendar_entries SET workshop_id = NULL, shift_id = NULL WHERE id = ?').bind(e.row.id).run();
      out.push(`Still on the website. ${error}`);
    } else await db.prepare('DELETE FROM calendar_entries WHERE id = ?').bind(e.row.id).run();
  }
  return { message: out.join(' '), bookings };
}

export async function closeToday(c: C, reason: string) {
  const now = today(c.get('settings').gallery.timezone);
  const x = { from: now, to: now, reason, banner: true, notify: true };
  await createClosure(c, { ...x, record: x });
}
