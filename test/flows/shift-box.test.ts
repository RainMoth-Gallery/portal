import { describe, it, expect } from 'vitest';
import { testPortal, sent, committeeCanOnlyLook } from '../support/portal';
import { page, day, regular } from '../support/calendar';
import { freezeDate } from '../support/clock';

freezeDate('2027-01-05T00:00:00Z');

describe('the shift box', () => {
  const at = { date: '2027-01-06', slot: 'am', month: '2027-01' };
  const to = (r: Response) => new URL(r.headers.get('location')!, 'http://localhost').searchParams;

  it('is just the shift, without the rest of the page', async () => {
    const t = await testPortal();
    const html = await (await t.committee.get('/committee/roster/shift?date=2027-01-06&slot=am&box=2027-01')).text();
    expect(html).toContain('Wednesday 6 January');
    expect(html).toContain('Nobody yet');
    expect(html).toContain('name="month" value="2027-01"');
    expect(html).not.toContain('<html');
    const full = await (await t.committee.get('/committee/roster/shift?date=2027-01-06&slot=am')).text();
    expect(full).toContain('<html');
    expect(full).not.toContain('name="month"');
  });

  it('goes back to the month it was opened from, and opens again if something is wrong', async () => {
    const t = await testPortal();
    const bad = await t.committee.post('/committee/roster/shift', { ...at, person_id: '' });
    expect(to(bad).get('shift')).toBe('am');
    expect(await page(t, new URL(bad.headers.get('location')!, 'http://localhost').search)).toContain('data-again="/committee/roster/shift?date=2027-01-06&amp;slot=am&amp;msg=');

    const good = await t.committee.post('/committee/roster/shift', { ...at, month: '2026-12', person_id: '2', tell: '1' });
    expect(sent(good)).toEqual({ path: '/committee/roster', msg: 'Val Volunteer is on. They have been emailed.' });
    expect([to(good).get('month'), to(good).get('day'), to(good).get('shift')]).toEqual(['2026-12', '2027-01-06', null]);

    const [row] = t.rows('SELECT id FROM shift_signups');
    const swap = await t.committee.post(`/committee/roster/signup/${row.id}/replace`, { ...at, person_id: '3', tell: '1' });
    expect(sent(swap)).toEqual({ path: '/committee/roster', msg: 'Vic Volunteer is on instead of Val Volunteer. Both have been emailed.' });
    expect(sent(await t.committee.post(`/committee/roster/signup/${row.id}/remove`, at)).msg).toBe('Vic Volunteer is off this shift.');
    expect(t.rows('SELECT * FROM shift_signups')).toHaveLength(0);
  });

  it('swaps a regular volunteer on one later date', async () => {
    const t = await testPortal();
    regular(t);
    t.sqlite.exec('UPDATE people SET email = NULL WHERE id = 2');
    const later = { date: '2027-06-12', month: '2027-06', tell: '1' };
    expect(sent(await t.committee.post('/committee/roster/regular/2/replace', { ...later, person_id: '2' })).msg).toContain('already on');
    const swap = sent(await t.committee.post('/committee/roster/regular/2/replace', { ...later, person_id: '3' }));
    expect(swap.msg).toBe('Vic Volunteer is on instead of Val Volunteer. Please tell Val Volunteer: no email address.');
    const html = await page(t, '?month=2027-06');
    expect(day(html, 'Saturday 12 June')).toContain('Vic');
    expect(day(html, 'Saturday 12 June')).not.toContain('Val');
    expect(day(html, 'Saturday 19 June')).toContain('Val');
  });

  it('only changes things for people who can edit the roster', async () => {
    const t = await testPortal();
    committeeCanOnlyLook(t);
    await t.committee.post('/committee/roster/shift', { ...at, person_id: '2' });
    regular(t);
    await t.committee.post('/committee/roster/regular/2/replace', { date: '2027-06-12', person_id: '3' });
    expect(t.rows(`SELECT * FROM shift_signups WHERE source = 'coordinator'`)).toHaveLength(0);
  });
});
