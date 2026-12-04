import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { AppEnv, Person, Device } from '../env';
import { loadSettings } from './settings';
import { sha256, hmac, randomToken, timingSafeEqual } from './crypto';
import { isoIn, isoNow } from './time';
import type { Settings } from './defaults';

const SESSION_COOKIE = 'rm_session';
const DEVICE_COOKIE = 'rm_device';
const PIN_COOKIE = 'rm_pin';
const SESSION_DAYS = 90;
const PIN_MINUTES = 10;

type PersonRow = Omit<Person, 'roles' | 'tips_hidden'> & { roles: string; tips_hidden: string };

export function rowToPerson(r: PersonRow): Person {
  return { ...r, roles: safeJson(r.roles, ['volunteer']), tips_hidden: safeJson(r.tips_hidden, []) };
}

function safeJson<T>(s: string | null, fallback: T): T {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
}

export async function getPerson(db: D1Database, id: number | null | undefined): Promise<Person | null> {
  if (!id) return null;
  const r = await db.prepare('SELECT id, name, email, phone, roles, active, inducted, tips_hidden FROM people WHERE id = ?').bind(id).first<PersonRow>();
  return r ? rowToPerson(r) : null;
}

/** Permissions come from the roles map in settings, so new roles need no code. */
export function permissionsOf(person: Person | null, settings: Settings): Set<string> {
  const set = new Set<string>();
  if (!person || !person.active) return set;
  for (const role of person.roles) for (const p of settings.roles[role] ?? []) set.add(p);
  return set;
}

export function can(c: Context<AppEnv>, perm: string, who: Person | null = c.get('person')): boolean {
  return permissionsOf(who, c.get('settings')).has(perm);
}

/** Loads settings, signed-in person, registered tablet, desk person and PIN person for every request. */
export const loadContext: MiddlewareHandler<AppEnv> = async (c, next) => {
  const db = c.env.DB;
  c.set('settings', await loadSettings(db));
  c.set('demo', c.env.DEMO_MODE === 'true');
  c.set('person', null);
  c.set('device', null);
  c.set('deskPerson', null);
  c.set('onShift', []);
  c.set('pinPerson', null);

  const sess = getCookie(c, SESSION_COOKIE);
  if (sess) {
    const row = await db
      .prepare(`SELECT person_id FROM sessions WHERE id = ? AND expires_at > datetime('now')`)
      .bind(await sha256(sess))
      .first<{ person_id: number }>();
    const person = await getPerson(db, row?.person_id);
    if (person?.active) c.set('person', person);
  }

  const dev = getCookie(c, DEVICE_COOKIE);
  if (dev) {
    const d = await db
      .prepare('SELECT id, name, current_person_id FROM devices WHERE key_hash = ? AND revoked_at IS NULL')
      .bind(await sha256(dev))
      .first<Device>();
    if (d) {
      c.set('device', d);
      await setTeam(c, db, d.id);
      await db.prepare(`UPDATE devices SET last_used_at = datetime('now') WHERE id = ?`).bind(d.id).run();
      setDeviceCookie(c, dev); // keep the tablet registered while it is in use
    }
  }

  // Demo mode: everything is unlocked so the committee can click through every screen.
  // Pages show a small note saying who will really have access.
  if (c.get('demo')) {
    if (!c.get('person')) {
      const row = await db.prepare(`SELECT id FROM people WHERE active = 1 AND roles LIKE '%"committee"%' ORDER BY id LIMIT 1`).first<{ id: number }>();
      c.set('person', await getPerson(db, row?.id));
    }
    if (!c.get('device')) {
      const d = await db.prepare('SELECT id, name, current_person_id FROM devices WHERE revoked_at IS NULL ORDER BY id LIMIT 1').first<Device>();
      if (d) {
        c.set('device', d);
        await setTeam(c, db, d.id);
      }
    }
  }

  const pin = getCookie(c, PIN_COOKIE);
  if (pin && c.get('device')) {
    const [pid, exp, sig] = pin.split('.');
    const secret = c.env.SESSION_SECRET ?? 'dev-secret';
    if (Number(exp) > Date.now() && timingSafeEqual(sig ?? '', await hmac(secret, `${pid}.${exp}.${c.get('device')!.id}`))) {
      c.set('pinPerson', await getPerson(db, Number(pid)));
    }
  }
  await next();
};

/** Everyone on shift on this tablet = everyone with an open shift record, in arrival order. */
async function setTeam(c: Context<AppEnv>, db: D1Database, deviceId: number) {
  const rows = (await db.prepare(`SELECT p.* FROM shift_logs l JOIN people p ON p.id = l.person_id WHERE l.device_id = ? AND l.ended_at IS NULL GROUP BY p.id ORDER BY MIN(l.started_at)`).bind(deviceId).all<PersonRow>()).results ?? [];
  const team = rows.map(rowToPerson);
  c.set('onShift', team);
  c.set('deskPerson', team[team.length - 1] ?? null);
}

export async function startSession(c: Context<AppEnv>, personId: number) {
  const token = randomToken();
  await c.env.DB.prepare('INSERT INTO sessions (id, person_id, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256(token), personId, isoIn(SESSION_DAYS * 24 * 60))
    .run();
  await c.env.DB.prepare(`UPDATE people SET last_seen_at = datetime('now') WHERE id = ?`).bind(personId).run();
  setCookie(c, SESSION_COOKIE, token, { httpOnly: true, secure: secureCookies(c), sameSite: 'Lax', path: '/', maxAge: SESSION_DAYS * 86400 });
}

export async function endSession(c: Context<AppEnv>) {
  const sess = getCookie(c, SESSION_COOKIE);
  if (sess) await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha256(sess)).run();
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
}

/** Sign out a person everywhere (used when access is removed). */
export async function endAllSessions(db: D1Database, personId: number) {
  await db.prepare('DELETE FROM sessions WHERE person_id = ?').bind(personId).run();
}

export async function createLoginToken(db: D1Database, personId: number, minutes = 15): Promise<string> {
  const token = randomToken();
  await db.prepare('INSERT INTO login_tokens (token_hash, person_id, expires_at) VALUES (?, ?, ?)').bind(await sha256(token), personId, isoIn(minutes)).run();
  return token;
}

export async function useLoginToken(db: D1Database, token: string): Promise<number | null> {
  const h = await sha256(token);
  const row = await db
    .prepare(`SELECT person_id FROM login_tokens WHERE token_hash = ? AND used_at IS NULL AND expires_at > datetime('now')`)
    .bind(h)
    .first<{ person_id: number }>();
  if (!row) return null;
  await db.prepare('UPDATE login_tokens SET used_at = ? WHERE token_hash = ?').bind(isoNow(), h).run();
  return row.person_id;
}

export function setDeviceCookie(c: Context<AppEnv>, key: string) {
  setCookie(c, DEVICE_COOKIE, key, { httpOnly: true, secure: secureCookies(c), sameSite: 'Lax', path: '/', maxAge: 400 * 86400 }); // browsers cap cookies at 400 days; renewed on every visit
}

export async function setPinCookie(c: Context<AppEnv>, personId: number) {
  const device = c.get('device');
  if (!device) return;
  const exp = Date.now() + PIN_MINUTES * 60000;
  const sig = await hmac(c.env.SESSION_SECRET ?? 'dev-secret', `${personId}.${exp}.${device.id}`);
  setCookie(c, PIN_COOKIE, `${personId}.${exp}.${sig}`, { httpOnly: true, secure: secureCookies(c), sameSite: 'Strict', path: '/', maxAge: PIN_MINUTES * 60 });
}

export function clearPinCookie(c: Context<AppEnv>) {
  deleteCookie(c, PIN_COOKIE, { path: '/' });
}

function secureCookies(c: Context<AppEnv>) {
  return new URL(c.req.url).protocol === 'https:';
}

// ---- Guards ----

export const requireSignIn: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get('person')) return c.redirect('/sign-in?next=' + encodeURIComponent(new URL(c.req.url).pathname));
  await next();
};

export const requirePerm = (perm: string): MiddlewareHandler<AppEnv> => async (c, next) => {
  if (!c.get('person')) return c.redirect('/sign-in?next=' + encodeURIComponent(new URL(c.req.url).pathname));
  if (!can(c, perm)) return c.html(denied('You don’t have access to this page.'), 403);
  await next();
};

/** Tablet-only pages: must be a registered gallery tablet. */
export const requireDevice: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get('device')) return c.html(denied('This is only available on the front desk tablet.'), 403);
  await next();
};

function denied(msg: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/styles.css"><title>Not available</title></head><body><main class="center-page"><h1>Not available here</h1><p>${msg}</p><a class="btn" href="/">Back to start</a></main></body></html>`;
}
