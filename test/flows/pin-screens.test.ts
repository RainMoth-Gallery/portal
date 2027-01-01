import { describe, it, expect } from 'vitest';
// @ts-ignore: Node built-in for tests only.
import { createHash } from 'node:crypto';
import { app } from '../../src/index';
import { hashPin, hmac } from '../../src/lib/crypto';
import { testPortal } from '../support/portal';
import { freezeDate } from '../support/clock';

freezeDate('2027-01-05T00:00:00Z');

/** A registered desk tablet, with Chris (committee and treasurer) holding PIN 2580. */
async function desk() {
  const t = await testPortal();
  t.sqlite.exec(`INSERT INTO devices (id, name, key_hash) VALUES (1, 'Desk', '${createHash('sha256').update('tablet').digest('hex')}')`);
  t.sqlite.prepare('UPDATE people SET pin_hash = ?, roles = \'["committee","treasurer","volunteer"]\' WHERE id = 1').run(await hashPin('2580'));
  const get = (path: string, cookie = '') => app.request(`http://localhost${path}`, { headers: { cookie: `rm_device=tablet${cookie}` } }, t.env);
  const post = async (path: string, fields: Record<string, string>) =>
    (await app.request(`http://localhost${path}`, { method: 'POST', headers: { cookie: 'rm_device=tablet', origin: 'http://localhost' }, body: new URLSearchParams(fields) }, t.env)).text();
  /** The PIN cookie as it is after Chris has just entered their PIN. */
  const unlocked = async () => {
    const exp = Date.now() + 10 * 60000;
    return `; rm_pin=1.${exp}.${await hmac('test', `1.${exp}.1`)}`;
  };
  return { ...t, get, post, unlocked };
}

describe('PIN screens', () => {
  it('says the PIN is locked after too many wrong current PINs', async () => {
    const t = await desk();
    const change = () => t.post('/desk/who/change', { person: '1', current: '1111', pin: '3690', pin2: '3690' });
    expect(await change()).toContain('Your current PIN isn’t right. 4 tries left.');
    for (let i = 0; i < 3; i++) await change();
    expect(await change()).toContain('Too many wrong tries. Chris&#39;s PIN is locked for 15 minutes.');
    expect(await change()).toContain('Too many wrong tries.');
  });

  it('names the real menu on the tablet set-up page', async () => {
    const t = await desk();
    expect(await (await t.get('/desk/setup')).text()).toContain('Committee › People › Tablets › Set up a new tablet.');
  });

  it('closes a PIN-protected page when the PIN runs out, and no other page', async () => {
    const t = await desk();
    const cookie = await t.unlocked();
    for (const path of ['/desk/dropoff', '/desk/fix-sale', '/desk/banking', '/desk/banking?step=2&amount=5']) {
      const res = await t.get(path, cookie);
      expect(res.headers.get('cache-control'), path).toBe('no-store');
      expect(await res.text(), path).toContain('var end=Date.now()+600000,');
    }
    expect(await (await t.get('/desk', cookie)).text()).not.toContain('rm-pin-draft');
    expect(await (await t.get('/desk/fix-sale')).text()).not.toContain('rm-pin-draft');
  });
});
