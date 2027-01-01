import { describe, it, expect } from 'vitest';
import { shiftsForDate, canDrop, currentSlot } from '../../src/lib/roster';
import { DEFAULTS, shiftMax } from '../../src/lib/defaults';
import { freezeDate } from '../support/clock';

describe('roster rules', () => {
  const s = structuredClone(DEFAULTS);
  it('uses committee hours', () => {
    expect(shiftsForDate(s, '2026-11-22').map((x) => x.id)).toEqual(['am', 'pm']); // Sunday open
    expect(shiftsForDate(s, '2026-11-23')).toEqual([]); // Monday closed
    s.hours[1] = { open: true, shifts: [{ id: 'x', label: '11–3', start: '11:00', end: '15:00', volunteers: 2 }] };
    expect(shiftsForDate(s, '2026-11-23')[0].volunteers).toBe(2);
  });
  it('picks the current slot', () => {
    expect(currentSlot(s, '2026-11-22', 9 * 60)?.id).toBe('am');
    expect(currentSlot(s, '2026-11-22', 14 * 60)?.id).toBe('pm');
  });
});

describe('dropping a shift', () => {
  const s = structuredClone(DEFAULTS);
  freezeDate('2027-01-05T00:00:00Z');

  it('blocks late drops', () => {
    // 10:30am on Tuesday 5 January in Adelaide. Drops need 3 days' notice.
    expect(canDrop(s, '2027-01-08')).toEqual({ ok: true });
    for (const date of ['2027-01-07', '2027-01-05']) {
      expect(canDrop(s, date)).toMatchObject({ ok: false, reason: expect.stringContaining('3 or more days ahead') });
    }
    expect(canDrop(s, '2027-01-04')).toEqual({ ok: false, reason: 'That shift has passed.' });
  });
});

describe('optional extra places', () => {
  const base = { id: 'am', label: '10–1', start: '10:00', end: '13:00' };
  it('defaults to the number needed', () => {
    expect(shiftMax({ ...base, volunteers: 1 })).toBe(1);
  });
  it('allows extra places', () => {
    expect(shiftMax({ ...base, volunteers: 1, max: 2 })).toBe(2);
  });
  it('is never fewer than the number needed', () => {
    expect(shiftMax({ ...base, volunteers: 3, max: 1 })).toBe(3);
  });
});
