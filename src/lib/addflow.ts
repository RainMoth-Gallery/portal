// "Add to calendar": which question comes next, and who is needed outside opening hours.
// The answers travel in the address, so the phone's back button works and nothing is saved early.
import type { DayHours } from './defaults';
import { dayName, prettyTime, toMinutes } from './time';

export type Answers = Partial<Record<
  'name' | 'date' | 'closed' | 'last' | 'banner' | 'notify' | 'start' | 'end' | 'notime' | 'public' | 'vol' | 'from' | 'to' | 'count' | 'max' | 'note' | 'who',
  string
>>;
export type Step = 'what' | 'closed' | 'closure' | 'time' | 'until' | 'public' | 'ask' | 'volunteers' | 'check';

/** What each question sets. Changing a question drops these, and anything that was suggested from them. */
const SHIFT: (keyof Answers)[] = ['vol', 'from', 'to', 'count', 'max', 'note', 'who', 'notify'];
export const ASKS: Record<Step, (keyof Answers)[]> = {
  what: ['name', 'date'],
  closed: ['closed'],
  closure: ['last', 'banner', 'notify'],
  time: ['start', 'end', 'notime', ...SHIFT],
  until: ['last'],
  public: ['public', ...SHIFT],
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

/** The questions this set of answers goes through, in order, ending with the check. */
export function steps(a: Answers, outside: boolean): Step[] {
  const out: Step[] = ['what', 'closed'];
  if (a.closed === 'yes') return [...out, 'closure', 'check'];
  out.push('time');
  if (a.notime) return [...out, 'until', 'check'];
  out.push('public');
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
    case 'public': return a.public === 'yes' || a.public === 'no';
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
  if (needsVolunteers(a) && a.count) {
    if (a.public !== 'yes' && !goodTimes(a.from, a.to)) return { step: 'volunteers', message: 'The finish must be after the start.' };
    if ((a.who ?? '').split(',').filter(Boolean).length > 6) return { step: 'volunteers', message: 'A shift can have 6 people at most.' };
  }
  return null;
}
