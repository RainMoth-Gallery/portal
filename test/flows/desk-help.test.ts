import { describe, it, expect } from 'vitest';
// @ts-ignore: Node built-in for tests only.
import { createHash } from 'node:crypto';
import { app } from '../../src/index';
import { testPortal } from '../support/portal';
import { freezeDate } from '../support/clock';

freezeDate('2027-01-05T00:00:00Z');

/** A registered desk tablet with nobody on shift. */
async function desk() {
  const t = await testPortal();
  t.sqlite.exec(`INSERT INTO devices (id, name, key_hash) VALUES (1, 'Desk', '${createHash('sha256').update('tablet').digest('hex')}')`);
  const get = async (path: string) => (await app.request(`http://localhost${path}`, { headers: { cookie: 'rm_device=tablet' } }, t.env)).text();
  return { ...t, get };
}
const help = 'href="/desk/guides">Help</a>';

describe('help at the front desk', () => {
  it('is one tap away in the top bar, but not on the screen a visitor holds', async () => {
    const t = await desk();
    expect(await t.get('/desk/report')).toContain(help);
    t.sqlite.exec(`INSERT INTO shift_logs (date, person_id, device_id, started_at, joined_as) VALUES ('2027-01-05', 1, 1, datetime('now'), 'join')`);
    const visitor = await t.get('/desk/mailing-list');
    expect(visitor).toContain('Hear about new exhibitions');
    expect(visitor).not.toContain(help);
  });

  it('starts with calling the roster coordinator once a number is saved', async () => {
    const t = await desk();
    expect(await t.get('/desk/guides')).not.toContain('Call the roster coordinator');
    t.sqlite.exec(`INSERT INTO settings (key, value) VALUES ('gallery', '{"coordinator_phone":"0400 000 000"}')`);
    const html = await t.get('/desk/guides');
    expect(html).toContain('href="tel:0400000000"');
    expect(html.indexOf('Call the roster coordinator')).toBeLessThan(html.indexOf('/desk/report'));
  });
});
