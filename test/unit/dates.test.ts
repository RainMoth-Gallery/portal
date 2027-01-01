import { describe, it, expect } from 'vitest';
import { addDays, weekday, startOfWeek, prettyTime, daysBetween } from '../../src/lib/time';
import { monthChoices, monthWeeks } from '../../src/lib/month';

describe('dates', () => {
  it('adds days and finds week start (Sunday)', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(weekday('2026-11-22')).toBe(0);
    expect(startOfWeek('2026-11-25')).toBe('2026-11-22');
    expect(daysBetween('2026-11-21', '2026-12-01')).toBe(10);
    expect(prettyTime('13:30')).toBe('1:30pm');
    expect(prettyTime('10:00')).toBe('10am');
  });
});

describe('months', () => {
  it('covers whole weeks, Monday to Sunday', () => {
    const jan = monthWeeks('2027-01');
    expect([jan[0][0], jan.length, jan[4][6]]).toEqual(['2026-12-28', 5, '2027-01-31']);
    expect(monthWeeks('2027-02')).toHaveLength(4);
    expect(monthWeeks('2027-12').at(-1)![6]).toBe('2028-01-02');
  });
  it('goes a year each way', () => {
    const all = monthChoices('2027-01-05');
    expect([all[0], all.at(-1), all.length]).toEqual(['2026-01', '2028-01', 25]);
  });
});
