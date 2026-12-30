// "Add to calendar": which question comes next, and who is needed outside opening hours.
// The answers travel in the address, so the phone's back button works and nothing is saved early.
import type { DayHours } from './defaults';
import { toCents } from './money';
import { EVENT_TYPES } from './website';
import { dayName, prettyTime, toMinutes } from './time';

export type Answers = Partial<Record<
  'name' | 'date' | 'closed' | 'last' | 'banner' | 'notify' | 'start' | 'end' | 'notime' | 'public' | 'vol' | 'from' | 'to' | 'count' | 'max' | 'note' | 'who' | 'type' | 'about' | 'photo' | 'price' | 'book' | 'places' | 'kids',
  string
>>;
export type Step = 'what' | 'closed' | 'closure' | 'time' | 'until' | 'public' | 'type' | 'about' | 'photo' | 'price' | 'book' | 'places' | 'ask' | 'volunteers' | 'check';

/** What each question sets. Changing a question drops these, and anything that was suggested from them. */
const SHIFT: (keyof Answers)[] = ['vol', 'from', 'to', 'count', 'max', 'note', 'who', 'notify'];
export const ASKS: Record<Step, (keyof Answers)[]> = {
  what: ['name', 'date'],
  closed: ['closed'],
  closure: ['last', 'banner', 'notify'],
  time: ['start', 'end', 'notime', ...SHIFT],
  until: ['last'],
  public: ['public', ...SHIFT],
  type: ['type'],
  about: ['about'],
  photo: ['photo'],
  price: ['price'],
  book: ['book'],
  places: ['places', 'kids'],
  ask: SHIFT,
  volunteers: SHIFT,
  check: [],
};

export type Hours = {
  /** Set when some of the time is outside opening hours. */
  outside: string | null;
  /** The volunteer shift to suggest: it joins onto the hours someone is already there. */
  from: string;
  to: string;
};

const PACK_UP = 30;
const clock = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

export function outsideHours(day: DayHours | undefined, date: string, start: string, end: string): Hours {
  if (!day?.open || !day.shifts.length) return { outside: `The gallery is not open on ${dayName(date)}s.`, from: start, to: end };
  const opens = day.shifts.map((x) => x.start).sort()[0];
  const closes = day.shifts.map((x) => x.end).sort().at(-1)!;
  const early = start < opens;
  const late = end > closes;
  const packedUp = clock(Math.min(toMinutes(end) + PACK_UP, 23 * 60 + 45));
  if (early && late) return { outside: `The gallery is open ${prettyTime(opens)} to ${prettyTime(closes)}.`, from: start, to: packedUp };
  if (late) return { outside: `The gallery closes at ${prettyTime(closes)}.`, from: closes, to: packedUp };
  if (early) return { outside: `The gallery opens at ${prettyTime(opens)}.`, from: start, to: opens };
  return { outside: null, from: start, to: end };
}

/** A "full event": a page on the website, and perhaps bookings. */
export const isEvent = (a: Answers) => a.closed === 'no' && !a.notime && a.public === 'event';

/** A typed price in cents, or null if it isn't one. */
export function priceCents(v: string | undefined): number | null {
  const n = /^free$/i.test(v ?? '') ? 0 : toCents(v ?? '');
  return n == null || n < 0 || n > 1000000 ? null : n;
}
/** How the website shows it. */
export const priceText = (cents: number) => (cents === 0 ? 'Free' : `$${cents % 100 ? (cents / 100).toFixed(2) : cents / 100}`);

/** A photo waiting to go with the event (only the add flow's own uploads). */
export const ADD_PHOTO = /^website\/add-[\w-]+\.jpg$/;

/** The questions this set of answers goes through, in order, ending with the check. */
export function steps(a: Answers, outside: boolean): Step[] {
  const out: Step[] = ['what', 'closed'];
  if (a.closed === 'yes') return [...out, 'closure', 'check'];
  out.push('time');
  if (a.notime) return [...out, 'until', 'check'];
  out.push('public');
  if (a.public === 'event') {
    out.push('type', 'about', 'photo', 'price', 'book');
    if (a.book === 'yes') out.push('places');
  }
  // An extra opening needs someone there, so there is no yes or no to ask.
  if (a.public === 'yes') return [...out, 'volunteers', 'check'];
  if (outside) return [...out, 'volunteers', 'check'];
  out.push('ask');
  if (a.vol === 'yes') out.push('volunteers');
  return [...out, 'check'];
}

function answered(step: Step, a: Answers): boolean {
  switch (step) {
    case 'what': return !!a.name && !!a.date;
    case 'closed': return a.closed === 'yes' || a.closed === 'no';
    case 'closure': case 'until': return !!a.last;
    case 'time': return !!a.notime || (!!a.start && !!a.end);
    case 'public': return a.public === 'yes' || a.public === 'no' || a.public === 'event';
    case 'type': return !!a.type;
    case 'about': return !!a.about;
    case 'photo': return !!a.photo;
    case 'price': return !!a.price;
    case 'book': return a.book === 'yes' || a.book === 'no';
    case 'places': return !!a.places;
    case 'ask': return a.vol === 'yes' || a.vol === 'no';
    case 'volunteers': return (a.vol === 'no' && a.public !== 'yes') || !!a.count;
    case 'check': return false;
  }
}

export function nextStep(a: Answers, outside: boolean): Step {
  return steps(a, outside).find((s) => !answered(s, a)) ?? 'check';
}

export const needsVolunteers = (a: Answers) => a.closed === 'no' && !a.notime && (a.public === 'yes' || a.vol === 'yes');

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const goodTimes = (a?: string, b?: string) => TIME.test(a ?? '') && TIME.test(b ?? '') && b! > a!;

/** The first answer that can't be saved, and the question to go back to. */
export function problem(a: Answers, today: string): { step: Step; message: string } | null {
  if (a.date && (!DATE.test(a.date) || a.date < today)) return { step: 'what', message: 'Please choose today or a later date.' };
  if (a.last && (!DATE.test(a.last) || a.last < (a.date ?? ''))) return { step: a.closed === 'yes' ? 'closure' : 'until', message: 'The last day can’t be before the first.' };
  // The same limit the What's on tab has.
  if (a.notime && a.last && a.closed === 'no' && Date.parse(a.last) - Date.parse(a.date ?? a.last) > 92 * 86400000) return { step: 'until', message: 'Please keep a note to 3 months or less.' };
  if (a.closed === 'no' && !a.notime && (a.start || a.end) && !goodTimes(a.start, a.end)) return { step: 'time', message: 'The finish must be after the start.' };
  if (isEvent(a)) {
    if (a.type && !EVENT_TYPES.includes(a.type)) return { step: 'type', message: 'Please choose one.' };
    if (a.photo && a.photo !== 'none' && !ADD_PHOTO.test(a.photo)) return { step: 'photo', message: 'Please choose the photo again.' };
    if (a.price && priceCents(a.price) == null) return { step: 'price', message: 'Please type the price as a number.' };
    if (a.book === 'yes' && a.places && !(Number.isInteger(Number(a.places)) && Number(a.places) >= 1 && Number(a.places) <= 500)) return { step: 'places', message: 'Please type a number of places.' };
  }
  // Volunteer shifts are shown in small spaces, so their names are shorter.
  if (needsVolunteers(a) && (a.name?.length ?? 0) > 60) return { step: 'what', message: 'Please use a shorter name: 60 letters at most.' };
  if (needsVolunteers(a) && a.count) {
    if (a.public !== 'yes' && !goodTimes(a.from, a.to)) return { step: 'volunteers', message: 'The finish must be after the start.' };
    if ((a.who ?? '').split(',').filter(Boolean).length > 6) return { step: 'volunteers', message: 'A shift can have 6 people at most.' };
  }
  return null;
}
