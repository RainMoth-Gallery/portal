import { describe, it, expect } from 'vitest';
import { testPortal, sent } from '../support/portal';
import type { Answers } from '../../src/lib/addflow';
import { freezeDate } from '../support/clock';

freezeDate('2027-01-05T00:00:00Z');

const event: Answers = { kind: 'event', name: 'Clay day', date: '2027-02-06', start: '10:00', end: '12:00', type: 'Workshop', about: 'Make a pot.', photo: 'none', price: '40', book: 'yes', places: '8', kids: 'yes', vol: 'yes', from: '09:30', to: '12:30', count: '2', who: '2', nonote: '1', notify: 'yes' };
const add = (a: Record<string, string>, token = 'token-1') => ({ ...a, token });

describe('saving a full event', () => {
  it('publishes the page, makes bookings and a shift, and links them', async () => {
    const t = await testPortal();
    const r = sent(await t.committee.post('/committee/add', add(event as Record<string, string>)));
    expect(r.msg).toContain('Clay day added');
    expect(r.msg).not.toContain('Not on the website');
    const [entry] = t.rows('SELECT * FROM calendar_entries');
    expect(t.rows('SELECT * FROM workshops')).toMatchObject([{ id: entry.workshop_id, title: 'Clay day', places: 8, price_cents: 4000, children: 1 }]);
    expect(t.rows('SELECT * FROM extra_shifts')).toMatchObject([{ id: entry.shift_id, label: 'Clay day', start: '09:30', end: '12:30', public: 0 }]);
    expect(t.rows('SELECT * FROM website_changes')).toMatchObject([{ id: entry.change_id, status: 'published' }]);
    const [path] = Object.keys(t.github.files);
    expect(path).toBe(`src/content/events/2027-02-06-clay-day-${entry.change_id}.md`);
    expect(t.github.files[path]).toContain('price: "$40"');
    expect(t.emails.map((e) => e.to)).toContain('val@example.org');

    const html = await (await t.committee.get('/committee/roster?view=list')).text();
    expect(html.match(/class="list-title">Clay day</g)).toHaveLength(1);
    expect(html).toContain('0 of 8 booked');
    expect(html).not.toContain('Not on the website yet');
  });

  it('saves once when Save arrives twice', async () => {
    const t = await testPortal();
    await t.committee.post('/committee/add', add(event as Record<string, string>));
    const again = sent(await t.committee.post('/committee/add', add(event as Record<string, string>)));
    expect(again.msg).toContain('already added');
    expect(t.rows('SELECT * FROM calendar_entries')).toHaveLength(1);
    expect(t.rows('SELECT * FROM workshops')).toHaveLength(1);
    expect(t.rows('SELECT * FROM extra_shifts')).toHaveLength(1);
    expect(t.github.saves).toBe(1);
  });

  it('keeps everything else when the website can’t be reached, then publishes on “Try again”', async () => {
    const t = await testPortal();
    t.github.down = true;
    const r = sent(await t.committee.post('/committee/add', add(event as Record<string, string>)));
    expect(r.msg).toContain('Not on the website yet');
    expect(t.rows('SELECT * FROM workshops')).toHaveLength(1);
    expect(t.rows('SELECT * FROM extra_shifts')).toHaveLength(1);
    let html = await (await t.committee.get('/committee/roster?view=list')).text();
    expect(html).toContain('Not on the website yet');
    expect(html).toContain('Put on website');

    t.github.down = false;
    const [entry] = t.rows('SELECT * FROM calendar_entries');
    expect(sent(await t.committee.post(`/committee/entry/event/${entry.id}/publish`)).msg).toBe('Clay day is on the website.');
    await t.committee.post(`/committee/entry/event/${entry.id}/publish`);
    expect(t.github.saves).toBe(1);
    expect(Object.keys(t.github.files)).toHaveLength(1);
    html = await (await t.committee.get('/committee/roster?view=list')).text();
    expect(html).not.toContain('Put on website');
  });

  it('never publishes twice when the save worked but the answer was lost', async () => {
    const t = await testPortal();
    t.github.loseReply = true;
    const photo = new Uint8Array(200);
    photo.set([0xff, 0xd8, 0xff]);
    t.uploads.set('website/add-abc.jpg', photo);
    const r = sent(await t.committee.post('/committee/add', add({ ...event, photo: 'website/add-abc.jpg' } as Record<string, string>)));
    expect(r.msg).toContain('Not on the website yet');
    const [entry] = t.rows('SELECT * FROM calendar_entries');
    await t.committee.post(`/committee/entry/event/${entry.id}/publish`);
    expect(t.github.saves).toBe(1);
    expect(Object.keys(t.github.files).filter((p) => p.endsWith('.md'))).toHaveLength(1);
    expect(t.rows('SELECT status, image_path FROM website_changes')).toMatchObject([{ status: 'published', image_path: expect.stringContaining('public/images/uploads/events/') }]);
  });

  it('is for the committee only', async () => {
    const t = await testPortal();
    await t.as(4).post('/committee/add', add(event as Record<string, string>));
    await t.as(2).post('/committee/add', add(event as Record<string, string>, 'token-2'));
    expect(t.rows('SELECT * FROM calendar_entries')).toHaveLength(0);
    expect(Object.keys(t.github.files)).toHaveLength(0);
  });
});
