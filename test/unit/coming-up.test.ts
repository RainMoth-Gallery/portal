import { describe, it, expect } from 'vitest';
import { comingUp } from '../../src/lib/comingup';

describe('coming up', () => {
  const rows = {
    closures: [{ id: 1, date_from: '2026-12-28', date_to: '2027-01-01', reason: 'Summer break', show_banner: 1 }],
    notes: [{ id: 1, date_from: '2027-01-17', date_to: '2027-01-17', text: 'Pageant in town' }, { id: 2, date_from: '2026-12-01', date_to: '2026-12-02', text: 'Gone' }],
    shifts: [{ id: 3, date: '2027-01-01', start: '15:00', end: '16:00', label: 'Bus group', volunteers: 2, max: null, note: null, public: 0, people: 1 }],
    workshops: [{ id: 4, title: 'Watercolour', date: '2027-01-17', start_time: '13:00', end_time: null, places: 10, booked: 3 }],
    events: [{ title: 'Exhibition opening night', date: '2027-01-17', startTime: '18:00', endTime: '20:00', type: 'Exhibition opening' }],
  };
  const list = comingUp(rows, '2026-12-29');

  it('lists soonest first, keeps what is under way and drops what has finished', () => {
    expect(list.map((x) => x.title)).toEqual(['Summer break', 'Bus group', 'Watercolour', 'Exhibition opening night', 'Pageant in town']);
  });
  it('describes shifts and workshops', () => {
    expect(list[1].detail).toContain('1 of 2 volunteers');
    expect(list[1].detail).toContain('not on the roster: gallery closed');
    expect(list[2].detail).toContain('3 of 10 booked');
  });
  it('includes website events', () => {
    expect(list[3]).toMatchObject({ kind: 'event', from: '2027-01-17', start: '18:00' });
    expect(list[3].detail).toContain('Exhibition opening');
  });
});
