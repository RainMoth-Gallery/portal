import { describe, it, expect } from 'vitest';
import { testPortal, sent, committeeCanOnlyLook } from '../support/portal';
import { page, day, regular } from '../support/calendar';
import { freezeDate } from '../support/clock';

// Tuesday 5 January 2027. Volunteers can sign up until Tuesday 16 February.
freezeDate('2027-01-05T00:00:00Z');

describe('the month calendar', () => {
  it('shows who is on, what needs someone, and what has been added', async () => {
    const t = await testPortal();
    t.sqlite.exec(`INSERT INTO shift_signups (date, slot, person_id, source) VALUES ('2027-01-06', 'am', 2, 'self');
      INSERT INTO closures (date_from, date_to, reason) VALUES ('2027-01-08', '2027-01-09', 'Painting');
      INSERT INTO day_notes (date_from, date_to, text) VALUES ('2027-01-12', '2027-01-12', 'Committee meeting');
      INSERT INTO workshops (title, date, start_time, end_time, places) VALUES ('Clay day', '2027-01-16', '10:00', '12:00', 8)`);
    const html = await page(t);
    const wed = day(html, 'Wednesday 6 January');
    expect(wed).toContain('<b>Val</b>');
    expect(wed).toContain('Nobody yet');
    expect(wed).toContain('/committee/add?date=2027-01-06');
    for (const d of ['Friday 8 January', 'Saturday 9 January']) {
      expect(day(html, d)).toContain('Painting');
      expect(day(html, d)).not.toContain('Nobody yet');
    }
    expect(day(html, 'Tuesday 12 January')).toContain('Committee meeting');
    expect(day(html, 'Saturday 16 January')).toContain('Clay day');
  });

  it('shows regular shifts all year without booking them, and only marks the sign-up weeks as needing someone', async () => {
    const t = await testPortal();
    regular(t);
    const html = await page(t, '?month=2027-06');
    const sat = day(html, 'Saturday 12 June');
    expect(sat).toContain('<b>Val</b>');
    expect(sat).toContain('cal-item later');
    expect(html).not.toContain('cal-item open');
    expect(t.rows(`SELECT MAX(date) AS d FROM shift_signups`)).toEqual([{ d: '2027-02-13' }]);
    expect(await page(t, '?month=2027-02')).toContain('cal-item open');
  });

  it('leaves out time away', async () => {
    const t = await testPortal();
    regular(t);
    t.sqlite.exec(`INSERT INTO time_away (person_id, date_from, date_to) VALUES (2, '2027-06-10', '2027-06-14')`);
    const html = await page(t, '?month=2027-06');
    expect(day(html, 'Saturday 12 June')).not.toContain('Val');
    expect(day(html, 'Saturday 19 June')).toContain('Val');
  });

  it('opens this month when the address is wrong or too far away', async () => {
    const t = await testPortal();
    for (const q of ['?month=2029-01', '?month=zzz', '?month=2027-01&day=2027-09-09']) expect(await page(t, q)).toContain('aria-label="Wednesday 6 January"');
  });

  it('has nothing to add or change for someone who can only look', async () => {
    const t = await testPortal();
    committeeCanOnlyLook(t);
    const html = await page(t);
    expect(html).not.toContain('/committee/add');
    expect(html).toContain('cal-item');
    expect(html).not.toContain('/committee/roster/shift');
  });
});

describe('a regular shift further ahead', () => {
  const url = '/committee/roster/shift?date=2027-06-12&slot=am';
  it('keeps the place, and can be taken off for one date', async () => {
    const t = await testPortal();
    regular(t);
    expect(await (await t.committee.get(url)).text()).toContain('/committee/roster/regular/2/skip');
    const full = sent(await t.committee.post('/committee/roster/shift', { date: '2027-06-12', slot: 'am', person_id: '3' }));
    expect(full.msg).toContain('full');

    const off = sent(await t.committee.post('/committee/roster/regular/2/skip', { date: '2027-06-12' }));
    expect(off.msg).toContain('Val Volunteer is off this shift');
    expect(t.emails.map((e) => e.to)).toEqual(['val@example.org']);
    const html = await page(t, '?month=2027-06');
    expect(day(html, 'Saturday 12 June')).not.toContain('Val');
    expect(day(html, 'Saturday 19 June')).toContain('Val');

    await t.committee.post('/committee/roster/shift', { date: '2027-06-12', slot: 'am', person_id: '3' });
    expect(day(await page(t, '?month=2027-06'), 'Saturday 12 June')).toContain('Vic');
    const again = sent(await t.committee.post('/committee/roster/regular/2/skip', { date: '2027-06-12' }));
    expect(again.msg).toContain('no longer');
  });
});
