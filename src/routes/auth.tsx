/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import type { AppEnv } from '../env';
import { render, form, msg } from '../lib/page';
import { PhoneShell, Flash } from '../views/ui';
import { createLoginToken, useLoginToken, startSession, endSession, setDeviceCookie, requirePerm } from '../lib/auth';
import { sendTemplate } from '../lib/email';
import { randomToken, randomDigits, sha256 } from '../lib/crypto';
import { isoIn } from '../lib/time';
import { audit } from '../lib/audit';

export const auth = new Hono<AppEnv>();

auth.get('/sign-in', (c) => {
  const s = c.get('settings');
  return render(c, 'Sign in', (
    <PhoneShell label="Volunteers" footer={<>Not a volunteer yet? Ask at the gallery{s.gallery.phone ? <> or call {s.gallery.phone}</> : null}.</>}>
      <div class="stack-lg" style="padding-top:20px">
        <img src="/logo.jpg" alt="Rain Moth Gallery" style="width:88px;height:88px;object-fit:contain;margin:0 auto" />
        <div class="center stack"><h1>Sign in</h1><p class="muted">No password needed. We'll email you a link.</p></div>
        <Flash msg={msg(c)} kind="info" />
        <form method="post" action="/sign-in" class="stack">
          <input type="hidden" name="next" value={c.req.query('next') ?? '/'} />
          <label class="field">Your email address<input type="email" name="email" inputmode="email" autocomplete="email" required placeholder="name@example.com" /></label>
          <button class="btn btn-primary btn-big">Email me a sign-in link</button>
        </form>
      </div>
    </PhoneShell>
  ));
});

auth.post('/sign-in', async (c) => {
  const f = await form(c);
  const s = c.get('settings');
  const person = await c.env.DB.prepare('SELECT id, name FROM people WHERE email = ? AND active = 1').bind(f.email).first<{ id: number; name: string }>();
  if (person) {
    const token = await createLoginToken(c.env.DB, person.id);
    const next = f.next?.startsWith('/') && !f.next.startsWith('//') ? f.next : '/';
    await sendTemplate(c.env, s, f.email, 'sign_in', { name: person.name, link: `${c.env.BASE_URL}/sign-in/${token}?next=${encodeURIComponent(next)}` });
  }
  // Same answer either way, so the form can't be used to check who is a volunteer.
  return render(c, 'Check your email', (
    <PhoneShell label="Volunteers" back="/sign-in">
      <div class="stack-lg center" style="padding-top:40px">
        <div class="done-icon" style="background:var(--mustard);color:var(--ink)" aria-hidden="true">✉</div>
        <h1>Check your email</h1>
        <p>If your address is on the volunteer list, we've sent a sign-in link. Tap it on <b>this phone</b>.</p>
        <div class="notice notice-info" style="text-align:left">Can't see it? Check your junk folder. The link works once and expires after 15 minutes.</div>
        <a class="btn-link" href="/sign-in">Use a different email</a>
      </div>
    </PhoneShell>
  ));
});

auth.get('/sign-in/:token', async (c) => {
  const pid = await useLoginToken(c.env.DB, c.req.param('token'));
  if (!pid) return c.redirect('/sign-in?msg=' + encodeURIComponent('That link has expired or was already used. Please ask for a new one.'));
  await startSession(c, pid);
  const p = await c.env.DB.prepare('SELECT inducted, roles FROM people WHERE id = ?').bind(pid).first<{ inducted: number; roles: string }>();
  const next = c.req.query('next');
  const safeNext = next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : null;
  const roles: string[] = JSON.parse(p?.roles ?? '[]');
  if (roles.length === 1 && roles[0] === 'artist') return c.redirect('/artist');
  return c.redirect(p && !p.inducted ? '/getting-started' : safeNext ?? '/');
});

auth.post('/sign-out', async (c) => {
  await endSession(c);
  return c.redirect('/sign-in');
});

// ---- Registering the gallery tablet ----
// A committee member creates a one-time code on the Volunteers page, then types it on the tablet.
auth.post('/committee/devices/code', requirePerm('people.manage'), async (c) => {
  const code = randomDigits(6);
  await c.env.DB.prepare('INSERT INTO device_setup_codes (code_hash, created_by, expires_at) VALUES (?, ?, ?)').bind(await sha256(code), c.get('person')!.id, isoIn(30)).run();
  return c.redirect('/committee/volunteers?code=' + code);
});

auth.get('/desk/setup', (c) =>
  render(c, 'Set up this tablet', (
    <div class="tablet-center"><div>
      <h1>Set up this tablet as the front desk tablet</h1>
      <p class="muted">A committee member gets a 6-digit setup code from Committee › Volunteers › Set up a new tablet.</p>
      <Flash msg={msg(c)} kind="warn" />
      <form method="post" class="stack">
        <label class="field">Setup code<input name="code" inputmode="numeric" maxlength={6} required autocomplete="off" /></label>
        <label class="field">Tablet name<input name="name" value="Gallery desk tablet" required /></label>
        <button class="btn btn-primary btn-big">Register this tablet</button>
      </form>
    </div></div>
  )),
);

auth.post('/desk/setup', async (c) => {
  const f = await form(c);
  const db = c.env.DB;
  const h = await sha256(f.code ?? '');
  const row = await db.prepare(`SELECT created_by FROM device_setup_codes WHERE code_hash = ? AND used_at IS NULL AND expires_at > datetime('now')`).bind(h).first<{ created_by: number }>();
  if (!row) return c.redirect('/desk/setup?msg=' + encodeURIComponent('That code is wrong or has expired.'));
  const key = randomToken(32);
  const res = await db.prepare('INSERT INTO devices (name, key_hash, registered_by) VALUES (?, ?, ?)').bind(f.name || 'Gallery desk tablet', await sha256(key), row.created_by).run();
  await db.prepare(`UPDATE device_setup_codes SET used_at = datetime('now') WHERE code_hash = ?`).bind(h).run();
  await audit(db, { personId: row.created_by, action: 'device.register', entity: 'device', entityId: res.meta.last_row_id });
  setDeviceCookie(c, key);
  return c.redirect('/desk');
});

// ---- Onboarding tips ----
auth.post('/tips/:id', async (c) => {
  const f = await form(c);
  const id = c.req.param('id');
  const who = c.get('person') ?? c.get('deskPerson');
  if (f.mode === 'never' && who) {
    const hidden = new Set(who.tips_hidden);
    hidden.add(id);
    await c.env.DB.prepare('UPDATE people SET tips_hidden = ? WHERE id = ?').bind(JSON.stringify([...hidden]), who.id).run();
  } else {
    const later = new Set((getCookie(c, 'rm_tips_later') ?? '').split(',').filter(Boolean));
    later.add(id);
    setCookie(c, 'rm_tips_later', [...later].join(','), { path: '/', httpOnly: true, sameSite: 'Lax' }); // browser-session cookie
  }
  return c.redirect(f.back?.startsWith('/') ? f.back : '/');
});

/** Should a tip be hidden for this person/browser? */
export function tipHidden(c: import('hono').Context<AppEnv>, id: string): boolean {
  const who = c.get('person') ?? c.get('deskPerson');
  if (who?.tips_hidden.includes(id)) return true;
  return (getCookie(c, 'rm_tips_later') ?? '').split(',').includes(id);
}
