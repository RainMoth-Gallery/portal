import { describe, it, expect, vi, afterEach } from 'vitest';
import { testPortal, sent } from './portal';
import { app } from '../src/index';
import { createLoginToken } from '../src/lib/auth';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** A volunteer the committee has not signed off yet, with one must-read guide. */
async function newStarter() {
  const t = await testPortal();
  t.sqlite.exec(`DELETE FROM guides;
    INSERT INTO people (id, name, email, roles, inducted) VALUES (9, 'Nina New', 'nina@example.org', '["volunteer"]', 0);
    INSERT INTO guides (id, title, category, body_html, must_read, version) VALUES (1, 'Opening up', 'Opening & closing', '<p>Unlock.</p>', 1, 1)`);
  const signInWithLink = async () => {
    const { token } = await createLoginToken(t.db, 9);
    return sent(await app.request(`http://localhost/sign-in/${token}`, { method: 'POST', headers: { origin: 'http://localhost' } }, t.env));
  };
  return { ...t, nina: t.as(9), signInWithLink };
}

describe('a new volunteer', () => {
  it('starts on Getting started only while their own steps are left', async () => {
    const t = await newStarter();
    expect((await t.signInWithLink()).path).toBe('/getting-started');
    await t.nina.post('/getting-started/details', { phone: '0400 000 000', emergency: 'Sam 0400 000 001' });
    const read = sent(await t.nina.post('/guides/1/read'));
    expect(read).toEqual({ path: '/getting-started', msg: 'All must-reads done. Thanks.' });
    expect((await t.signInWithLink()).path).toBe('/');
    expect(await (await t.nina.get('/getting-started')).text()).toContain('Go to home');
  });

  it('goes back to the list while there is more to read', async () => {
    const t = await newStarter();
    t.sqlite.exec(`INSERT INTO guides (id, title, category, body_html, must_read, version) VALUES (2, 'Closing', 'Opening & closing', '<p>Lock.</p>', 1, 1)`);
    expect(sent(await t.nina.post('/guides/1/read')).path).toBe('/guides');
    expect(sent(await t.nina.post('/guides/2/read')).path).toBe('/getting-started');
  });
});
