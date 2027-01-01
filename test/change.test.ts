import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { testPortal, sent } from './portal';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2027-01-05T00:00:00Z')); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const full = { kind: 'event', name: 'Clay day', date: '2027-02-06', start: '10:00', end: '12:00', type: 'Workshop', about: 'Make a pot.', photo: 'none', price: '40', book: 'yes', places: '8', kids: 'no', vol: 'yes', from: '09:30', to: '12:30', count: '2', who: '2', nonote: '1', notify: 'no', token: 'token-1' };

/** A full event with one person on the shift and two bookings, one paid and one with an email. */
async function withEvent() {
  const t = await testPortal();
  await t.committee.post('/committee/add', full);
  const [entry] = t.rows('SELECT * FROM calendar_entries');
  t.sqlite.exec(`INSERT INTO workshop_bookings (workshop_id, name, email, paid) VALUES (${entry.workshop_id}, 'Bea Booker', 'bea@example.org', 1);
    INSERT INTO workshop_bookings (workshop_id, name, phone) VALUES (${entry.workshop_id}, 'Pat Phone', '0400 000 000')`);
  t.emails.length = 0;
  const path = Object.keys(t.github.files)[0];
  return { ...t, entry, path, here: `/committee/entry/event/${entry.id}` };
}

describe('changing a full event', () => {
  it('moves every piece to the new date and emails the people affected', async () => {
    const t = await withEvent();
    const r = sent(await t.committee.post(`${t.here}/change/date`, { date: '2027-02-13', notify: '1' }));
    expect(r.msg).toBe('Saved. No email for: Pat Phone.');
    expect(t.rows('SELECT date FROM calendar_entries')).toEqual([{ date: '2027-02-13' }]);
    expect(t.rows('SELECT date FROM workshops')).toEqual([{ date: '2027-02-13' }]);
    expect(t.rows('SELECT date FROM extra_shifts')).toEqual([{ date: '2027-02-13' }]);
    expect(t.rows('SELECT date, person_id FROM shift_signups')).toEqual([{ date: '2027-02-13', person_id: 2 }]);
    expect(t.github.files[t.path]).toContain('date: 2027-02-13');
    expect(Object.keys(t.github.files)).toHaveLength(1);
    expect(t.emails.map((e) => e.to).sort()).toEqual(['bea@example.org', 'val@example.org']);
  });

  it('changes only what was asked, keeping what others changed on the website', async () => {
    const t = await withEvent();
    t.github.edit(t.path, t.github.files[t.path].replace('Make a pot.', 'Changed in Pages CMS.'));
    await t.committee.post(`${t.here}/change/price`, { price: '0' });
    expect(t.github.files[t.path]).toContain('price: "Free"');
    expect(t.github.files[t.path]).toContain('Changed in Pages CMS.');
    expect(t.rows('SELECT price_cents FROM workshops')).toEqual([{ price_cents: 0 }]);
    expect(t.emails).toEqual([]);
  });

  it('offers to try again when the website can’t be reached, and saves once', async () => {
    const t = await withEvent();
    t.github.down = true;
    const r = sent(await t.committee.post(`${t.here}/change/name`, { name: 'Pottery day' }));
    expect(r.msg).toContain('Not on the website yet');
    expect(t.rows('SELECT title FROM workshops')).toEqual([{ title: 'Pottery day' }]);
    t.github.down = false;
    await t.committee.post(`${t.here}/publish`);
    await t.committee.post(`${t.here}/publish`);
    expect(t.github.files[t.path]).toContain('title: "Pottery day"');
    expect(t.github.saves).toBe(2);
  });

  it('keeps what was typed when something is wrong', async () => {
    const t = await withEvent();
    const r = await t.committee.post(`${t.here}/change/time`, { start: '14:00', end: '13:00' });
    expect(r.status).toBe(400);
    const html = await r.text();
    expect(html).toContain('value="14:00"');
    expect(html).toContain('The finish must be after the start.');
  });
});

describe('removing a full event', () => {
  it('takes every piece away, emails people, and keeps the bookings', async () => {
    const t = await withEvent();
    const r = sent(await t.committee.post(`${t.here}/remove`));
    expect(r.path).toBe(`/committee/entry/workshop/${t.entry.workshop_id}/bookings`);
    expect(r.msg).toContain('Ring: Pat Phone.');
    expect(r.msg).toContain('Refund: Bea Booker.');
    expect(t.rows('SELECT * FROM calendar_entries')).toEqual([]);
    expect(t.rows('SELECT * FROM extra_shifts')).toEqual([]);
    expect(t.rows('SELECT * FROM shift_signups')).toEqual([]);
    expect(t.rows('SELECT * FROM workshop_bookings')).toHaveLength(2);
    expect(t.rows('SELECT cancelled_at FROM workshops')[0].cancelled_at).toBeTruthy();
    expect(t.github.files).toEqual({});
    expect(t.emails.map((e) => e.to).sort()).toEqual(['bea@example.org', 'val@example.org']);
    const list = await (await t.committee.get('/committee/roster?view=list')).text();
    expect(list).not.toContain('Clay day</b>');
    expect((await t.committee.get(r.path)).status).toBe(200);
  });

  it('says who will be emailed before anything is removed', async () => {
    const t = await withEvent();
    const html = await (await t.committee.get(t.here)).text();
    expect(html).toContain('1 on the shift will be emailed. 2 booked, 1 paid. 1 booked will be emailed. The event comes off the website.');
    expect(t.emails).toEqual([]);
  });

  it('remembers to take it off the website if the website can’t be reached', async () => {
    const t = await withEvent();
    t.github.down = true;
    expect(sent(await t.committee.post(`${t.here}/remove`)).msg).toContain('Still on the website');
    expect(t.rows('SELECT * FROM extra_shifts')).toEqual([]);
    t.github.down = false;
    let list = await (await t.committee.get('/committee/roster?view=list')).text();
    expect(list).toContain('Take off website');
    expect(list.match(/class="list-title">Clay day</g)).toHaveLength(1);
    expect(sent(await t.committee.post(`${t.here}/publish`)).msg).toBe('Clay day is off the website.');
    expect(t.github.files).toEqual({});
    expect(t.rows('SELECT * FROM calendar_entries')).toEqual([]);
  });

  it('never publishes an event removed before it got there', async () => {
    const t = await testPortal();
    t.github.down = true;
    await t.committee.post('/committee/add', { ...full, book: 'no', vol: 'no' });
    // Nothing was ever sent, so there is nothing to take off.
    t.sqlite.exec('UPDATE website_changes SET path = NULL');
    const [entry] = t.rows('SELECT * FROM calendar_entries');
    t.github.down = false;
    await t.committee.post(`/committee/entry/event/${entry.id}/remove`);
    expect(t.rows('SELECT * FROM calendar_entries')).toEqual([]);
    expect(t.rows('SELECT * FROM website_changes')).toEqual([]);
    expect(t.github.saves).toBe(0);
  });

  it('opens the entry from any of its pieces', async () => {
    const t = await withEvent();
    for (const piece of [`shift/${t.entry.shift_id}`, `workshop/${t.entry.workshop_id}`]) {
      expect(sent(await t.committee.get(`/committee/entry/${piece}`)).path).toBe(t.here);
    }
  });
});

describe('things added before entries existed', () => {
  async function old() {
    const t = await testPortal();
    t.sqlite.exec(`INSERT INTO closures (id, date_from, date_to, reason, show_banner) VALUES (1, '2027-01-20', '2027-01-20', 'Painting', 1);
      INSERT INTO day_notes (id, date_from, date_to, text) VALUES (1, '2027-01-01', '2027-01-30', 'School holidays');
      INSERT INTO extra_shifts (id, date, start, "end", label, volunteers, max, public) VALUES (1, '2027-01-21', '17:00', '19:00', 'Late night', 2, 3, 0);
      INSERT INTO shift_signups (date, slot, person_id) VALUES ('2027-01-21', 'x1', 2), ('2027-01-22', 'am', 3);
      INSERT INTO workshops (id, title, date, start_time, end_time, places, price_cents) VALUES (1, 'Watercolour', '2027-01-23', '10:00', '12:00', 10, 3000)`);
    return t;
  }

  it('opens and changes each one without converting it', async () => {
    const t = await old();
    for (const piece of ['closure/1', 'note/1', 'shift/1', 'workshop/1']) {
      expect((await t.committee.get(`/committee/entry/${piece}`)).status).toBe(200);
      expect((await t.committee.get(`/committee/entry/${piece}/change`)).status).toBe(200);
    }
    // Already under way: it keeps its first day.
    await t.committee.post('/committee/entry/note/1/change/date', { date: '2027-01-01', last: '2027-02-02' });
    await t.committee.post('/committee/entry/closure/1/change/date', { date: '2027-01-22', last: '2027-01-22', notify: '1' });
    await t.committee.post('/committee/entry/shift/1/change/shift', { from: '18:00', to: '20:00', notify: '1' });
    await t.committee.post('/committee/entry/workshop/1/change/places', { places: '12' });
    expect(t.rows('SELECT date_to FROM day_notes')).toEqual([{ date_to: '2027-02-02' }]);
    expect(t.rows('SELECT date_from, reason, show_banner FROM closures')).toEqual([{ date_from: '2027-01-22', reason: 'Painting', show_banner: 1 }]);
    expect(t.rows('SELECT start, "end", volunteers, max, public FROM extra_shifts')).toEqual([{ start: '18:00', end: '20:00', volunteers: 2, max: 3, public: 0 }]);
    expect(t.rows('SELECT places, price_cents, start_time FROM workshops')).toEqual([{ places: 12, price_cents: 3000, start_time: '10:00' }]);
    expect(t.emails.map((e) => e.to).sort()).toEqual(['val@example.org', 'vic@example.org']);
    expect(t.rows('SELECT * FROM calendar_entries')).toEqual([]);
  });

  it('removes each one', async () => {
    const t = await old();
    for (const piece of ['closure/1', 'note/1', 'shift/1', 'workshop/1']) await t.committee.post(`/committee/entry/${piece}/remove`);
    expect(t.rows('SELECT * FROM closures')).toEqual([]);
    expect(t.rows('SELECT * FROM day_notes')).toEqual([]);
    expect(t.rows('SELECT * FROM extra_shifts')).toEqual([]);
    expect(t.rows('SELECT slot FROM shift_signups')).toEqual([{ slot: 'am' }]);
    expect(t.emails.map((e) => e.to)).toEqual(['val@example.org']);
  });

  it('can close today, book someone in and mark them here', async () => {
    const t = await old();
    await t.committee.post('/committee/entry/close-today', { reason: 'Heat' });
    expect(t.rows("SELECT date_from, date_to, show_banner FROM closures WHERE reason = 'Heat'")).toEqual([{ date_from: '2027-01-05', date_to: '2027-01-05', show_banner: 1 }]);
    await t.committee.post('/committee/entry/workshop/1/bookings', { name: 'Walk In', paid: '1' });
    const [b] = t.rows('SELECT id, paid FROM workshop_bookings');
    await t.committee.post(`/committee/entry/booking/${b.id}/here`);
    expect(t.rows('SELECT name, paid, attended FROM workshop_bookings')).toEqual([{ name: 'Walk In', paid: 1, attended: 1 }]);
    await t.committee.post(`/committee/entry/booking/${b.id}/remove`);
    expect(t.rows('SELECT * FROM workshop_bookings')).toEqual([]);
  });

  it('is changed only by those who run the roster', async () => {
    const t = await old();
    await t.as(2).post('/committee/entry/shift/1/remove');
    await t.as(4).post('/committee/entry/close-today', { reason: 'x' });
    expect(t.rows('SELECT * FROM extra_shifts')).toHaveLength(1);
    expect(t.rows('SELECT * FROM closures')).toHaveLength(1);
  });

  it('keeps the old tab addresses working and leaves website editors their pages', async () => {
    const t = await old();
    for (const p of ['coming-up', 'closures', 'one-off', 'whats-on']) expect((await t.committee.get(`/committee/roster/${p}`)).headers.get('location')).toBe('/committee/roster?view=list');
    expect((await t.as(4).get('/website')).status).toBe(200);
  });
});
