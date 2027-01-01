import { describe, it, expect } from 'vitest';
import { testPortal, sent } from '../support/portal';
import type { Answers } from '../../src/lib/addflow';
import { freezeDate } from '../support/clock';

freezeDate('2027-01-05T00:00:00Z');

const event: Record<string, string> = { kind: 'event', name: 'Art talk', date: '2027-02-06', start: '10:00', end: '12:00', type: 'Artist talk', about: 'A talk.', photo: 'none', price: 'Gold coin donation', book: 'other', link: 'https://example.org/book', vol: 'no', token: 'token-1' } satisfies Answers & { token: string };
const page = async (r: Promise<Response>) => (await r).text();
const file = (t: Awaited<ReturnType<typeof testPortal>>) => Object.values(t.github.files)[0];

describe('website changes, from the roster', () => {
  it('is reached from the calendar and list by the committee, with no tab', async () => {
    const t = await testPortal();
    for (const view of ['', '?view=list']) {
      const html = await page(t.committee.get(`/committee/roster${view}`) as Promise<Response>);
      expect(html).toContain('href="/website">Website changes</a>');
      expect(html).not.toContain('>Website</a>');
    }
  });

  it('is not for website editors or volunteers any more', async () => {
    const t = await testPortal();
    for (const person of [2, 4]) {
      expect(sent(await t.as(person).get('/website')).path).toBe('/');
      expect(await page(t.as(person).get('/more') as Promise<Response>)).not.toContain('Update the website');
    }
  });

  it('sends the old pages to where that job is now', async () => {
    const t = await testPortal();
    expect(sent(await t.committee.get('/website/add')).path).toBe('/committee/add');
    expect(sent(await t.committee.get('/website/events')).path).toBe('/committee/roster');
  });

  it('lists what was changed, and can undo it', async () => {
    const t = await testPortal();
    await t.committee.post('/committee/add', event);
    expect(await page(t.committee.get('/website') as Promise<Response>)).toContain('Art talk');
    const [w] = t.rows('SELECT id FROM website_changes');
    await t.committee.post(`/website/change/${w.id}/undo`);
    expect(Object.keys(t.github.files)).toHaveLength(0);
  });
});

describe('gold coin and booking elsewhere', () => {
  it('puts both on the website', async () => {
    const t = await testPortal();
    await t.committee.post('/committee/add', event);
    expect(file(t)).toContain('price: "Gold coin donation"');
    expect(file(t)).toContain('bookingLink: "https://example.org/book"');
    expect(t.rows('SELECT * FROM workshops')).toHaveLength(0);
  });

  it('asks for the address, and refuses one that is not a web address', async () => {
    const t = await testPortal();
    const { link: _, ...noLink } = event;
    expect(sent(await t.committee.post('/committee/add', noLink)).path).toBe('/committee/add');
    await t.committee.post('/committee/add', { ...event, link: 'javascript:alert(1)' });
    expect(t.rows('SELECT * FROM calendar_entries')).toHaveLength(0);
  });

  it('keeps them through another change, and can change them', async () => {
    const t = await testPortal();
    await t.committee.post('/committee/add', event);
    const [e] = t.rows('SELECT id FROM calendar_entries');
    const change = (field: string, fields: Record<string, string>) => t.committee.post(`/committee/entry/event/${e.id}/change/${field}`, fields);
    await change('name', { name: 'Art chat' });
    expect(file(t)).toContain('price: "Gold coin donation"');
    expect(file(t)).toContain('bookingLink: "https://example.org/book"');
    await change('price', { price: '', word: 'Free' });
    expect(file(t)).toContain('price: "Free"');
    await change('price', { price: '', word: 'Gold coin donation' });
    expect(file(t)).toContain('price: "Gold coin donation"');
    await change('link', { link: '' });
    expect(file(t)).toContain('bookingLink: ""');
  });

  it('does not call a gold coin workshop free', async () => {
    const t = await testPortal();
    const { link: _, ...a } = event;
    await t.committee.post('/committee/add', { ...a, book: 'yes', places: '8', kids: 'no' });
    const [w] = t.rows('SELECT id FROM workshops');
    const html = await page(t.as(2).get(`/workshops/${w.id}`) as Promise<Response>);
    expect(html).toContain('Gold coin donation');
    expect(html).not.toContain('>Free');
  });
});
