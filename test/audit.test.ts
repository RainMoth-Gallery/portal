import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
// @ts-ignore: Node built-in for tests only.
import { createHash } from 'node:crypto';
import { app } from '../src/index';
import { testPortal, sent } from './portal';
import { unusualCash } from '../src/lib/money';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2027-01-05T00:00:00Z')); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** A registered desk tablet with Chris and Val on shift. */
async function desk() {
  const t = await testPortal();
  t.sqlite.exec(`
    INSERT INTO devices (id, name, key_hash) VALUES (1, 'Desk', '${createHash('sha256').update('tablet').digest('hex')}');
    INSERT INTO shift_logs (date, person_id, device_id, started_at, joined_as) VALUES ('2027-01-05', 1, 1, datetime('now'), 'join');
    INSERT INTO shift_logs (date, person_id, device_id, started_at, joined_as) VALUES ('2027-01-05', 2, 1, datetime('now'), 'join')`);
  const cookie = 'rm_device=tablet';
  const get = (path: string) => app.request(`http://localhost${path}`, { headers: { cookie } }, t.env);
  const post = (path: string, fields: Record<string, string | Blob> = {}) => {
    const body = new FormData();
    for (const [k, v] of Object.entries(fields)) body.append(k, v);
    return app.request(`http://localhost${path}`, { method: 'POST', headers: { cookie, origin: 'http://localhost' }, body }, t.env);
  };
  return { ...t, get, post };
}
const sale = (cents: number) => JSON.stringify({ lines: [{ key: 'a', itemId: null, kind: 'custom', description: 'Blue bowl', priceCents: cents, qty: 1 }], voucher: null });

describe('cash that looks like a mistake', () => {
  it('asks about far too much, and never about the note buttons or ordinary change', () => {
    expect(unusualCash(86200, 90000)).toBe(true);
    expect(unusualCash(1200, 90000)).toBe(true);
    expect(unusualCash(1200, 15000)).toBe(true);
    expect(unusualCash(86200, 87000)).toBe(false); // a note button
    expect(unusualCash(86200, 86200)).toBe(false);
    expect(unusualCash(1200, 10000)).toBe(false); // a $100 note
    expect(unusualCash(1200, 1000)).toBe(false); // too little has its own message
  });

  it('asks before showing the change, and carries on when the answer is yes', async () => {
    const t = await desk();
    t.sqlite.prepare('INSERT INTO sale_drafts (device_id, lines) VALUES (1, ?)').run(sale(1200));
    const asked = await (await t.get('/desk/sales/cash?given=900')).text();
    expect(asked).toContain('Did they give you $900.00?');
    expect(asked).not.toContain('Give change');
    const yes = await (await t.get('/desk/sales/cash?given=900.00&sure=1')).text();
    expect(yes).toContain('Give change');
    expect(yes).toContain('$888.00');
  });
});

describe('asking before deleting or changing money', () => {
  it('the sales screen asks before clearing or removing, then says what happened', async () => {
    const t = await desk();
    t.sqlite.prepare('INSERT INTO sale_drafts (device_id, lines) VALUES (1, ?)').run(sale(1200));
    const html = await (await t.get('/desk/sales')).text();
    expect(html).toContain('data-confirm="Clear all items?"');
    expect(html).toContain('data-confirm="Remove Blue bowl?"');
    const r = sent(await t.post('/desk/sales/remove/a'));
    expect(r.path).toBe('/desk/sales');
  });

  it('time away, messages and pre-registered artwork ask first', async () => {
    const t = await testPortal();
    t.sqlite.exec(`INSERT INTO time_away (person_id, date_from, date_to) VALUES (2, '2027-02-01', '2027-02-05');
      INSERT INTO messages (audience, body, author_id) VALUES ('shift', 'Kettle is broken', 2);
      UPDATE people SET roles = '["volunteer","artist"]' WHERE id = 2;
      INSERT INTO items (code, kind, title, artist_id, price_cents, status) VALUES ('X1', 'artwork', 'River Gums', 2, 5000, 'expected')`);
    const val = t.as(2);
    expect(await (await val.get('/my-shifts')).text()).toContain('data-confirm="Remove this time away?"');
    const messages = await (await val.get('/messages')).text();
    expect(messages).toContain('data-confirm="Remove this message for everyone?"');
    expect(messages).toContain('data-confirm="Delete this message?"');
    expect(await (await val.get('/artist/pre-register')).text()).toContain('data-confirm="Remove River Gums?"');
    expect(sent(await val.post('/messages/1/done')).msg).toBe('Message removed.');
  });

  it('recording a membership payment asks first', async () => {
    const t = await testPortal();
    t.sqlite.exec(`INSERT INTO members (id, member_no, name, type) VALUES (1, 'M-1', 'Mo Member', 'single')`);
    const html = await (await t.committee.get('/committee/members/1')).text();
    expect(html).toContain('data-confirm="Record this payment from Mo Member?"');
    expect(html).toContain('data-say="$"');
  });

  it('fixing a sale chooses nothing in advance and asks first', async () => {
    const t = await desk();
    t.env.DEMO_MODE = 'true';
    t.sqlite.exec(`INSERT INTO sales (date, total_cents, method, eftpos_cents, device_id) VALUES ('2027-01-05', 1200, 'eftpos', 1200, 1)`);
    const pin = await t.post('/desk/fix-sale/pin', { pin: '1111' });
    const cookie = `rm_device=tablet; ${pin.headers.getSetCookie().map((x) => x.split(';')[0]).filter((x) => !x.startsWith('rm_device')).join('; ')}`;
    const html = await (await app.request('http://localhost/desk/fix-sale', { headers: { cookie } }, t.env)).text();
    expect(html).toContain('data-confirm="Fix this sale?"');
    expect(html).not.toMatch(/<input type="radio"[^>]*checked/);
  });
});

describe('keeping what was typed', () => {
  it('petty cash keeps the fields and the photo, and records once', async () => {
    const t = await desk();
    const photo = new File([new Uint8Array([1, 2, 3])], 'receipt.jpg', { type: 'image/jpeg' });
    const bad = await t.post('/desk/petty-cash', { what: 'Cleaning', amount: 'ten', shop: 'Foodland', receipt: photo });
    expect(bad.status).toBe(400);
    const html = await bad.text();
    expect(html).toContain('value="ten"');
    expect(html).toContain('value="Foodland"');
    expect(html).toContain('Photo added');
    const key = /name="receipt_key" value="([^"]+)"/.exec(html)![1];
    expect(t.rows('SELECT * FROM cash_movements')).toEqual([]);
    await t.post('/desk/petty-cash', { what: 'Cleaning', amount: '10', shop: 'Foodland', receipt_key: key });
    expect(t.rows('SELECT amount_cents, receipt_key FROM cash_movements')).toEqual([{ amount_cents: -1000, receipt_key: key }]);
  });

  it('petty cash will not accept a made-up photo', async () => {
    const t = await desk();
    const r = await t.post('/desk/petty-cash', { amount: '10', receipt_key: 'receipts/nothing-here' });
    expect(await r.text()).toContain('Please add a photo of the receipt.');
    expect(t.rows('SELECT * FROM cash_movements')).toEqual([]);
  });

  it('the handover note survives forgetting to choose who is taking over', async () => {
    const t = await desk();
    const r = await t.post('/desk/end/handover?p=1', { note: 'Artist at 2pm', committee_note: 'Tap drips', cash: '120' });
    expect(r.status).toBe(400);
    const html = await r.text();
    expect(html).toContain('Choose who is taking over.');
    expect(html).toContain('Artist at 2pm</textarea>');
    expect(html).toContain('value="Tap drips"');
    expect(html).toContain('value="120"');
    expect(t.rows('SELECT * FROM messages')).toEqual([]);
  });
});
