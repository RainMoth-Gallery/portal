import { describe, it, expect } from 'vitest';
import { testPortal, sent, type Portal } from '../support/portal';
import { page } from '../support/calendar';
import { freezeDate } from '../support/clock';

// Tuesday 5 January 2027.
freezeDate('2027-01-05T00:00:00Z');

describe('the list', () => {
  const list = '?view=list';
  const extras = (t: Portal) => t.sqlite.exec(`INSERT INTO closures (id, date_from, date_to, reason) VALUES (1, '2027-01-03', '2027-01-06', 'Painting');
    INSERT INTO day_notes (date_from, date_to, text) VALUES ('2027-10-05', '2027-10-05', 'Annual general meeting');
    INSERT INTO extra_shifts (id, date, start, "end", label, volunteers, max) VALUES (1, '2027-01-19', '10:00', '12:00', 'Bus group', 2, 2)`);

  it('shows everything coming up under its month, and what still needs someone', async () => {
    const t = await testPortal();
    extras(t);
    const html = await page(t, list);
    expect([...html.matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1])).toEqual(['January 2027', 'October 2027']);
    for (const x of ['Painting', 'Bus group', 'Annual general meeting']) expect(html).toContain(x);
    expect(html).toContain('/committee/roster/shift?date=2027-01-19&amp;slot=x1');
    t.sqlite.exec(`INSERT INTO shift_signups (date, slot, person_id) VALUES ('2027-01-19', 'x1', 2), ('2027-01-19', 'x1', 3)`);
    expect(await page(t, list)).not.toContain('Put someone on');
  });

  it('comes back to the list from the box and from an item', async () => {
    const t = await testPortal();
    extras(t);
    const on = await t.committee.post('/committee/roster/shift', { date: '2027-01-19', slot: 'x1', month: 'list', person_id: '2' });
    expect(on.headers.get('location')).toContain('/committee/roster?view=list');
    const bad = await t.committee.post('/committee/roster/shift', { date: '2027-01-19', slot: 'x1', month: 'list', person_id: '2' });
    expect(await (await t.committee.get(bad.headers.get('location')!)).text()).toContain('data-again="/committee/roster/shift?date=2027-01-19');

    const item = await (await t.committee.get('/committee/entry/closure/1?from=list')).text();
    expect(item).toContain('href="/committee/roster?view=list&amp;day=2027-01-03"');
    expect(await (await t.committee.get('/committee/entry/closure/1')).text()).toContain('href="/committee/roster?month=2027-01&amp;day=2027-01-03"');
    const gone = await t.committee.post('/committee/entry/closure/1/remove', { from: 'list' });
    expect(gone.headers.get('location')).toContain('view=list');
    expect(t.rows('SELECT * FROM closures')).toHaveLength(0);
  });

  it('keeps the message when an old address is used', async () => {
    const t = await testPortal();
    expect(sent(await t.committee.get('/committee/roster/coming-up?msg=Saved'))).toEqual({ path: '/committee/roster', msg: 'Saved' });
  });

  it('has nothing to change for someone who can only look', async () => {
    const t = await testPortal();
    extras(t);
    t.sqlite.exec(`INSERT INTO settings (key, value) VALUES ('roles', '{"committee":["committee.view"]}')`);
    const html = await page(t, list);
    expect(html).toContain('Bus group');
    for (const x of ['/committee/add', 'Put someone on', 'close-today']) expect(html).not.toContain(x);
  });
});
