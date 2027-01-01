import { describe, it, expect } from 'vitest';
import { nextStep, outsideHours, priceCents, priceText, problem, steps, type Answers } from '../../src/lib/addflow';

const event: Answers = { kind: 'event', name: 'Clay day', date: '2027-02-06', start: '10:00', end: '12:00', type: 'Workshop', about: 'Make a pot.', photo: 'none', price: '40', book: 'yes', places: '8', kids: 'yes', vol: 'yes', from: '09:30', to: '12:30', count: '2', who: '2', nonote: '1', notify: 'yes' };

describe('add to calendar', () => {
  const day = { open: true, shifts: [{ id: 'd', label: 'Day', start: '10:00', end: '14:30', volunteers: 1 }] };
  const bus: Answers = { kind: 'shift', name: 'Bus of 30', date: '2027-01-13', start: '15:00', end: '16:00', public: 'no' };

  it('suggests a shift that joins onto closing', () => {
    expect(outsideHours(day, '2027-01-13', '15:00', '16:00')).toEqual({ outside: 'The gallery closes at 2:30pm.', from: '14:30', to: '16:30' });
    expect(outsideHours(day, '2027-01-13', '09:00', '10:30')).toEqual({ outside: 'The gallery opens at 10am.', from: '09:00', to: '10:00' });
    expect(outsideHours(day, '2027-01-13', '09:00', '15:00')).toMatchObject({ from: '09:00', to: '15:30' });
    expect(outsideHours(day, '2027-01-13', '11:00', '12:00').outside).toBeNull();
    expect(outsideHours({ open: false, shifts: [] }, '2027-01-10', '14:00', '16:00')).toEqual({ outside: 'The gallery is not open on Sundays.', from: '14:00', to: '16:00' });
  });
  it('asks one thing at a time about a closed day', () => {
    const a: Answers = { kind: 'closed', name: 'Heat', date: '2027-01-13' };
    expect(steps(a)).toEqual(['kind', 'name', 'date', 'last', 'banner', 'email', 'check']);
    expect(nextStep({ ...a, last: '2027-01-14', banner: 'no' })).toBe('email');
  });
  it('asks how many, who and a note for an extra shift', () => {
    expect(nextStep(bus)).toBe('count');
    expect(nextStep({ ...bus, count: '2', who: 'none' })).toBe('note');
    expect(nextStep({ ...bus, count: '2', who: 'none', nonote: '1', notify: 'yes' })).toBe('check');
  });
  it('asks when volunteers are needed for an event only if they are', () => {
    const talk: Answers = { ...bus, kind: 'event', type: 'Workshop', about: 'x', photo: 'none', price: '0', book: 'no' };
    expect(nextStep(talk)).toBe('vol');
    expect(nextStep({ ...talk, vol: 'no' })).toBe('check');
    expect(nextStep({ ...talk, vol: 'yes' })).toBe('hours');
    expect(problem({ ...talk, vol: 'yes', from: '16:00', to: '15:00' }, '2026-12-29')?.step).toBe('hours');
  });
  it('keeps a note with no set time short', () => {
    const a: Answers = { kind: 'note', name: 'Pageant', date: '2027-01-13', notime: '1' };
    expect(nextStep(a)).toBe('last');
    expect(nextStep({ ...a, last: '2027-01-15' })).toBe('check');
    expect(problem({ ...a, last: '2027-06-01' }, '2026-12-29')?.step).toBe('last');
    // Only a note can have no set time.
    expect(nextStep({ kind: 'shift', name: 'Bus', date: '2027-01-13', notime: '1' })).toBe('time');
  });
  it('sends bad answers back to their question', () => {
    expect(problem({ ...bus, date: '2026-01-01' }, '2026-12-29')?.step).toBe('date');
    expect(problem({ ...bus, end: '14:00' }, '2026-12-29')?.step).toBe('time');
    expect(problem(bus, '2026-12-29')).toBeNull();
  });
});

describe('full event questions', () => {
  it('asks type, description, photo, price and bookings, then about volunteers', () => {
    const a: Answers = { kind: 'event', name: 'Clay day', date: '2027-02-06', start: '10:00', end: '12:00' };
    expect(steps(a)).toEqual(['kind', 'name', 'date', 'time', 'type', 'about', 'photo', 'price', 'book', 'vol', 'check']);
    expect(steps({ ...a, book: 'yes' })).toContain('places');
    expect(nextStep(a)).toBe('type');
    expect(nextStep(event)).toBe('check');
  });
  it('writes the price once, as the website shows it', () => {
    expect(priceText(priceCents('40')!)).toBe('$40');
    expect(priceText(priceCents('12.5')!)).toBe('$12.50');
    expect(priceText(priceCents('0')!)).toBe('Free');
    expect(priceCents('-1')).toBeNull();
    expect(problem({ ...event, price: 'ten' }, '2027-01-05')?.step).toBe('price');
  });
  it('only takes its own uploads as a photo', () => {
    expect(problem({ ...event, photo: 'receipts/1.jpg' }, '2027-01-05')?.step).toBe('photo');
  });
});
