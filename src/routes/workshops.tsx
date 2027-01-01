/** @jsxImportSource hono/jsx */
// Public sign-up for a workshop: portal.rainmoth.org/workshops/<id>. No sign-in, and no online
// payment: signing up holds the place, and it is paid for at the gallery. The website's
// "Book a place" button comes here (see createEventEntry).
import { Hono, type Context } from 'hono';
import { raw } from 'hono/html';
import type { Child } from 'hono/jsx';
import type { AppEnv } from '../env';
import { render, form } from '../lib/page';
import { PhoneShell, Flash } from '../views/ui';
import { audit } from '../lib/audit';
import { randomToken } from '../lib/crypto';
import { recipientsFor, sendEmail, sendTemplate } from '../lib/email';
import { money } from '../lib/money';
import { GOLD_COIN, isGoldCoin } from '../lib/addflow';
import { overLimit, clientIp } from '../lib/ratelimit';
import { nowParts, prettyDate, prettyTime, toMinutes } from '../lib/time';
import { turnstileOk } from '../lib/turnstile';

type C = Context<AppEnv>;
type Workshop = { id: number; title: string; date: string; start_time: string | null; end_time: string | null; places: number | null; price_cents: number | null; children: number; cancelled_at: string | null; booked: number; price_text: string | null };

const MAX_AT_ONCE = 4;
const ORDINAL = ['First', 'Second', 'Third', 'Fourth'];
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export const workshops = new Hono<AppEnv>();

const load = (c: C, id: number) => c.env.DB.prepare('SELECT w.*, (SELECT COUNT(*) FROM workshop_bookings b WHERE b.workshop_id = w.id) AS booked, (SELECT json_extract(c.data, \'$.price\') FROM calendar_entries e JOIN website_changes c ON c.id = e.change_id WHERE e.workshop_id = w.id) AS price_text FROM workshops w WHERE w.id = ?').bind(id).first<Workshop>();

const when = (w: Workshop) => `${prettyDate(w.date, true)}${w.start_time ? `, ${prettyTime(w.start_time)}${w.end_time ? ` to ${prettyTime(w.end_time)}` : ''}` : ''}`;
const priceOf = (c: C, w: Workshop) => w.price_cents ?? c.get('settings').workshops.default_price_cents;
const left = (w: Workshop) => (w.places ? Math.max(0, w.places - w.booked) : null);

/** A workshop is over for sign-ups from the moment it starts. */
function started(c: C, w: Workshop) {
  const now = nowParts(c.get('settings').gallery.timezone);
  return w.date < now.date || (w.date === now.date && (!w.start_time || toMinutes(w.start_time) <= now.minutes));
}

function askUs(c: C) {
  const g = c.get('settings').gallery;
  return g.phone ? `ring ${g.phone} or email ${g.email}` : `email ${g.email}`;
}

const Shell = ({ children }: { children?: Child }) => (
  <PhoneShell label="Rain Moth Gallery"><div class="stack-lg">{children}</div></PhoneShell>
);
const Website = ({ c }: { c: C }) => <a class="btn btn-big" href={c.get('settings').gallery.website}>Go to rainmoth.org</a>;

function notice(c: C, title: string, text: string, status: 200 | 404 = 200) {
  return render(c, title, <Shell><h1>{title}</h1><p>{text}</p><Website c={c} /></Shell>, status);
}
const missing = (c: C) => notice(c, 'Workshop not found', `To ask about a workshop, please ${askUs(c)}.`, 404);

// Only the boxes for the number of places chosen are shown.
const PLACES_CSS = `<style>
${[2, 3, 4].map((n) => `.place-${n}`).join(',')}{display:none}
${[2, 3, 4].map((n) => [2, 3, 4].filter((x) => x <= n).map((x) => `form:has(input[name=count][value="${n}"]:checked) .place-${x}`).join(',')).map((s) => `${s}{display:flex}`).join('\n')}
</style>`;

function signupPage(c: C, w: Workshop, v: Record<string, string> = {}, error: string | null = null) {
  const title = w.title;
  if (w.cancelled_at) return notice(c, title, 'This workshop has been cancelled.');
  if (started(c, w)) return notice(c, title, 'Sign-up for this workshop has closed.');
  const free = left(w);
  if (free === 0) return notice(c, title, `This workshop is full. To ask about a place, please ${askUs(c)}.`);
  const most = Math.min(MAX_AT_ONCE, free ?? MAX_AT_ONCE);
  const count = Math.min(most, Math.max(1, Number(v.count) || 1));
  const price = priceOf(c, w);
  return render(c, title, (
    <Shell>
      {raw(PLACES_CSS)}
      <div class="stack">
        <h1 style="overflow-wrap:anywhere">{title}</h1>
        <p>{when(w)}<br />{price ? `${money(price)} each, paid at the gallery` : isGoldCoin(w.price_text ?? undefined) ? GOLD_COIN : 'Free'}{free != null ? <><br /><b>{free} {free === 1 ? 'place' : 'places'} left</b></> : null}</p>
      </div>
      <Flash msg={error} kind="warn" />
      <form method="post" action={`/workshops/${w.id}`} class="stack">
        {most > 1 ? (
          <fieldset class="stack" style="border:0;padding:0;margin:0;gap:6px">
            <legend class="field-label">How many places?</legend>
            <div class="choices" style={`--cols:${most};--min:3em`}>
              {Array.from({ length: most }, (_, i) => <label class="choice"><input type="radio" name="count" value={String(i + 1)} checked={count === i + 1} /><span>{i + 1}</span></label>)}
            </div>
          </fieldset>
        ) : <input type="hidden" name="count" value="1" />}
        {Array.from({ length: most }, (_, i) => {
          const n = i + 1;
          const who = w.children ? 'child’s name' : 'person’s name';
          return (
            <div class={`stack ${n > 1 ? `place-${n}` : ''}`}>
              <label class="field">{most > 1 ? `${ORDINAL[i]} ${who}` : w.children ? 'Child’s name' : 'Your name'}<input name={`name${n}`} value={v[`name${n}`] ?? ''} maxlength={60} required={n === 1} autocomplete={n === 1 && !w.children ? 'name' : 'off'} /></label>
              {w.children ? <label class="check tap"><input type="checkbox" name={`photo${n}`} value="1" checked={!!v[`photo${n}`]} />Photos of this child are OK</label> : null}
            </div>
          );
        })}
        {w.children ? <label class="field">Parent or guardian’s name<input name="guardian" value={v.guardian ?? ''} maxlength={60} required autocomplete="name" /></label> : null}
        <label class="field">Your email<input type="email" name="email" value={v.email ?? ''} maxlength={120} required autocomplete="email" /></label>
        <label class="field">Your phone<input name="phone" value={v.phone ?? ''} maxlength={30} required inputmode="tel" autocomplete="tel" /></label>
        <div aria-hidden="true" style="position:absolute;left:-5000px"><label>Leave empty<input name="website_url_confirm" tabindex={-1} autocomplete="off" /></label></div>
        {c.env.TURNSTILE_SITE_KEY ? <>{raw('<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>')}<div class="cf-turnstile" data-sitekey={c.env.TURNSTILE_SITE_KEY}></div></> : null}
        <button class="btn btn-primary btn-big">Book my {most > 1 ? 'places' : 'place'}</button>
      </form>
      <p class="small muted">We use these details only for this workshop.</p>
    </Shell>
  ), error ? 400 : 200);
}

workshops.get('/:id{[0-9]+}', async (c) => {
  const w = await load(c, Number(c.req.param('id')));
  return w ? signupPage(c, w) : missing(c);
});

workshops.post('/:id{[0-9]+}', async (c) => {
  const db = c.env.DB;
  const s = c.get('settings');
  const w = await load(c, Number(c.req.param('id')));
  if (!w) return missing(c);
  if (w.cancelled_at || started(c, w)) return signupPage(c, w);
  const f = await form(c);
  const count = Math.min(MAX_AT_ONCE, Math.max(1, Math.floor(Number(f.count)) || 1));
  const booked = `/workshops/${w.id}/booked?n=${count}`;
  if (f.website_url_confirm) return c.redirect(booked); // spam trap
  const again = (error: string) => signupPage(c, w, f, error);

  const people = Array.from({ length: count }, (_, i) => ({ name: (f[`name${i + 1}`] ?? '').slice(0, 60), photo: w.children && f[`photo${i + 1}`] ? 1 : 0 }));
  const guardian = w.children ? (f.guardian ?? '').slice(0, 60) : '';
  const email = (f.email ?? '').toLowerCase().slice(0, 120);
  const phone = (f.phone ?? '').slice(0, 30);
  if (people.some((p) => !p.name)) return again(count > 1 ? 'Please type a name for each place.' : 'Please type a name.');
  // Names go into an email to whatever address was typed, so they can't carry a link.
  if ([...people.map((p) => p.name), guardian].some((n) => /:\/\/|www\./i.test(n))) return again('Please type just the name.');
  if (w.children && !guardian) return again('Please type the parent or guardian’s name.');
  if (!EMAIL.test(email)) return again('Please check your email address.');
  if (phone.replace(/\D/g, '').length < 8) return again('Please type your phone number, with the area code.');
  if (!(await turnstileOk(c.env.TURNSTILE_SECRET, f['cf-turnstile-response'] ?? '', clientIp(c)))) return again('The spam check didn’t work. Please try again.');
  if ((await overLimit(db, `workshop:ip:${clientIp(c)}`, 10, 60)) || (await overLimit(db, `workshop:email:${email}`, 5, 60 * 24)))
    return again(`We’ve had several bookings from you. Please try again later, or ${askUs(c)}.`);

  // Pressing Book twice, or coming back and doing it again, books nobody twice.
  const mine = (await db.prepare('SELECT name FROM workshop_bookings WHERE workshop_id = ? AND lower(email) = ?').bind(w.id, email).all<{ name: string }>()).results ?? [];
  const already = people.filter((p) => mine.some((m) => m.name.toLowerCase() === p.name.toLowerCase()));
  if (already.length === people.length) return c.redirect(booked);
  if (already.length) return again(`${already.map((p) => p.name).join(' and ')} ${already.length === 1 ? 'is' : 'are'} already booked. Please take them off.`);

  const signup = randomToken(24);
  // One statement, so two people booking at once can't take the same last place.
  const made = await db.prepare(
    `INSERT INTO workshop_bookings (workshop_id, name, guardian, phone, email, photo_consent, signup)
     SELECT w.id, json_extract(j.value, '$.name'), ?1, ?2, ?3, json_extract(j.value, '$.photo'), ?4
     FROM json_each(?5) j, workshops w
     WHERE w.id = ?6 AND w.cancelled_at IS NULL
       AND (w.places IS NULL OR w.places = 0 OR (SELECT COUNT(*) FROM workshop_bookings b WHERE b.workshop_id = w.id) + ?7 <= w.places)`,
  ).bind(guardian || null, phone, email, signup, JSON.stringify(people), w.id, count).run();
  if (!made.meta.changes) {
    const now = (await load(c, w.id))!;
    const free = left(now);
    return free ? signupPage(c, now, f, `Only ${free} ${free === 1 ? 'place is' : 'places are'} left.`) : signupPage(c, now);
  }

  const names = people.map((p) => p.name).join(', ');
  const total = priceOf(c, w) * count;
  await audit(db, { personId: null, action: 'workshop.signup', entity: 'workshop', entityId: w.id, after: { places: count } });
  // The booking is made; an email that fails mustn't look like it wasn't.
  try {
    await sendTemplate(c.env, s, email, 'workshop_booked', {
      name: (guardian || people[0].name).split(' ')[0],
      workshop: w.title,
      when: when(w),
      names,
      pay: total ? `Please pay ${money(total)} at the gallery, on the day or before.` : isGoldCoin(w.price_text ?? undefined) ? 'Please bring a gold coin to donate.' : 'There is nothing to pay.',
      link: `${c.env.BASE_URL}/workshops/cancel?t=${signup}`,
    });
    await sendEmail(c.env, s, await recipientsFor(db, s.alerts.workshops), `Workshop sign-up: ${w.title}, ${prettyDate(w.date, true)}`,
      `${names} signed up online for "${w.title}" on ${when(w)}.\n\n${w.booked + count}${w.places ? ` of ${w.places}` : ''} booked.\n\nSee the bookings: ${c.env.BASE_URL}/committee/entry/workshop/${w.id}/bookings`);
  } catch (e) {
    console.error('workshop sign-up email', e);
  }
  return c.redirect(booked);
});

workshops.get('/:id{[0-9]+}/booked', async (c) => {
  const w = await load(c, Number(c.req.param('id')));
  if (!w) return missing(c);
  const n = Math.min(MAX_AT_ONCE, Math.max(1, Math.floor(Number(c.req.query('n'))) || 1));
  const total = priceOf(c, w) * n;
  return render(c, 'You’re booked', (
    <Shell>
      <h1>You’re booked</h1>
      <p>{n} {n === 1 ? 'place' : 'places'} in {w.title}, {when(w)}.</p>
      {total ? <div class="notice notice-info">Please pay {money(total)} at the gallery, on the day or before.</div> : null}
      <p>We have emailed you the details, with a link to cancel if you can’t come.</p>
      <Website c={c} />
    </Shell>
  ));
});

// ---------- Cancelling, from the link in the email ----------
// The link only shows the booking: mail programs open links by themselves, so cancelling takes a button.
async function mySignup(c: C) {
  const t = c.req.query('t') ?? '';
  if (t.length < 20) return null;
  const rows = (await c.env.DB.prepare('SELECT id, workshop_id, name, paid FROM workshop_bookings WHERE signup = ? ORDER BY id').bind(t).all<{ id: number; workshop_id: number; name: string; paid: number }>()).results ?? [];
  const w = rows.length ? await load(c, rows[0].workshop_id) : null;
  return w ? { t, w, rows } : null;
}
const noSignup = (c: C) => notice(c, 'Nothing to cancel', `This booking has already been cancelled, or the link is wrong. To ask about it, please ${askUs(c)}.`);
/** Why the link can't cancel this, or null. */
function cantCancel(c: C, x: NonNullable<Awaited<ReturnType<typeof mySignup>>>) {
  if (x.w.cancelled_at) return 'This workshop has been cancelled.';
  if (started(c, x.w)) return `It is too late to cancel here. Please ${askUs(c)}.`;
  if (x.rows.some((r) => r.paid)) return `You have already paid, so please ${askUs(c)} to cancel.`;
  return null;
}

workshops.get('/cancel', async (c) => {
  const x = await mySignup(c);
  if (!x) return noSignup(c);
  const why = cantCancel(c, x);
  if (why) return notice(c, x.w.title, why);
  const one = x.rows.length === 1;
  return render(c, 'Cancel your booking', (
    <Shell>
      <h1>Can’t come?</h1>
      <p>{x.w.title}, {when(x.w)}<br /><b>{x.rows.map((r) => r.name).join(', ')}</b></p>
      <form method="post" action={`/workshops/cancel?t=${encodeURIComponent(x.t)}`} class="stack">
        <button class="btn btn-danger btn-big">Cancel {one ? 'my place' : `all ${x.rows.length} places`}</button>
      </form>
      {one ? null : <p class="small">To cancel just one, please {askUs(c)}.</p>}
    </Shell>
  ));
});

workshops.post('/cancel', async (c) => {
  const db = c.env.DB;
  const s = c.get('settings');
  const x = await mySignup(c);
  if (!x) return noSignup(c);
  const why = cantCancel(c, x);
  if (why) return notice(c, x.w.title, why);
  await db.prepare('DELETE FROM workshop_bookings WHERE signup = ? AND paid = 0').bind(x.t).run();
  await audit(db, { personId: null, action: 'workshop.signup_cancel', entity: 'workshop', entityId: x.w.id, after: { places: x.rows.length } });
  try {
    await sendEmail(c.env, s, await recipientsFor(db, s.alerts.workshops), `Workshop cancellation: ${x.w.title}, ${prettyDate(x.w.date, true)}`,
      `${x.rows.map((r) => r.name).join(', ')} cancelled for "${x.w.title}" on ${when(x.w)}.\n\n${x.w.booked - x.rows.length}${x.w.places ? ` of ${x.w.places}` : ''} booked.\n\nSee the bookings: ${c.env.BASE_URL}/committee/entry/workshop/${x.w.id}/bookings`);
  } catch (e) {
    console.error('workshop cancel email', e);
  }
  return notice(c, 'Cancelled', `Your booking for ${x.w.title} is cancelled. Thank you for letting us know.`);
});
