// "Add to calendar": which question comes next, and who is needed outside opening hours.
// The answers travel in the address, so the phone's back button works and nothing is saved early.
import type { DayHours } from './defaults';
import { toCents } from './money';
import { EVENT_TYPES, webAddress } from './website';
import { dayName, prettyTime, toMinutes } from './time';

/** What is being added. Everything after the first question follows from this. */
export const KINDS = { event: 'Event', shift: 'Extra shift', closed: 'Gallery closed', note: 'Note' } as const;
export type Kind = keyof typeof KINDS;

export type Answers = Partial<Record<
  'kind' | 'name' | 'date' | 'last' | 'banner' | 'notify' | 'start' | 'end' | 'notime' | 'public' | 'vol' | 'from' | 'to' | 'count' | 'who' | 'note' | 'nonote' | 'type' | 'about' | 'photo' | 'price' | 'book' | 'link' | 'places' | 'kids',
  string
>>;
export type Step = 'kind' | 'name' | 'date' | 'last' | 'banner' | 'time' | 'public' | 'type' | 'about' | 'photo' | 'price' | 'book' | 'link' | 'places' | 'kids' | 'vol' | 'hours' | 'count' | 'who' | 'note' | 'email' | 'check';

/** What each question sets. Answering it again drops these, and anything that was suggested from them. */
export const ASKS: Record<Step, (keyof Answers)[]> = {
  kind: ['kind', 'last', 'banner', 'notify', 'start', 'end', 'notime', 'public', 'vol', 'from', 'to', 'count', 'who', 'note', 'nonote', 'type', 'about', 'photo', 'price', 'book', 'link', 'places', 'kids'],
  name: ['name'],
  date: ['date'],
  last: ['last'],
  banner: ['banner'],
  time: ['start', 'end', 'notime', 'from', 'to'],
  public: ['public'],
  type: ['type'],
  about: ['about'],
  photo: ['photo'],
  price: ['price'],
  book: ['book'],
  link: ['link'],
  places: ['places'],
  kids: ['kids'],
  vol: ['vol'],
  hours: ['from', 'to'],
  count: ['count'],
  who: ['who'],
  note: ['note', 'nonote'],
  email: ['notify'],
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
export const isEvent = (a: Answers) => a.kind === 'event';

/** The one price that is words: nobody has to pay it. */
export const GOLD_COIN = 'Gold coin donation';
export const isGoldCoin = (v: string | undefined) => v?.toLowerCase() === GOLD_COIN.toLowerCase();

/** A chosen price in cents, or null if it isn't one. */
export function priceCents(v: string | undefined): number | null {
  const n = /^free$/i.test(v ?? '') || isGoldCoin(v) ? 0 : toCents(v ?? '');
  return n == null || n < 0 || n > 1000000 ? null : n;
}
/** How the website shows it. */
export const priceText = (cents: number) => (cents === 0 ? 'Free' : `$${cents % 100 ? (cents / 100).toFixed(2) : cents / 100}`);
/** The same for a chosen price, which may be a gold coin. */
export const priceLabel = (v: string) => (isGoldCoin(v) ? GOLD_COIN : priceText(priceCents(v)!));

/** A photo waiting to go with the event (only the add flow's own uploads). */
export const ADD_PHOTO = /^website\/add-[\w-]+\.jpg$/;

/** The questions this set of answers goes through, in order, ending with the check. */
export function steps(a: Answers): Step[] {
  const out: Step[] = ['kind', 'name', 'date'];
  if (a.kind === 'closed') return [...out, 'last', 'banner', 'email', 'check'];
  out.push('time');
  if (a.kind === 'note') return [...out, ...(a.notime ? ['last' as const] : []), 'check'];
  if (a.kind === 'shift') return [...out, 'public', 'count', 'who', 'note', 'email', 'check'];
  out.push('type', 'about', 'photo', 'price', 'book');
  if (a.book === 'yes') out.push('places', 'kids');
  if (a.book === 'other') out.push('link');
  out.push('vol');
  if (a.vol === 'yes') out.push('hours', 'count', 'who', 'note', 'email');
  return [...out, 'check'];
}

const yesNo = (v?: string) => v === 'yes' || v === 'no';

function answered(step: Step, a: Answers): boolean {
  switch (step) {
    case 'kind': return !!a.kind && a.kind in KINDS;
    case 'time': return (!!a.notime && a.kind === 'note') || (!!a.start && !!a.end);
    case 'hours': return !!a.from && !!a.to;
    case 'note': return !!a.note || !!a.nonote;
    case 'email': return yesNo(a.notify);
    case 'book': return yesNo(a.book) || a.book === 'other';
    case 'banner': case 'public': case 'kids': case 'vol': return yesNo(a[step]);
    case 'check': return false;
    default: return !!a[step];
  }
}

export function nextStep(a: Answers): Step {
  return steps(a).find((s) => !answered(s, a)) ?? 'check';
}

export const needsVolunteers = (a: Answers) => a.kind === 'shift' || (a.kind === 'event' && a.vol === 'yes');

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const goodTimes = (a?: string, b?: string) => TIME.test(a ?? '') && TIME.test(b ?? '') && b! > a!;

/** The first answer that can't be saved, and the question to go back to. */
export function problem(a: Answers, today: string): { step: Step; message: string } | null {
  if (a.date && (!DATE.test(a.date) || a.date < today)) return { step: 'date', message: 'Please choose today or a later date.' };
  if (a.last && (!DATE.test(a.last) || a.last < (a.date ?? ''))) return { step: 'last', message: 'The last day can’t be before the first.' };
  // The same limit the What's on tab has.
  if (a.kind === 'note' && a.notime && a.last && Date.parse(a.last) - Date.parse(a.date ?? a.last) > 92 * 86400000) return { step: 'last', message: 'Please keep a note to 3 months or less.' };
  if (a.kind !== 'closed' && !a.notime && (a.start || a.end) && !goodTimes(a.start, a.end)) return { step: 'time', message: 'The finish must be after the start.' };
  if (isEvent(a)) {
    if (a.type && !EVENT_TYPES.includes(a.type)) return { step: 'type', message: 'Please choose one.' };
    if (a.photo && a.photo !== 'none' && !ADD_PHOTO.test(a.photo)) return { step: 'photo', message: 'Please choose the photo again.' };
    if (a.price && priceCents(a.price) == null) return { step: 'price', message: 'Please type the price as a number.' };
    if (a.book === 'other' && a.link && !webAddress(a.link)) return { step: 'link', message: 'That web address doesn’t look right. It should start with https://' };
    if (a.book === 'yes' && a.places && !(Number.isInteger(Number(a.places)) && Number(a.places) >= 1 && Number(a.places) <= 500)) return { step: 'places', message: 'Please type a number of places.' };
  }
  if (needsVolunteers(a)) {
    // Volunteer shifts are shown in small spaces, so their names are shorter.
    if ((a.name?.length ?? 0) > 60) return { step: 'name', message: 'Please use a shorter name: 60 letters at most.' };
    if (a.kind === 'event' && (a.from || a.to) && !goodTimes(a.from, a.to)) return { step: 'hours', message: 'The finish must be after the start.' };
    if ((a.who ?? '').split(',').filter(Boolean).length > 6) return { step: 'who', message: 'A shift can have 6 people at most.' };
  }
  return null;
}
