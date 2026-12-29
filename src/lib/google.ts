// Google Drive / Sheets — used for the committee's read-only mirror of the database,
// guides (Google Docs) and exports. Nothing here is tied to an account: the root folder
// ID and OAuth credentials come from config and secrets.
import type { Bindings } from '../env';
import { sanitizeHtml } from './sanitize';

const MIRROR_SPREADSHEET = 'Rain Moth Portal data';
const DATA_FOLDER = 'Data';

/** The one Drive folder everything lives in: set in Settings, or as a fallback the GOOGLE_DRIVE_ROOT_FOLDER_ID variable. */
export function driveRoot(env: Bindings, settings?: { google?: { drive_folder_id?: string } }): string {
  return (settings?.google?.drive_folder_id || env.GOOGLE_DRIVE_ROOT_FOLDER_ID || '').trim();
}

export function googleConfigured(env: Bindings, settings?: { google?: { drive_folder_id?: string } }): boolean {
  return !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REFRESH_TOKEN && driveRoot(env, settings));
}

/** Pull a folder ID out of a pasted Drive link, or return the text as-is. */
export function folderIdFrom(input: string): string {
  const m = input.match(/folders\/([A-Za-z0-9_-]{10,})/) ?? input.match(/[?&]id=([A-Za-z0-9_-]{10,})/);
  return (m?.[1] ?? input).trim();
}

async function accessToken(env: Bindings): Promise<string> {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
      refresh_token: env.GOOGLE_REFRESH_TOKEN!,
      grant_type: 'refresh_token',
    }),
  });
  if (!res.ok) throw new Error(`Google token error ${res.status}`);
  return ((await res.json()) as { access_token: string }).access_token;
}

async function g<T>(token: string, url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) } });
  if (!res.ok) throw new Error(`Google API ${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
}

/** Find a file/folder by name inside a parent folder; create it if missing. Never touches Drive root. */
export async function findOrCreate(token: string, parentId: string, name: string, mimeType: string): Promise<string> {
  const q = encodeURIComponent(`name = '${name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}' and '${parentId}' in parents and mimeType = '${mimeType}' and trashed = false`);
  const found = await g<{ files: { id: string }[] }>(token, `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)`);
  if (found.files[0]) return found.files[0].id;
  const created = await g<{ id: string }>(token, 'https://www.googleapis.com/drive/v3/files', {
    method: 'POST',
    body: JSON.stringify({ name, mimeType, parents: [parentId] }),
  });
  return created.id;
}

// Tables mirrored to Sheets for the committee. Sensitive columns are left out on purpose.
const MIRROR: Record<string, string> = {
  People: 'SELECT id, name, email, phone, roles, active, inducted, created_at FROM people',
  Roster: `SELECT s.date, s.slot, p.name, s.source FROM shift_signups s JOIN people p ON p.id = s.person_id ORDER BY s.date, s.slot`,
  Shifts: `SELECT l.date, l.slot, p.name, l.joined_as, l.started_at, l.ended_at, l.end_kind, (SELECT name FROM people WHERE id = l.ended_by) AS ended_by, l.float_counted_cents/100.0 AS float, l.cash_counted_cents/100.0 AS cash_counted,
             l.cash_expected_cents/100.0 AS cash_expected, l.eftpos_slip_cents/100.0 AS eftpos_slip, l.eftpos_expected_cents/100.0 AS eftpos_expected, l.diff_note
           FROM shift_logs l JOIN people p ON p.id = l.person_id ORDER BY l.date DESC`,
  Visitors: 'SELECT date, at, people_count, origin, reason, enquiry, source FROM visitor_entries ORDER BY at DESC',
  Sales: 'SELECT id, date, at, total_cents/100.0 AS total, method, on_shift, status, fix_reason FROM sales ORDER BY at DESC',
  'Sale lines': 'SELECT sale_id, description, price_cents/100.0 AS price, qty, red_dot, collect_after, collected_at FROM sale_lines ORDER BY sale_id DESC',
  'Cash tin': 'SELECT at, kind, amount_cents/100.0 AS amount, ref, note FROM cash_movements ORDER BY at DESC',
  Items: 'SELECT code, kind, title, medium, price_cents/100.0 AS price, commission_pct, qty, status FROM items ORDER BY code',
  Messages: 'SELECT created_at, audience, body, done_at FROM messages WHERE deleted_at IS NULL ORDER BY created_at DESC',
  Reports: 'SELECT created_at, kind, description, location, status, status_note FROM reports ORDER BY created_at DESC',
  Applications: 'SELECT created_at, call_id, name, email, medium, works_count, price_range, status FROM applications ORDER BY created_at DESC',
  Members: 'SELECT member_no, name, email, phone, address, town, type, applied_at, meeting_date, nominated_by, seconded_by, paid_until, honorary, ended_at, end_kind, end_reason FROM members ORDER BY name',
  'Membership payments': 'SELECT m.member_no, m.name, p.paid_on, p.amount_cents/100.0 AS amount, p.method, p.period_from, p.period_to, p.reference, p.sale_id, p.reversed_at FROM membership_payments p JOIN members m ON m.id = p.member_id ORDER BY p.paid_on DESC',
  'Friends of the Rain Moth': 'SELECT first_name, email, postcode, source, created_at, unsubscribed_at FROM mailing_list ORDER BY created_at DESC',
  Settings: 'SELECT key, value, updated_at FROM settings',
};

/** Rewrite the mirror spreadsheet from D1. D1 is always the source of truth. */
export async function mirrorToSheets(env: Bindings, settings?: { google?: { drive_folder_id?: string } }): Promise<{ ok: boolean; message: string }> {
  if (!googleConfigured(env, settings)) return { ok: false, message: 'Google not configured' };
  const token = await accessToken(env);
  const data = await findOrCreate(token, driveRoot(env, settings), DATA_FOLDER, 'application/vnd.google-apps.folder');
  const sheetId = await findOrCreate(token, data, MIRROR_SPREADSHEET, 'application/vnd.google-apps.spreadsheet');
  const meta = await g<{ sheets: { properties: { title: string } }[] }>(token, `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}?fields=sheets.properties.title`);
  const have = new Set(meta.sheets.map((s) => s.properties.title));
  const add = Object.keys(MIRROR).filter((t) => !have.has(t)).map((title) => ({ addSheet: { properties: { title } } }));
  if (add.length) await g(token, `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}:batchUpdate`, { method: 'POST', body: JSON.stringify({ requests: add }) });

  const valueRanges: { range: string; values: unknown[][] }[] = [];
  for (const [title, sql] of Object.entries(MIRROR)) {
    const rows = (await env.DB.prepare(sql).all<Record<string, unknown>>()).results ?? [];
    const cols = rows[0] ? Object.keys(rows[0]) : ['(empty)'];
    valueRanges.push({ range: `'${title}'!A1`, values: [cols, ...rows.map((r) => cols.map((c) => (r[c] ?? '') as unknown))] });
  }
  await g(token, `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values:batchClear`, {
    method: 'POST', body: JSON.stringify({ ranges: Object.keys(MIRROR).map((t) => `'${t}'`) }),
  });
  await g(token, `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values:batchUpdate`, {
    method: 'POST', body: JSON.stringify({ valueInputOption: 'RAW', data: valueRanges }),
  });
  await env.DB.prepare(`INSERT INTO mirror_state (table_name, last_synced_at) VALUES ('all', datetime('now'))
    ON CONFLICT(table_name) DO UPDATE SET last_synced_at = excluded.last_synced_at`).run();
  return { ok: true, message: `Mirrored ${Object.keys(MIRROR).length} tabs` };
}

/** List guide documents in the Guides folder (for the committee to link to guides). */
export async function listGuideDocs(env: Bindings, settings: { google?: { drive_folder_id?: string } }, subfolder: string): Promise<{ id: string; name: string; modifiedTime: string }[]> {
  if (!googleConfigured(env, settings)) return [];
  const token = await accessToken(env);
  const folder = await findOrCreate(token, driveRoot(env, settings), subfolder, 'application/vnd.google-apps.folder');
  const q = encodeURIComponent(`'${folder}' in parents and mimeType = 'application/vnd.google-apps.document' and trashed = false`);
  const r = await g<{ files: { id: string; name: string; modifiedTime: string }[] }>(token, `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime)&orderBy=name`);
  return r.files;
}

/** Export a guide Google Doc as HTML so it can be shown in large type in the portal. */
export async function fetchDocHtml(env: Bindings, docId: string): Promise<string> {
  const token = await accessToken(env);
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${docId}/export?mimeType=text/html`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Doc export ${res.status}`);
  const html = await res.text();
  // Keep only the body; strip scripts and inline styles for safety and our own styling.
  const body = html.match(/<body[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? html;
  return sanitizeHtml(body);
}
