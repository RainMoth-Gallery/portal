// The committee's month calendar: which months can be opened, and the weeks a month shows.
import { addDays, weekday } from './time';

/** How far the calendar goes, each way. */
export const MONTHS_EACH_WAY = 12;

export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const i = y * 12 + (m - 1) + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
}

/** The months to choose from: a year back to a year ahead. */
export function monthChoices(now: string): string[] {
  return Array.from({ length: MONTHS_EACH_WAY * 2 + 1 }, (_, i) => addMonths(now.slice(0, 7), i - MONTHS_EACH_WAY));
}

/** Monday to Sunday weeks covering the whole month ('2027-01'). */
export function monthWeeks(month: string): string[][] {
  const first = `${month}-01`;
  const next = `${addMonths(month, 1)}-01`;
  const weeks: string[][] = [];
  for (let d = addDays(first, -((weekday(first) + 6) % 7)); d < next; d = addDays(d, 7)) weeks.push(Array.from({ length: 7 }, (_, i) => addDays(d, i)));
  return weeks;
}
