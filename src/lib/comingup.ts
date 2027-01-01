// "Coming up": closures, What's on notes, one-off shifts, workshops and website events in one dated list.
// The pieces of one "Add to calendar" entry show as a single item.
import type { Bindings } from '../env';
import type { ExtraShift, Settings } from './defaults';
import { upcomingEvents } from './website';
import { prettyTime } from './time';

export type ComingUp = {
  kind: 'entry' | 'closure' | 'note' | 'shift' | 'workshop' | 'event';
  id: number;
  from: string;
  to: string;
  start: string | null;
  end?: string | null;
  title: string;
  detail: string;
  /** Set on an entry: the pieces it has. */
  entry?: { workshopId: number | null; shiftId: number | null; web: WebState };
  /** Set when its volunteer shift still needs someone. */
  needs?: { date: string; slot: string };
  /** Set on a website event: its file name. */
  file?: string;
};

/** Where an entry's event page is up to: on the website, waiting to get there or to come off, or gone. */
export type WebState = 'live' | 'pending' | 'leaving' | 'off';

export type EntryRow = {
  id: number; title: string; date: string; start: string; end: string; type: string;
  change_id: number | null; workshop_id: number | null; shift_id: number | null;
  web_status: string | null; web_action: string | null; path: string | null;
};

export function webState(e: { web_status: string | null; web_action: string | null }): WebState {
  if (e.web_status === 'draft' || e.web_status === 'waiting' || e.web_status === 'publishing') return e.web_action === 'remove' ? 'leaving' : 'pending';
  if (e.web_status === 'published') return e.web_action === 'remove' ? 'off' : 'live';
  if (e.web_status === 'undone') return e.web_action === 'add' ? 'off' : 'live';
  return 'off';
}


export type ComingUpRows = {
  closures: { id: number; date_from: string; date_to: string; reason: string; show_banner: number }[];
  notes: { id: number; date_from: string; date_to: string; text: string }[];
  shifts: (ExtraShift & { people: number })[];
  workshops: { id: number; title: string; date: string; start_time: string | null; end_time: string | null; places: number | null; booked: number }[];
  events: { title: string; date: string; startTime: string; endTime: string; type: string; file?: string }[];
  entries?: EntryRow[];
  /** False when the website couldn't be read, so a missing event means nothing. */
  eventsRead?: boolean;
};

const ORDER = { entry: 1, closure: 0, workshop: 1, event: 2, shift: 3, note: 4 };
const times = (a: string | null, b: string | null) => (a ? `${prettyTime(a)}${b ? ` – ${prettyTime(b)}` : ''}` : '');
const join = (...parts: string[]) => parts.filter(Boolean).join(' · ');

/** Everything from today on, soonest first. Anything already under way is included. */
export function comingUp(rows: ComingUpRows, now: string): ComingUp[] {
  const closed = (date: string) => rows.closures.some((c) => date >= c.date_from && date <= c.date_to);
  const needs = (x?: ComingUpRows['shifts'][number]) => (x && x.people < x.volunteers && !closed(x.date) ? { needs: { date: x.date, slot: `x${x.id}` } } : {});
  const used = { workshops: new Set<number>(), shifts: new Set<number>(), files: new Set<string>() };
  const entries: ComingUp[] = [];
  for (const e of rows.entries ?? []) {
    const file = e.path?.split('/').pop();
    const page = file ? rows.events.find((x) => x.file === file) : undefined;
    const w = rows.workshops.find((x) => x.id === e.workshop_id);
    const x = rows.shifts.find((s) => s.id === e.shift_id);
    let web = webState(e);
    // Taken down with the Website pages since.
    if (web === 'live' && !page && rows.eventsRead !== false && e.date >= now) web = 'off';
    if (file && web !== 'off') used.files.add(file);
    if (web === 'off' && !w && !x) continue;
    if (w) used.workshops.add(w.id);
    if (x) used.shifts.add(x.id);
    // Once it is on the website, the website's own details count (they may have been changed there).
    const shown = web === 'live' && page ? { title: page.title, date: page.date, start: page.startTime, end: page.endTime, type: page.type } : e;
    entries.push({
      kind: 'entry', id: e.id, from: shown.date, to: shown.date, start: shown.start || null, end: shown.end || null, title: shown.title,
      detail: join(
        times(shown.start, shown.end), shown.type,
        w ? `${w.booked}${w.places ? ` of ${w.places}` : ''} booked` : '',
        x ? `${x.people} of ${x.volunteers} volunteers` : '',
        web === 'off' ? 'not on the website' : '',
        web === 'leaving' ? 'being removed' : '',
        x && closed(x.date) ? 'not on the roster: gallery closed' : '',
      ),
      ...needs(x),
      entry: { workshopId: w?.id ?? null, shiftId: x?.id ?? null, web },
    });
  }
  const out: ComingUp[] = [
    ...entries,
    ...rows.closures.map((c): ComingUp => ({ kind: 'closure', id: c.id, from: c.date_from, to: c.date_to, start: null, title: c.reason, detail: c.show_banner ? 'Banner on website' : '' })),
    ...rows.notes.map((n): ComingUp => ({ kind: 'note', id: n.id, from: n.date_from, to: n.date_to, start: null, title: n.text, detail: '' })),
    ...rows.shifts.filter((x) => !used.shifts.has(x.id)).map((x): ComingUp => ({
      kind: 'shift', id: x.id, from: x.date, to: x.date, start: x.start, title: x.label, ...needs(x),
      detail: join(times(x.start, x.end), `${x.people} of ${x.volunteers} volunteers`, x.public ? 'on the website' : '', closed(x.date) ? 'not on the roster: gallery closed' : ''),
    })),
    ...rows.workshops.filter((w) => !used.workshops.has(w.id)).map((w): ComingUp => ({
      kind: 'workshop', id: w.id, from: w.date, to: w.date, start: w.start_time, end: w.end_time, title: w.title,
      detail: join(times(w.start_time, w.end_time), `${w.booked}${w.places ? ` of ${w.places}` : ''} booked`),
    })),
    ...rows.events.filter((e) => !e.file || !used.files.has(e.file)).map((e, i): ComingUp => ({
      kind: 'event', id: i, file: e.file, from: e.date, to: e.date, start: e.startTime || null, end: e.endTime || null, title: e.title,
      detail: join(times(e.startTime, e.endTime), e.type),
    })),
  ];
  return out
    .filter((x) => x.to >= now)
    .sort((a, b) => a.from.localeCompare(b.from) || ORDER[a.kind] - ORDER[b.kind] || (a.start ?? '').localeCompare(b.start ?? '') || a.id - b.id);
}

/** The page where an item is opened, changed or removed. */
export const entryUrl = (x: ComingUp) => `/committee/entry/${x.kind === 'entry' ? 'event' : x.kind === 'event' ? 'web' : x.kind}/${x.kind === 'event' ? encodeURIComponent(x.file ?? '') : x.id}`;

/** Read everything from a date on. If the website can't be read, the rest still comes back. */
export async function loadComingUp(env: Bindings, s: Settings, from: string, waitMs?: number): Promise<{ items: ComingUp[]; websiteRead: boolean }> {
  const db = env.DB;
  const [events, closures, notes, workshops, signups, entries] = await Promise.all([
    upcomingEvents(env, s, from, waitMs).catch((e) => { console.error('coming up: website events', e); return null; }),
    db.prepare('SELECT id, date_from, date_to, reason, show_banner FROM closures WHERE date_to >= ?').bind(from).all<ComingUpRows['closures'][number]>(),
    db.prepare('SELECT id, date_from, date_to, text FROM day_notes WHERE date_to >= ?').bind(from).all<ComingUpRows['notes'][number]>(),
    db.prepare('SELECT w.id, w.title, w.date, w.start_time, w.end_time, w.places, (SELECT COUNT(*) FROM workshop_bookings b WHERE b.workshop_id = w.id) AS booked FROM workshops w WHERE w.cancelled_at IS NULL AND w.date >= ?').bind(from).all<ComingUpRows['workshops'][number]>(),
    db.prepare(`SELECT slot, COUNT(*) n FROM shift_signups WHERE slot LIKE 'x%' AND date >= ? GROUP BY slot`).bind(from).all<{ slot: string; n: number }>(),
    db.prepare('SELECT e.id, e.title, e.date, e.start, e."end", e.type, e.change_id, e.workshop_id, e.shift_id, w.status AS web_status, w.action AS web_action, w.path FROM calendar_entries e LEFT JOIN website_changes w ON w.id = e.change_id').all<EntryRow>(),
  ]);
  const people = new Map((signups.results ?? []).map((r) => [r.slot, r.n]));
  const items = comingUp({
    events: events ?? [],
    eventsRead: !!events,
    entries: entries.results ?? [],
    closures: closures.results ?? [],
    notes: notes.results ?? [],
    workshops: workshops.results ?? [],
    shifts: s.extras.map((x) => ({ ...x, people: people.get(`x${x.id}`) ?? 0 })),
  }, from);
  return { items, websiteRead: !!events };
}
