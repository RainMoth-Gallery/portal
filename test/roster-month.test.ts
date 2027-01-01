import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { testPortal, sent } from './portal';
import { monthChoices, monthWeeks } from '../src/lib/month';

// Tuesday 5 January 2027. Volunteers can sign up until Tuesday 16 February.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2027-01-05T00:00:00Z')); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

type Portal = Awaited<ReturnType<typeof testPortal>>;
const page = async (t: Portal, query = '', person = 1) => (await t.as(person).get(`/committee/roster${query}`)).text();
/** One day of the big calendar. */
const day = (html: string, label: string) => html.split(/<section class="cal-day/).find((x) => x.includes(`aria-label="${label}"`))?.split('</section>')[0] ?? '';
const regular = (t: Portal, person = 2) => t.sqlite.exec(`INSERT INTO regular_shifts (id, person_id, weekday, slot, every_weeks, anchor_date) VALUES (${person}, ${person}, 6, 'am', 1, '2027-01-02')`);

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
    t.sqlite.exec(`INSERT INTO settings (key, value) VALUES ('roles', '{"committee":["committee.view"]}') ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
    const html = await page(t);
    if (html.includes('/committee/add')) throw new Error('can still add');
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
    t.sqlite.exec(`INSERT INTO settings (key, value) VALUES ('roles', '{"committee":["committee.view"]}')`);
    await t.committee.post('/committee/roster/shift', { ...at, person_id: '2' });
    regular(t);
    await t.committee.post('/committee/roster/regular/2/replace', { date: '2027-06-12', person_id: '3' });
    expect(t.rows(`SELECT * FROM shift_signups WHERE source = 'coordinator'`)).toHaveLength(0);
  });
});

describe('the add box', () => {
  /** Answer the questions one after another, as the box does. Returns the questions asked and the last screen. */
  async function walk(t: Portal, start: Record<string, string>, answers: Record<string, string>[]) {
    let q = new URLSearchParams({ ...start, box: '2027-01' });
    const asked: string[] = [];
    let html = '';
    for (const a of [...answers, null]) {
      html = await (await t.committee.get(`/committee/add?${q}`)).text();
      expect(html).toContain('class="shift-body"');
      expect(html).not.toContain('<html');
      asked.push(/<h2[^>]*>([^<]*)/.exec(html)![1]);
      if (!a) break;
      q = new URLSearchParams([...html.matchAll(/type="hidden" name="(\w+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
      for (const [k, v] of Object.entries(a)) q.append(k, v);
      q.set('box', '2027-01');
    }
    return { asked, html, fields: Object.fromEntries([...html.matchAll(/type="hidden" name="(\w+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]])) };
  }

  it('adds a closed day', async () => {
    const t = await testPortal();
    const w = await walk(t, { date: '2027-01-20' }, [{ kind: 'closed' }, { name: 'Painting' }, { last: '2027-01-21' }, { banner: 'no' }, { notify: 'no' }]);
    expect(w.asked).toEqual(['What are you adding?', 'Why is the gallery closed?', 'Last day closed?', 'Show a banner on the website?', 'Email the volunteers on those days?', 'Painting']);
    const r = sent(await t.committee.post('/committee/add', w.fields));
    expect(r).toEqual({ path: '/committee/roster', msg: 'Closure added.' });
    expect(t.rows('SELECT date_from, date_to, reason, show_banner FROM closures')).toEqual([{ date_from: '2027-01-20', date_to: '2027-01-21', reason: 'Painting', show_banner: 0 }]);
    expect(t.emails).toHaveLength(0);
  });

  it('adds an extra shift with someone lined up', async () => {
    const t = await testPortal();
    const w = await walk(t, { kind: 'shift' }, [{ name: 'Bus group' }, { date: '2027-01-19' }, { start: '10:00', end: '12:00' }, { public: 'no' }, { count: '2' }, { who: '2' }, { nonote: '1' }, { notify: 'yes' }]);
    expect(w.asked).toHaveLength(9);
    expect(w.html).toContain('Val Volunteer, all other volunteers');
    await t.committee.post('/committee/add', w.fields);
    expect(t.rows('SELECT label, date, start, "end", volunteers, max, public FROM extra_shifts')).toEqual([{ label: 'Bus group', date: '2027-01-19', start: '10:00', end: '12:00', volunteers: 2, max: 2, public: 0 }]);
    expect(t.rows('SELECT person_id FROM shift_signups')).toEqual([{ person_id: 2 }]);
    expect(t.emails.map((e) => e.to).sort()).toEqual(['chris@example.org', 'val@example.org', 'vic@example.org']);
  });

  it('adds a note', async () => {
    const t = await testPortal();
    const w = await walk(t, { date: '2027-01-12' }, [{ kind: 'note' }, { name: 'Committee meeting' }, { start: '16:15', end: '17:15' }]);
    await t.committee.post('/committee/add', w.fields);
    expect(t.rows('SELECT text FROM day_notes')).toEqual([{ text: 'Committee meeting, 4:15pm – 5:15pm' }]);
  });

  it('says what to fix, and leaves an event’s own questions to the full page', async () => {
    const t = await testPortal();
    const late = await (await t.committee.get('/committee/add?box=1&kind=note&name=Tea&date=2027-01-12&start=16:00&end=15:00')).text();
    expect(late).toContain('The finish must be after the start.');
    expect(late).toContain('value="16:00"');
    const r = await t.committee.get('/committee/add?box=1&kind=event&name=Talk&date=2027-01-12&start=10:00&end=11:00');
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).not.toContain('box');
    expect(await (await t.committee.get(r.headers.get('location')!)).text()).toContain('What kind?');
  });
});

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
