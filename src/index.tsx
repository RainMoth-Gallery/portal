import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { csrf } from 'hono/csrf';
import { contextStorage } from 'hono/context-storage';
import { getCookie } from 'hono/cookie';
import { HTTPException } from 'hono/http-exception';
import type { AppEnv, Bindings } from './env';
import { loadContext } from './lib/auth';
import { auth } from './routes/auth';
import { publicApi } from './routes/public';
import { sales } from './routes/sales';
import { desk } from './routes/desk';
import { settingsRoutes } from './routes/settings';
import { committee } from './routes/committee';
import { members } from './routes/members';
import { people, committeeSearch } from './routes/people';
import { artist } from './routes/artist';
import { phone } from './routes/phone';
import { runJobs } from './lib/jobs';

const app = new Hono<AppEnv>();

app.use('*', secureHeaders({
  contentSecurityPolicy: {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'", "'unsafe-inline'"],
    styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
    fontSrc: ["'self'", 'https://fonts.gstatic.com'],
    imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
    mediaSrc: ["'self'", 'blob:'],
    formAction: ["'self'"],
    frameAncestors: ["'none'"],
  },
  crossOriginResourcePolicy: false,
}));

// Refuse to run live without the secrets that protect sign-in.
app.use('*', async (c, next) => {
  if (c.env.DEMO_MODE !== 'true' && c.env.BASE_URL?.startsWith('https://') && !c.env.SESSION_SECRET) {
    return c.text('The portal is not fully set up yet (SESSION_SECRET is missing).', 503);
  }
  await next();
});

// Public uploads (checklist photos). Everything else in R2 is private and served through committee routes.
app.get('/media/*', async (c) => {
  const key = new URL(c.req.url).pathname.slice(1);
  if (!key.startsWith('media/') || !c.env.UPLOADS) return c.notFound();
  const obj = await c.env.UPLOADS.get(key);
  if (!obj) return c.notFound();
  return new Response(obj.body, { headers: { 'content-type': obj.httpMetadata?.contentType ?? 'image/jpeg', 'cache-control': 'public, max-age=86400' } });
});

app.get('/healthz', (c) => c.text('ok'));

// The old address: send phones and computers to the main address. A registered desk tablet
// stays on the old address (its registration is tied to it), and so do the tablet's pages.
app.use('*', async (c, next) => {
  const url = new URL(c.req.url);
  const main = c.env.BASE_URL ? new URL(c.env.BASE_URL) : null;
  if (main && url.hostname === 'volunteers.rainmoth.org' && main.hostname !== url.hostname && c.req.method === 'GET'
    && !getCookie(c, 'rm_device') && !url.pathname.startsWith('/desk') && !url.pathname.startsWith('/api/')) {
    return c.redirect(`${main.origin}${url.pathname}${url.search}`, 301);
  }
  await next();
});

app.use('*', contextStorage());
app.use('*', loadContext);
// Forms must come from the portal itself. The public application form is the one exception.
// "Stop these emails" is protected by its signed link instead, so mail apps' one-click unsubscribe works.
app.use('*', async (c, next) => {
  const path = new URL(c.req.url).pathname;
  return path.startsWith('/api/public/') || path === '/emails/stop' ? next() : csrf()(c, next);
});

app.route('/api/public', publicApi);
app.route('/', auth);
app.route('/desk/sales', sales);
app.route('/desk', desk);
app.route('/committee/settings', settingsRoutes);
app.route('/committee/members', members);
app.route('/committee/people', people);
app.route('/committee/search', committeeSearch);
app.route('/committee', committee);
app.route('/artist', artist);
app.route('/', phone); // last: its sign-in check covers everything not matched above

app.notFound((c) => c.html('<!doctype html><link rel="stylesheet" href="/styles.css"><main class="center-page"><h1>Page not found</h1><a class="btn" href="/">Back to start</a></main>', 404));
app.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse();
  console.error(err);
  return c.html('<!doctype html><link rel="stylesheet" href="/styles.css"><main class="center-page"><h1>Something went wrong</h1><p>Nothing you did was lost before this point. Please go back and try again, or tell the committee if it keeps happening.</p><a class="btn" href="/">Back to start</a></main>', 500);
});

export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledEvent, env: Bindings, ctx: ExecutionContext) {
    ctx.waitUntil(runJobs(env).then((log) => log.length && console.log('jobs:', log.join(', '))));
  },
};

export { app };
