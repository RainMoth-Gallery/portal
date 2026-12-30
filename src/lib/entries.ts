// A full event made with "Add to calendar": its website page, bookings and volunteer shift, linked
// by one calendar_entries row. The website page goes through the same publishing as the Website pages.
import type { Context } from 'hono';
import type { AppEnv } from '../env';
import { audit } from './audit';
import { createOneOff, type OneOff } from './calendar';
import { priceText } from './addflow';
import { EMPTY_EVENT, type EventData } from './website';
import { publishChange, type Change } from '../routes/website';

type C = Context<AppEnv>;

export type NewEvent = {
  title: string; date: string; start: string; end: string; type: string; about: string; cents: number;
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
  const data: EventData = { ...EMPTY_EVENT, title: x.title, type: x.type, date: x.date, startTime: x.start, endTime: x.end, price: priceText(x.cents), summary: x.about };
  const change = await db.prepare(`INSERT INTO website_changes (action, title, data, photo_key, created_by) VALUES ('add', ?, ?, ?, ?)`).bind(x.title, JSON.stringify(data), x.photoKey, me).run();
  const changeId = Number(change.meta.last_row_id);
  await db.prepare('UPDATE calendar_entries SET change_id = ? WHERE id = ?').bind(changeId, id).run();
  if (x.bookings) {
    const w = await db.prepare('INSERT INTO workshops (title, date, start_time, end_time, places, price_cents, children) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(x.title, x.date, x.start, x.end, x.bookings.places, x.cents, x.bookings.children ? 1 : 0).run();
    await db.prepare('UPDATE calendar_entries SET workshop_id = ? WHERE id = ?').bind(Number(w.meta.last_row_id), id).run();
  }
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
