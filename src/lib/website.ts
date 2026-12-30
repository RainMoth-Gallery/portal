// What the portal puts on rainmoth.org: events, and the opening hours and closures.
import { Document, parseDocument, Scalar, isMap } from 'yaml';
import type { Bindings } from '../env';
import type { Settings } from './defaults';
import { prettyDate, today } from './time';
import { readFile, readFolder, saveFiles, websiteConnected, checkConnection } from './github';

export const EVENTS_DIR = 'src/content/events';
export const HOURS_FILE = 'src/data/portal-hours.json';
/** Must match the choices in the website's admin page (.pages.yml). */
export const EVENT_TYPES = ['Exhibition opening', 'Artist talk', 'Workshop', 'Demonstration', 'Special event', 'Market', 'Other'];

export type EventData = { title: string; type: string; date: string; startTime: string; endTime: string; price: string; summary: string; bookingLink: string; image: string };
export const EMPTY_EVENT: EventData = { title: '', type: '', date: '', startTime: '', endTime: '', price: '', summary: '', bookingLink: '', image: '' };
const FIELDS = Object.keys(EMPTY_EVENT) as (keyof EventData)[];

const FRONT = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/;

/** Read an event file. Null if it can't be understood. */
export function readEvent(text: string): (EventData & { draft: boolean }) | null {
  const m = FRONT.exec(text);
  if (!m) return null;
  const doc = parseDocument(m[1]);
  if (doc.errors.length || !isMap(doc.contents)) return null;
  const raw = doc.toJS() as Record<string, unknown>;
  const out = { ...EMPTY_EVENT, draft: raw.draft === true };
  for (const k of FIELDS) out[k] = raw[k] == null ? '' : String(raw[k]);
  out.date = out.date.slice(0, 10);
  for (const k of ['startTime', 'endTime'] as const) if (/^\d:/.test(out[k])) out[k] = `0${out[k]}`; // 9:00 → 09:00
  return out;
}

/** Write an event file. When changing one, anything the portal doesn't know about is kept. */
export function writeEvent(before: string | null, e: EventData): string {
  const m = before == null ? null : FRONT.exec(before);
  const doc = m ? parseDocument(m[1]) : new Document({});
  for (const k of FIELDS) {
    if (!e[k] && !doc.has(k)) continue;
    // Always in quotes: a title like "2027-01-01" or "No" must stay plain text. The date is the exception.
    const v = new Scalar(e[k]);
    v.type = k === 'date' ? 'PLAIN' : 'QUOTE_DOUBLE';
    doc.set(k, v);
  }
  if (!doc.has('draft')) doc.set('draft', false);
  return `---\n${doc.toString({ lineWidth: 0 })}---\n${m?.[2] ?? ''}`;
}

/** Events on the website from today on. Throws if the website can't be read, or takes too long. */
export async function upcomingEvents(env: Bindings, s: Settings, now: string, waitMs = 5000): Promise<(EventData & { file: string })[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('The website took too long to answer')), waitMs); });
  const files = await Promise.race([readFolder(env, s, EVENTS_DIR), late]).finally(() => clearTimeout(timer));
  return files
    .filter((f) => f.name.endsWith('.md') && !f.name.startsWith('sample-'))
    .flatMap((f) => { const e = readEvent(f.text); return e && !e.draft && e.date >= now ? [{ ...e, file: f.name }] : []; });
}

const realDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export type Step = 'title' | 'type' | 'when' | 'about' | 'cost' | 'photo';

/** What's wrong with the answers to one question, in plain words, or null. */
export function checkStep(step: Step, e: EventData, now: string): string | null {
  switch (step) {
    case 'title': return !e.title ? 'Please type a name for the event.' : e.title.length > 120 ? 'That name is too long. Please make it shorter.' : null;
    case 'type': return EVENT_TYPES.includes(e.type) ? null : 'Please choose one.';
    case 'when':
      if (!realDate(e.date)) return 'Please choose a date.';
      if (e.date < now) return 'That date has already passed. Please check it.';
      if (!TIME.test(e.startTime)) return 'Please choose a start time.';
      if (e.endTime && !TIME.test(e.endTime)) return 'Please check the finish time.';
      return e.endTime && e.endTime <= e.startTime ? 'The finish time is before the start time. Please check them.' : null;
    case 'about': return !e.summary ? 'Please write a sentence or two about it.' : e.summary.length > 1000 ? 'That is too long. Please make it shorter.' : null;
    case 'cost':
      if (e.price.length > 80) return 'Please make the price shorter.';
      return e.bookingLink && !webAddress(e.bookingLink) ? 'That web address doesn’t look right. It should start with https://' : null;
    case 'photo': return null;
  }
}

/** Only ordinary web addresses: this ends up as a button on the website. */
export function webAddress(v: string): boolean {
  try {
    const u = new URL(v);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.hostname.includes('.') && !u.username;
  } catch {
    return false;
  }
}

export function slug(title: string): string {
  return title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').slice(0, 60).replace(/^-+|-+$/g, '') || 'event';
}

/** The phone shrinks each photo and re-saves it as a JPEG, which also removes where it was taken. Refuse anything else. */
export function cleanJpeg(b: Uint8Array): boolean {
  if (b.length < 100 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return false;
  for (let i = 2; i < Math.min(b.length - 5, 65536); i++) if (b[i] === 0x45 && b[i + 1] === 0x78 && b[i + 2] === 0x69 && b[i + 3] === 0x66 && b[i + 4] === 0) return false;
  return true;
}

// ---------- Opening hours and closures ----------
export type ClosureRow = { date_from: string; date_to: string; reason: string; show_banner: number };
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const minusDays = (d: string, n: number) => new Date(Date.parse(d) - n * 86400000).toISOString().slice(0, 10);

export function closureMessage(c: ClosureRow): string {
  const when = c.date_from === c.date_to ? `on ${prettyDate(c.date_from, true)}` : `from ${prettyDate(c.date_from, true)} to ${prettyDate(c.date_to, true)}`;
  return `The gallery is closed ${when} (${c.reason.trim().replace(/[.\s]+$/, '')}).`;
}

/** Everything the website shows about being open. Closures without the banner ticked stay private: the website's files are public. */
export function hoursForWebsite(s: Settings, closures: ClosureRow[], now: string) {
  return {
    hours: [1, 2, 3, 4, 5, 6, 0].map((i) => {
      const d = s.hours[i];
      const open = !!d?.open && d.shifts.length > 0;
      return { day: DAYS[i], closed: !open, open: open ? d.shifts.map((x) => x.start).sort()[0] : '', close: open ? d.shifts.map((x) => x.end).sort().at(-1)! : '' };
    }),
    closures: closures.filter((c) => c.show_banner && c.date_to >= now).map((c) => ({ from: c.date_from, to: c.date_to, showFrom: minusDays(c.date_from, s.website.banner_days), message: closureMessage(c) })),
    extraOpenings: s.extras.filter((x) => x.public && x.date >= now && !closures.some((c) => x.date >= c.date_from && x.date <= c.date_to)).map((x) => ({ date: x.date, name: x.label, from: x.start, to: x.end })),
  };
}

export async function getState(db: D1Database, key: string): Promise<string | null> {
  return (await db.prepare('SELECT value FROM website_state WHERE key = ?').bind(key).first<{ value: string | null }>())?.value ?? null;
}
export async function setState(db: D1Database, key: string, value: string | null) {
  await db.prepare('INSERT INTO website_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, value).run();
}

/** Send the hours and closures to the website when they have changed. Runs every 5 minutes. Returns true if something was sent. */
export async function syncHours(env: Bindings, s: Settings): Promise<boolean> {
  if (!websiteConnected(env)) return false;
  const db = env.DB;
  const last = await getState(db, 'hours');
  if (!s.website.hours_on && (last === null || last === 'off')) return false;
  const now = today(s.gallery.timezone);
  const closures = (await db.prepare('SELECT date_from, date_to, reason, show_banner FROM closures WHERE date_to >= ? ORDER BY date_from').bind(now).all<ClosureRow>()).results ?? [];
  const target = `${s.website.repo}@${s.website.branch}`;
  const text = JSON.stringify(hoursForWebsite(s, closures, now), null, 2) + '\n';
  const state = s.website.hours_on ? `${target}\n${text}` : 'off';
  if (state === last) return false;
  try {
    if (s.website.hours_on) await saveFiles(env, s, 'Portal: opening hours and closures', [{ path: HOURS_FILE, text }]);
    else if ((await readFile(env, s, HOURS_FILE)) !== null) await saveFiles(env, s, 'Portal: stop using the portal’s hours', [{ path: HOURS_FILE, remove: true }]);
    await setState(db, 'hours', state);
    await setState(db, 'hours_error', null);
    return true;
  } catch (e) {
    await setState(db, 'hours_error', e instanceof Error ? e.message : 'Unknown problem');
    throw e;
  }
}

/** Once a day: check the portal can still reach the website, and clear out things nobody finished. */
export async function websiteDaily(env: Bindings, s: Settings) {
  const db = env.DB;
  const old = (await db.prepare(`SELECT id, photo_key FROM website_changes WHERE status = 'draft' AND updated_at < datetime('now', '-60 days') AND id NOT IN (SELECT change_id FROM calendar_entries WHERE change_id IS NOT NULL)`).all<{ id: number; photo_key: string | null }>()).results ?? [];
  for (const r of old) {
    if (r.photo_key) await env.UPLOADS?.delete(r.photo_key);
    await db.prepare('DELETE FROM website_changes WHERE id = ?').bind(r.id).run();
  }
  // Photos chosen in "Add to calendar" by someone who didn't finish.
  if (env.UPLOADS) {
    const waiting = (await env.UPLOADS.list({ prefix: 'website/add-' })).objects.filter((o) => Date.now() - o.uploaded.getTime() > 2 * 86400000);
    for (const o of waiting) {
      if (!(await db.prepare('SELECT 1 FROM website_changes WHERE photo_key = ?').bind(o.key).first())) await env.UPLOADS.delete(o.key);
    }
  }
  if (!websiteConnected(env)) return;
  try {
    await checkConnection(env, s);
    await setState(db, 'key_error', null);
  } catch (e) {
    await setState(db, 'key_error', e instanceof Error ? e.message : 'Unknown problem');
  }
}
