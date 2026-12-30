// "Coming up": closures, What's on notes, one-off shifts, workshops and website events in one dated list.
import type { ExtraShift } from './defaults';
import { prettyTime } from './time';

export type ComingUp = {
  kind: 'closure' | 'note' | 'shift' | 'workshop' | 'event';
  id: number;
  from: string;
  to: string;
  start: string | null;
  title: string;
  detail: string;
};

export type ComingUpRows = {
  closures: { id: number; date_from: string; date_to: string; reason: string; show_banner: number }[];
  notes: { id: number; date_from: string; date_to: string; text: string }[];
  shifts: (ExtraShift & { people: number })[];
  workshops: { id: number; title: string; date: string; start_time: string | null; end_time: string | null; places: number | null; booked: number }[];
  events: { title: string; date: string; startTime: string; endTime: string; type: string }[];
};

const ORDER = { closure: 0, workshop: 1, event: 2, shift: 3, note: 4 };
const times = (a: string | null, b: string | null) => (a ? `${prettyTime(a)}${b ? ` – ${prettyTime(b)}` : ''}` : '');
const join = (...parts: string[]) => parts.filter(Boolean).join(' · ');

/** Everything from today on, soonest first. Anything already under way is included. */
export function comingUp(rows: ComingUpRows, now: string): ComingUp[] {
  const closed = (date: string) => rows.closures.some((c) => date >= c.date_from && date <= c.date_to);
  const out: ComingUp[] = [
    ...rows.closures.map((c): ComingUp => ({ kind: 'closure', id: c.id, from: c.date_from, to: c.date_to, start: null, title: c.reason, detail: c.show_banner ? 'Banner on website' : '' })),
    ...rows.notes.map((n): ComingUp => ({ kind: 'note', id: n.id, from: n.date_from, to: n.date_to, start: null, title: n.text, detail: '' })),
    ...rows.shifts.map((x): ComingUp => ({
      kind: 'shift', id: x.id, from: x.date, to: x.date, start: x.start, title: x.label,
      detail: join(times(x.start, x.end), `${x.people} of ${x.volunteers} volunteers`, x.public ? 'on the website' : '', closed(x.date) ? 'not on the roster: gallery closed' : ''),
    })),
    ...rows.workshops.map((w): ComingUp => ({
      kind: 'workshop', id: w.id, from: w.date, to: w.date, start: w.start_time, title: w.title,
      detail: join(times(w.start_time, w.end_time), `${w.booked}${w.places ? ` of ${w.places}` : ''} booked`),
    })),
    ...rows.events.map((e, i): ComingUp => ({
      kind: 'event', id: i, from: e.date, to: e.date, start: e.startTime || null, title: e.title,
      detail: join(times(e.startTime, e.endTime), e.type),
    })),
  ];
  return out
    .filter((x) => x.to >= now)
    .sort((a, b) => a.from.localeCompare(b.from) || ORDER[a.kind] - ORDER[b.kind] || (a.start ?? '').localeCompare(b.start ?? '') || a.id - b.id);
}
