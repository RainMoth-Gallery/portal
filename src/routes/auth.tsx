/** @jsxImportSource hono/jsx */
import { Hono, type Context } from 'hono';
import { raw } from 'hono/html';
import { getCookie, setCookie } from 'hono/cookie';
import type { AppEnv } from '../env';
import { render, form, msg } from '../lib/page';
import { PhoneShell, Flash } from '../views/ui';
import { createLoginToken, useLoginToken, useLoginCode, startSession, endSession, setDeviceCookie, requirePerm, rememberEmail, rememberedEmail } from '../lib/auth';
import { sendTemplate, sendEmail, fill, checkStopLink, parsePrefs, OPTIONAL_EMAILS } from '../lib/email';
import { DEFAULTS } from '../lib/defaults';
import { randomToken, randomDigits, sha256 } from '../lib/crypto';
import { isoIn } from '../lib/time';
import { audit } from '../lib/audit';
import { overLimit, hits, addHit, clientIp } from '../lib/ratelimit';
import { turnstileOk } from '../lib/turnstile';

export const auth = new Hono<AppEnv>();

/** Only same-site paths, never another site. */
function safePath(next: string | undefined | null): string | null {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : null;
}

/** Email a sign-in code and link. The code is in the subject so it shows in the phone's notification. */
export async function sendSignIn(c: Context<AppEnv>, person: { id: number; name: string; email: string }, next = '/', minutes = 15) {
  const s = c.get('settings');
  const { token, code } = await createLoginToken(c.env.DB, person.id, minutes);
  const tpl = { ...DEFAULTS.emails.sign_in, ...s.emails.sign_in };
  // Older saved wording has no code in it: add the code so the code box always works.
  if (!tpl.body.includes('{{code}}')) tpl.body = `Your sign-in code is {{code}}\n\n${tpl.body}`;
  if (!tpl.subject.includes('{{code}}')) tpl.subject = `{{code}} is your sign-in code`;
  const expires = minutes >= 60 * 24 ? `${Math.round(minutes / 60 / 24)} day${minutes >= 60 * 48 ? 's' : ''}` : minutes >= 60 ? `${Math.round(minutes / 60)} hours` : `${minutes} minutes`;
  const link = `${c.env.BASE_URL}/sign-in/${token}${next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}`;
  const vars = { name: person.name.split(' ')[0], code, link, expires };
  await sendEmail(c.env, s, person.email, fill(tpl.subject, vars), fill(tpl.body, vars));
}

/** Where to go straight after signing in. */
async function landing(c: Context<AppEnv>, pid: number, next: string | null): Promise<string> {
  const p = await c.env.DB.prepare('SELECT inducted, roles FROM people WHERE id = ?').bind(pid).first<{ inducted: number; roles: string }>();
  let roles: string[] = [];
  try { roles = JSON.parse(p?.roles ?? '[]'); } catch {}
  if (roles.length === 1 && roles[0] === 'artist') return next?.startsWith('/artist') ? next : '/artist';
  if (p && !p.inducted && roles.includes('volunteer') && !next?.startsWith('/artist') && !next?.startsWith('/committee')) return '/getting-started';
  return next && next !== '/' ? next : '/?welcome=1';
}

const SignInShell = ({ children, back }: { children?: any; back?: string }) => {
  return <PhoneShell label="Rain Moth Gallery" back={back}>{children}</PhoneShell>;
};

auth.get('/sign-in', (c) => {
  const s = c.get('settings');
  const next = safePath(c.req.query('next'));
  if (c.get('person') && !c.get('demo')) return c.redirect(next ?? '/');
  const email = rememberedEmail(c);
  return render(c, 'Sign in', (
    <PhoneShell label="Rain Moth Gallery" footer={<>For volunteers, artists and the committee. Not set up yet? Ask at the gallery{s.gallery.phone ? <> or call {s.gallery.phone}</> : null}.</>}>
      <div class="stack-lg" style="padding-top:20px">
        <img src="/logo.jpg" alt="Rain Moth Gallery" style="width:88px;height:88px;object-fit:contain;margin:0 auto" />
        <div class="center stack"><h1>Sign in</h1><p class="muted">No password needed. We'll email you a code.</p></div>
        <Flash msg={msg(c)} kind="info" />
        <form method="post" action="/sign-in" class="stack">
          <input type="hidden" name="next" value={next ?? '/'} />
          <label class="field">Your email address<input type="email" id="email" name="email" inputmode="email" autocomplete="email" required placeholder="name@example.com" value={email} /></label>
          <button class="btn btn-primary btn-big">Email me a code</button>
        </form>
      </div>
    </PhoneShell>
  ));
});

function codePage(c: Context<AppEnv>, email: string, next: string, error?: string) {
  const s = c.get('settings');
  const from = `${s.emails.from_name} (${s.emails.from_address})`;
  return render(c, 'Check your email', (
    <SignInShell back="/sign-in">
      <div class="stack-lg" style="padding-top:20px">
        <div class="center stack">
          <h1>Check your email</h1>
          <p>If <b>{email}</b> is set up in the portal, we've emailed you a 6-digit code.</p>
        </div>
        <Flash msg={error ?? null} kind="warn" />
        <form method="post" action="/sign-in/code" class="stack">
          <input type="hidden" name="email" value={email} />
          <input type="hidden" name="next" value={next} />
          <label class="field">Sign-in code
            <input name="code" id="code" inputmode="numeric" pattern="[0-9 ]*" maxlength={7} autocomplete="one-time-code" required autofocus style="font-size:28px;letter-spacing:6px;text-align:center" />
          </label>
          <button class="btn btn-primary btn-big">Sign in</button>
        </form>
        <p class="small muted">The email is from <b>{from}</b>. The code is also in its subject line, so you may see it in the notification without opening the email. You can tap the link in the email instead. The code works for 15 minutes.</p>
        <div class="box stack help-box">
          <p><b>Not in your inbox?</b> Look in your <b>Junk</b> or <b>Spam</b> folder and search for <b>Rain Moth</b>.</p>
          <details>
            <summary>More help finding the email</summary>
            <ol class="stack small">
              <li>Wait a minute. It can take a little while to arrive.</li>
              <li>Open your <b>Junk</b> or <b>Spam</b> folder and search for <b>Rain Moth</b>. Gmail users: also check the <b>Promotions</b> and <b>Updates</b> tabs.</li>
              <li>Found it there? Mark it <b>Not junk</b> (Outlook, Hotmail) or <b>Not spam</b> (Gmail), then add <b>{s.emails.from_address}</b> to your contacts. Your shift reminders and swap requests will then go to your inbox.</li>
              <li>Check the email address at the top of this page is the one you gave the gallery. If not, <a href="/sign-in">use a different email</a>.</li>
              <li>Still nothing after 5 minutes? Send a new code below. Only the newest code works.</li>
              <li>Still stuck? Ask someone on the committee, or tell the volunteer on the front desk.</li>
            </ol>
            <form method="post" action="/sign-in">
              <input type="hidden" name="email" value={email} />
              <input type="hidden" name="next" value={next} />
              <button class="btn">Send a new code</button>
            </form>
          </details>
        </div>
        <a class="btn-link" href="/sign-in">Use a different email</a>
      </div>
    </SignInShell>
  ));
}

auth.post('/sign-in', async (c) => {
  const f = await form(c);
  const email = (f.email ?? '').toLowerCase();
  const next = safePath(f.next) ?? '/';
  const db = c.env.DB;
  const person = await db.prepare('SELECT id, name, email FROM people WHERE email = ? AND active = 1').bind(email).first<{ id: number; name: string; email: string }>();
  // Limits: 3 codes an hour per email address, 10 an hour per internet connection.
  // The page looks the same either way, so the form can't be used to check who is in the portal.
  if (person && !(await overLimit(db, `signin:ip:${clientIp(c)}`, 10, 60)) && !(await overLimit(db, `signin:email:${email}`, 3, 60))) {
    await sendSignIn(c, person, next);
  }
  rememberEmail(c, email);
  // Same answer either way, so the form can't be used to check who is in the portal.
  return codePage(c, email, next);
});

auth.post('/sign-in/code', async (c) => {
  const f = await form(c);
  const email = (f.email ?? '').toLowerCase();
  const next = safePath(f.next);
  if (await overLimit(c.env.DB, `code:ip:${clientIp(c)}`, 20, 60)) {
    return codePage(c, email, next ?? '/', 'Too many tries from this connection. Please wait an hour, or tap the link in the email instead.');
  }
  const person = await c.env.DB.prepare('SELECT id FROM people WHERE email = ? AND active = 1').bind(email).first<{ id: number }>();
  const result = person ? await useLoginCode(c.env.DB, person.id, f.code ?? '') : 'none';
  if (result === 'wrong') return codePage(c, email, next ?? '/', 'That code is not right. Check the latest email and try again.');
  if (result === 'none') return c.redirect('/sign-in?msg=' + encodeURIComponent('That code has expired or had too many wrong tries. Please ask for a new one.') + (next ? '&next=' + encodeURIComponent(next) : ''));
  await startSession(c, person!.id);
  return c.redirect(await landing(c, person!.id, next));
});

// The link only shows a page; signing in happens on the button (pressed automatically). Email
// security scanners that open links to check them therefore can't use up the link.
auth.get('/sign-in/:token', (c) => {
  const next = safePath(c.req.query('next'));
  const action = `/sign-in/${encodeURIComponent(c.req.param('token'))}${next ? `?next=${encodeURIComponent(next)}` : ''}`;
  return render(c, 'Signing in', (
    <SignInShell>
      <div class="stack-lg center" style="padding-top:40px">
        <h1>Signing you in</h1>
        <form method="post" action={action} id="go"><button class="btn btn-primary btn-big">Sign in</button></form>
        {raw(`<script>document.getElementById('go').submit()</script>`)}
      </div>
    </SignInShell>
  ));
});

auth.post('/sign-in/:token', async (c) => {
  const pid = await useLoginToken(c.env.DB, c.req.param('token'));
  if (!pid) return c.redirect('/sign-in?msg=' + encodeURIComponent('That link has expired or was already used. Please ask for a new one.'));
  await startSession(c, pid);
  return c.redirect(await landing(c, pid, safePath(c.req.query('next'))));
});

auth.post('/sign-out', async (c) => {
  await endSession(c);
  return c.redirect('/sign-in');
});

// ---- Join the Arts Centre (public page — rainmoth.org can link here) ----
auth.get('/join', (c) => {
  const s = c.get('settings');
  return render(c, 'Join the Arts Centre', (
    <PhoneShell label="Membership" footer={<>{s.gallery.organisation}</>}>
      <h1>Join the Arts Centre</h1>
      <p>{s.membership.join_note}</p>
      <Flash msg={msg(c)} kind="warn" />
      <form method="post" action="/join" class="stack">
        <label class="field">Name<input name="name" required autocomplete="name" /></label>
        <label class="field">Email<input type="email" name="email" required autocomplete="email" /></label>
        <label class="field">Phone<input name="phone" inputmode="tel" autocomplete="tel" /></label>
        <label class="field">Address<input name="address" autocomplete="street-address" /></label>
        <label class="field">Town<input name="town" required autocomplete="address-level2" /></label>
        <label class="field">Membership<select name="type">{s.membership.types.map((t) => <option value={t.id}>{t.name}, ${(t.fee_cents / 100).toFixed(2)} a year</option>)}</select></label>
        <div aria-hidden="true" style="position:absolute;left:-5000px"><label>Leave empty<input name="website_url_confirm" tabindex={-1} autocomplete="off" /></label></div>
        <p class="small muted">If you join part-way through the year you pay only for the months left. We'll email you how to pay.</p>
        {c.env.TURNSTILE_SITE_KEY ? <>{raw('<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>')}<div class="cf-turnstile" data-sitekey={c.env.TURNSTILE_SITE_KEY}></div></> : null}
        <button class="btn btn-primary btn-big">Apply to join</button>
      </form>
    </PhoneShell>
  ));
});

auth.post('/join', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const f = await form(c);
  if (f.website_url_confirm) return c.redirect('/join/thanks'); // spam trap
  if (!(await turnstileOk(c.env.TURNSTILE_SECRET, f['cf-turnstile-response'] ?? '', clientIp(c)))) return c.redirect('/join?msg=' + encodeURIComponent('The spam check didn’t work. Please try again.'));
  // At most 5 applications an hour from one internet connection.
  if (await overLimit(db, `join:ip:${clientIp(c)}`, 5, 60)) return c.redirect('/join?msg=' + encodeURIComponent('We’ve had several applications from this connection. Please try again in an hour, or ask at the gallery.'));
  const email = (f.email ?? '').toLowerCase();
  if (!f.name || !f.town || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return c.redirect('/join?msg=' + encodeURIComponent('Please fill in your name, email and town.'));
  const recent = await db.prepare(`SELECT COUNT(*) AS n FROM members WHERE email = ? AND applied_at > datetime('now', '-1 day')`).bind(email).first<{ n: number }>();
  if ((recent?.n ?? 0) > 0) return c.redirect('/join/thanks');
  const { createMember } = await import('./members');
  const { quote, howToPay } = await import('../lib/membership');
  const { today, prettyDate } = await import('../lib/time');
  const m = await createMember(c, { ...f, email }, null, 'website');
  const q = quote(s, m, today(s.gallery.timezone));
  await sendTemplate(c.env, s, email, 'membership_received', { name: m.name.split(' ')[0], member_no: m.member_no, amount: `$${(q.amount / 100).toFixed(2)}`, until: prettyDate(q.to, true), how_to_pay: howToPay(s, m.member_no) });
  return c.redirect('/join/thanks');
});

auth.get('/join/thanks', (c) =>
  render(c, 'Thank you', (
    <PhoneShell label="Membership">
      <div class="stack-lg center" style="padding-top:40px">
        <div class="done-icon" aria-hidden="true">✓</div>
        <h1>Thank you</h1>
        <p>We've emailed you your member number and how to pay. The committee approves new members at its next meeting.</p>
      </div>
    </PhoneShell>
  )),
);

// ---- Registering the gallery tablet ----
// A committee member creates a one-time code on the Volunteers page, then types it on the tablet.
auth.post('/committee/devices/code', requirePerm('people.manage'), async (c) => {
  const code = randomDigits(6);
  await c.env.DB.prepare('INSERT INTO device_setup_codes (code_hash, created_by, expires_at) VALUES (?, ?, ?)').bind(await sha256(code), c.get('person')!.id, isoIn(30)).run();
  return c.redirect('/committee/people/tablets?code=' + code);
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
  // 5 wrong codes in 30 minutes cancels every open setup code, so codes can't be guessed.
  if ((await hits(db, 'setup:fail', 30)) >= 5) return c.redirect('/desk/setup?msg=' + encodeURIComponent('Too many wrong codes. Wait 30 minutes, then ask a committee member for a new code.'));
  const h = await sha256(f.code ?? '');
  const row = await db.prepare(`SELECT created_by FROM device_setup_codes WHERE code_hash = ? AND used_at IS NULL AND expires_at > datetime('now')`).bind(h).first<{ created_by: number }>();
  if (!row) {
    await addHit(db, 'setup:fail');
    if ((await hits(db, 'setup:fail', 30)) >= 5) await db.prepare(`UPDATE device_setup_codes SET used_at = datetime('now') WHERE used_at IS NULL`).run();
    return c.redirect('/desk/setup?msg=' + encodeURIComponent('That code is wrong or has expired.'));
  }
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
  const back = c.req.query('back') ?? f.back;
  return c.redirect(back?.startsWith('/') && !back.startsWith('//') ? back : '/');
});

/** Should a tip be hidden for this person/browser? */
export function tipHidden(c: import('hono').Context<AppEnv>, id: string): boolean {
  const who = c.get('person') ?? c.get('deskPerson');
  if (who?.tips_hidden.includes(id)) return true;
  return (getCookie(c, 'rm_tips_later') ?? '').split(',').includes(id);
}

// ---- "Stop these emails" link at the bottom of optional emails (no sign-in needed) ----
// The link opens a page with a button, so email scanners can't turn emails off by opening it.
// Mail apps' own one-click unsubscribe POSTs to the same address.
async function stopRequest(c: Context<AppEnv>) {
  const e = (c.req.query('e') ?? '').toLowerCase();
  const k = c.req.query('k') ?? '';
  const ok = await checkStopLink(c.env, e, k, c.req.query('s') ?? '');
  return { e, k, ok, label: OPTIONAL_EMAILS.find((o) => o.key === k)?.label ?? '' };
}

auth.get('/emails/stop', async (c) => {
  const { e, ok, label } = await stopRequest(c);
  return render(c, 'Email settings', (
    <SignInShell>
      <div class="stack-lg" style="padding-top:20px">
        {ok ? (
          <>
            <h1>Stop these emails?</h1>
            <p>"{label}" emails to {e}</p>
            <form method="post" action={new URL(c.req.url).pathname + new URL(c.req.url).search}><button class="btn btn-primary btn-big">Stop these emails</button></form>
            <a class="btn-link" href="/settings">All my email settings</a>
          </>
        ) : (
          <><h1>That link doesn't work</h1><p>Sign in and use My email settings instead.</p><a class="btn" href="/settings">My email settings</a></>
        )}
      </div>
    </SignInShell>
  ));
});

auth.post('/emails/stop', async (c) => {
  const { e, k, ok, label } = await stopRequest(c);
  if (!ok) return c.text('Link not valid', 400);
  const row = await c.env.DB.prepare('SELECT id, email_prefs FROM people WHERE email = ?').bind(e).first<{ id: number; email_prefs: string }>();
  if (row) {
    const prefs = { ...parsePrefs(row.email_prefs), [k]: false };
    await c.env.DB.prepare('UPDATE people SET email_prefs = ? WHERE id = ?').bind(JSON.stringify(prefs), row.id).run();
    await audit(c.env.DB, { personId: row.id, action: 'email_prefs.stop', entity: 'person', entityId: row.id, after: { [k]: false } });
  }
  return render(c, 'Email settings', (
    <SignInShell>
      <div class="stack-lg" style="padding-top:20px">
        <h1>Done</h1>
        <p>You won't get "{label}" emails any more. You can turn them back on in My email settings.</p>
        <a class="btn" href="/settings">My email settings</a>
      </div>
    </SignInShell>
  ));
});
