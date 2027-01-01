import { describe, it, expect } from 'vitest';
import { testPortal, type Portal } from '../support/portal';
import { freezeDate } from '../support/clock';
import { app } from '../../src/index';

freezeDate('2027-01-05T00:00:00Z');

const ORIGIN = 'http://localhost';
const get = (t: Portal, path: string) => app.request(ORIGIN + path, {}, t.env);
const post = (t: Portal, path: string, fields: Record<string, string> = {}, origin = ORIGIN) =>
  app.request(ORIGIN + path, { method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) }, t.env);
const who = { count: '1', name1: 'Ada Example', email: 'Ada@example.org', phone: '0400 000 000' };

async function withWorkshop(extra = '', places = 3) {
  const t = await testPortal();
  t.sqlite.exec(`INSERT INTO workshops (id, title, date, start_time, end_time, places, price_cents, children) VALUES (1, 'Watercolour', '2027-02-13', '10:00', '13:00', ${places}, 3000, 0) ${extra}`);
  return t;
}
const bookings = (t: Portal) => t.rows('SELECT * FROM workshop_bookings ORDER BY id');
const cancelToken = (t: Portal) => bookings(t)[0].signup as string;

describe('signing up for a workshop', () => {
  it('is open to anyone, holds the places and emails both sides', async () => {
    const t = await withWorkshop();
    const html = await (await get(t, '/workshops/1')).text();
    expect(html).toContain('$30.00 each, paid at the gallery');
    expect(html).toContain('3 places left');
    const r = await post(t, '/workshops/1', { ...who, count: '2', name2: 'Bo Example' });
    expect(r.headers.get('location')).toBe('/workshops/1/booked?n=2');
    expect(bookings(t)).toMatchObject([{ name: 'Ada Example', email: 'ada@example.org', phone: '0400 000 000', paid: 0 }, { name: 'Bo Example' }]);
    expect(bookings(t)[0].signup).toBe(bookings(t)[1].signup);
    expect(t.emails.map((e) => e.to).sort()).toEqual(['ada@example.org', 'chris@example.org']);
    expect(await (await get(t, '/workshops/1/booked?n=2')).text()).toContain('$60.00');
  });

  it('never takes more places than there are', async () => {
    const t = await withWorkshop('', 2);
    await post(t, '/workshops/1', who);
    const r = await post(t, '/workshops/1', { count: '2', name1: 'Cy', name2: 'Di', email: 'cy@example.org', phone: '0400 111 111' });
    expect(r.status).toBe(400);
    expect(await r.text()).toContain('Only 1 place is left.');
    expect(bookings(t)).toHaveLength(1);
    await post(t, '/workshops/1', { ...who, name1: 'Ed', email: 'ed@example.org' });
    expect(await (await get(t, '/workshops/1')).text()).toContain('This workshop is full');
  });

  it('books once when the button is pressed twice', async () => {
    const t = await withWorkshop();
    await post(t, '/workshops/1', who);
    await post(t, '/workshops/1', who);
    expect(bookings(t)).toHaveLength(1);
    expect(t.emails).toHaveLength(2);
  });

  it('keeps what was typed when something is missing', async () => {
    const t = await withWorkshop();
    const html = await (await post(t, '/workshops/1', { ...who, email: 'nope' })).text();
    expect(html).toContain('Please check your email address.');
    expect(html).toContain('value="Ada Example"');
    expect(bookings(t)).toEqual([]);
  });

  it('asks for a parent or guardian, and photo consent, for children', async () => {
    const t = await withWorkshop();
    t.sqlite.exec('UPDATE workshops SET children = 1');
    expect(await (await post(t, '/workshops/1', who)).text()).toContain('parent or guardian’s name');
    await post(t, '/workshops/1', { ...who, guardian: 'Gail Example', photo1: '1' });
    expect(bookings(t)).toMatchObject([{ guardian: 'Gail Example', photo_consent: 1 }]);
  });

  it('is closed once started or cancelled', async () => {
    const t = await withWorkshop();
    t.sqlite.exec(`UPDATE workshops SET date = '2027-01-05', start_time = '00:00'`);
    await post(t, '/workshops/1', who);
    t.sqlite.exec(`UPDATE workshops SET date = '2027-02-13', cancelled_at = datetime('now')`);
    await post(t, '/workshops/1', who);
    expect(bookings(t)).toEqual([]);
    expect((await get(t, '/workshops/99')).status).toBe(404);
  });

  it('refuses forms sent from another site, robots and floods', async () => {
    const t = await withWorkshop('', 100);
    expect((await post(t, '/workshops/1', who, 'https://evil.example')).status).toBe(403);
    await post(t, '/workshops/1', { ...who, website_url_confirm: 'x' });
    expect(bookings(t)).toEqual([]);
    for (let i = 0; i < 7; i++) await post(t, '/workshops/1', { ...who, name1: `Person ${i}` });
    expect(bookings(t)).toHaveLength(5);
  });
});

describe('cancelling from the email', () => {
  it('frees the places only when the button is pressed', async () => {
    const t = await withWorkshop();
    await post(t, '/workshops/1', who);
    const link = `/workshops/cancel?t=${cancelToken(t)}`;
    t.emails.length = 0;
    expect(await (await get(t, link)).text()).toContain('Cancel my place');
    expect(bookings(t)).toHaveLength(1);
    await post(t, link);
    expect(bookings(t)).toEqual([]);
    expect(t.emails.map((e) => e.to)).toEqual(['chris@example.org']);
    expect(await (await get(t, link)).text()).toContain('Nothing to cancel');
  });

  it('leaves a paid booking for the gallery to sort out', async () => {
    const t = await withWorkshop();
    await post(t, '/workshops/1', who);
    const link = `/workshops/cancel?t=${cancelToken(t)}`;
    t.sqlite.exec('UPDATE workshop_bookings SET paid = 1');
    expect(await (await post(t, link)).text()).toContain('already paid');
    expect(bookings(t)).toHaveLength(1);
  });
});

describe('the committee', () => {
  it('can download the list', async () => {
    const t = await withWorkshop();
    await post(t, '/workshops/1', who);
    const page = await (await t.committee.get('/committee/entry/workshop/1/bookings')).text();
    expect(page).toContain('booked online');
    const csv = await t.committee.get('/committee/entry/workshop/1/bookings.csv');
    expect(csv.headers.get('content-disposition')).toContain('attachment');
    expect(await csv.text()).toContain('Ada Example,,0400 000 000,ada@example.org,no,no,no,yes');
    expect((await get(t, '/committee/entry/workshop/1/bookings.csv')).status).not.toBe(200);
  });

  it('gets “Book a place” on the website pointing at the sign-up page', async () => {
    const t = await testPortal();
    t.env.BASE_URL = 'https://portal.rainmoth.org';
    await t.committee.post('/committee/add', { kind: 'event', name: 'Clay day', date: '2027-02-06', start: '10:00', end: '12:00', type: 'Workshop', about: 'Make a pot.', photo: 'none', price: '40', book: 'yes', places: '8', kids: 'no', vol: 'no', token: 't1' });
    const [w] = t.rows('SELECT id FROM workshops');
    expect(Object.values(t.github.files)[0]).toContain(`bookingLink: "https://portal.rainmoth.org/workshops/${w.id}"`);
  });
});
