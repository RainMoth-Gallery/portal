// Read-only feed for rainmoth.org, plus the artist application form.
// The website never writes anything else and never shares a login with the portal.
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { AppEnv } from '../env';
import { today, addDays, weekday } from '../lib/time';
import { sendTemplate, recipientsFor, sendEmail } from '../lib/email';
import { turnstileOk } from '../lib/turnstile';
import { overLimit, clientIp } from '../lib/ratelimit';
import { safeUploadType } from '../lib/uploads';

export const publicApi = new Hono<AppEnv>();

publicApi.use('*', async (c, next) => {
  const allowed = c.get('settings').public_feed.allowed_origins ?? [];
  return cors({ origin: (o) => (allowed.includes(o) || o.startsWith('http://localhost') ? o : null), allowMethods: ['GET', 'POST'], maxAge: 3600 })(c, next);
});

const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

publicApi.get('/hours', async (c) => {
  const s = c.get('settings');
  const now = today(s.gallery.timezone);
  const hours = s.public_feed.show_hours
    ? s.hours.map((d, i) => {
        const starts = d.shifts.map((x) => x.start).sort();
        const ends = d.shifts.map((x) => x.end).sort();
        return { day: DAY[i], open: d.open && d.shifts.length > 0, from: d.open ? starts[0] ?? null : null, to: d.open ? ends[ends.length - 1] ?? null : null };
      })
    : [];
  const closures = s.public_feed.show_closures
    ? ((await c.env.DB.prepare('SELECT date_from, date_to, reason, show_banner FROM closures WHERE date_to >= ? AND date_from <= ? ORDER BY date_from').bind(now, addDays(now, 90)).all<any>()).results ?? []).map((x: any) => ({ from: x.date_from, to: x.date_to, reason: x.reason, banner: !!x.show_banner }))
    : [];
  // One-off shifts the committee ticked "show on the website" (late night shopping and the like).
  const extraOpenings = s.public_feed.show_hours
    ? s.extras.filter((x) => x.public && x.date >= now && x.date <= addDays(now, 90) && !closures.some((cl) => x.date >= cl.from && x.date <= cl.to))
        .map((x) => ({ date: x.date, name: x.label, from: x.start, to: x.end }))
    : [];
  const closedToday = closures.find((x) => x.from <= now && x.to >= now);
  const todayHours = hours[weekday(now)];
  c.header('Cache-Control', 'public, max-age=300');
  return c.json({
    gallery: s.gallery.name,
    timezone: s.gallery.timezone,
    today: { date: now, open: !!todayHours?.open && !closedToday, from: todayHours?.from ?? null, to: todayHours?.to ?? null, closed_reason: closedToday?.reason ?? null },
    hours,
    closures,
    extra_openings: extraOpenings,
    updated: new Date().toISOString(),
  });
});

publicApi.get('/calls', async (c) => {
  const now = today(c.get('settings').gallery.timezone);
  const rows = (await c.env.DB.prepare('SELECT id, title, summary, closes_on FROM calls WHERE live = 1 AND (closes_on IS NULL OR closes_on >= ?) ORDER BY closes_on IS NULL, closes_on').bind(now).all<any>()).results ?? [];
  c.header('Cache-Control', 'public, max-age=300');
  return c.json({ calls: rows });
});


const MAX_IMAGES = 6;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/** Artist application form. Accepts multipart form posts from rainmoth.org. */
publicApi.post('/apply', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const b = await c.req.parseBody({ all: true });
  const str = (k: string) => (typeof b[k] === 'string' ? (b[k] as string).trim().slice(0, 4000) : '');
  const wantsHtml = (c.req.header('accept') ?? '').includes('text/html');
  const reply = (ok: boolean, message: string, status: 200 | 400 = ok ? 200 : 400) => {
    if (!wantsHtml) return c.json({ ok, message }, status);
    const back = c.req.header('referer') ?? s.gallery.website;
    return c.html(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${ok ? 'Thank you' : 'Please check'}</title><body style="font-family:system-ui;max-width:520px;margin:60px auto;padding:0 20px"><h1>${ok ? 'Thank you' : 'Please check your application'}</h1><p>${message.replace(/</g, '&lt;')}</p><p><a href="${back.replace(/"/g, '')}">Back</a></p></body>`, status);
  };
  if (str('website_url_confirm')) return reply(true, 'Thank you.'); // honeypot
  if (!(await turnstileOk(c.env.TURNSTILE_SECRET, str('cf-turnstile-response'), c.req.header('cf-connecting-ip')))) return reply(false, 'The spam check failed. Please try again.');
  if (await overLimit(db, `apply:ip:${clientIp(c)}`, 5, 60)) return reply(false, 'We have had several applications from this connection. Please try again in an hour.');
  const callId = Number(str('call_id'));
  const call = await db.prepare('SELECT id, title FROM calls WHERE id = ? AND live = 1 AND (closes_on IS NULL OR closes_on >= ?)').bind(callId, today(s.gallery.timezone)).first<{ id: number; title: string }>();
  if (!call) return reply(false, 'This call for artists has closed.');
  const name = str('name');
  const email = str('email').toLowerCase();
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return reply(false, 'Please give your name and a valid email address.');
  const recent = await db.prepare(`SELECT COUNT(*) AS n FROM applications WHERE email = ? AND created_at > datetime('now', '-1 hour')`).bind(email).first<{ n: number }>();
  if ((recent?.n ?? 0) >= 3) return reply(false, 'We have already received your application. Thank you!');

  const files = ([] as unknown[]).concat(b['images'] ?? []).filter((f): f is File => f instanceof File && f.size > 0);
  if (files.length > MAX_IMAGES) return reply(false, `Please send up to ${MAX_IMAGES} images.`);
  const keys: string[] = [];
  for (const f of files) {
    const type = safeUploadType(f.type, 'image');
    if (!type || f.size > MAX_IMAGE_BYTES) return reply(false, 'Images must be JPG, PNG or WebP and under 8 MB each.');
    if (!c.env.UPLOADS) continue;
    const key = `applications/${call.id}/${crypto.randomUUID()}`;
    await c.env.UPLOADS.put(key, f.stream(), { httpMetadata: { contentType: type } });
    keys.push(key);
  }
  await db.prepare('INSERT INTO applications (call_id, name, email, phone, town, website, medium, works_count, price_range, statement, image_keys) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(call.id, name, email, str('phone') || null, str('town') || null, /^https?:\/\//.test(str('website')) ? str('website') : null, str('medium') || null, str('works_count') || null, str('price_range') || null, str('statement') || null, JSON.stringify(keys)).run();
  await sendTemplate(c.env, s, email, 'application_received', { name, call: call.title });
  await sendEmail(c.env, s, await recipientsFor(db, s.alerts.applications), `New application: ${name}, ${call.title}`, `${name} has applied for ${call.title}.\n\nReview it: ${c.env.BASE_URL}/committee/applications?call=${call.id}`);
  return reply(true, 'Thank you, your application has been received. We have emailed you a confirmation.');
});
