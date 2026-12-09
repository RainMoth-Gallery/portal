import type { Bindings } from '../env';
import type { Settings } from './defaults';
import { hmac, timingSafeEqual } from './crypto';

/**
 * Emails people can turn off in My email settings (or with the link at the bottom of each one).
 * Everything else is always sent: sign-in, membership and payments, artwork, and messages about
 * the person's own shift. Committee alerts go by role, so they are changed by changing roles.
 */
export const OPTIONAL_EMAILS = [
  { key: 'reminder', area: 'volunteer', label: 'Shift reminder', hint: 'The day before each of your shifts' },
  { key: 'swap', area: 'volunteer', label: 'Swap requests', hint: 'When another volunteer asks someone to take their shift' },
  { key: 'empty_shifts', area: 'volunteer', label: 'Monthly empty shifts', hint: 'Once a month, the shifts that still need someone' },
  { key: 'one_off', area: 'volunteer', label: 'One-off shifts', hint: 'When the committee adds an extra shift, like late night shopping or a bus group' },
  { key: 'urgent', area: 'volunteer', label: 'Urgent: nobody on tomorrow', hint: 'When the gallery has nobody rostered for the next day' },
  { key: 'must_read', area: 'volunteer', label: 'Must-read reminders', hint: 'When the committee marks a guide as must-read and you have not read it' },
  { key: 'closures', area: 'volunteer', label: 'Gallery closed on your shift day', hint: 'When the committee closes the gallery on a day you are rostered' },
  { key: 'weekly_digest', area: 'committee', label: 'Weekly summary', hint: 'Monday morning: the week in review' },
] as const;
export type OptionalEmail = (typeof OPTIONAL_EMAILS)[number]['key'];

export function parsePrefs(json: string | null | undefined): Record<string, boolean> {
  try {
    const v = JSON.parse(json ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/** Drop anyone who has turned this kind of email off. Addresses that aren't a person stay. */
export async function wantsEmail(db: D1Database, emails: string[], kind: OptionalEmail): Promise<string[]> {
  if (!emails.length) return emails;
  const rows = (await db.prepare(`SELECT email, email_prefs FROM people WHERE email IS NOT NULL AND email_prefs != '{}'`).all<{ email: string; email_prefs: string }>()).results ?? [];
  const off = new Set(rows.filter((r) => parsePrefs(r.email_prefs)[kind] === false).map((r) => r.email.toLowerCase()));
  return emails.filter((e) => !off.has(e.toLowerCase()));
}

async function stopSig(env: Bindings, email: string, kind: string) {
  return hmac(env.SESSION_SECRET ?? 'dev-secret', `stop:${email.toLowerCase()}:${kind}`);
}

export async function stopLink(env: Bindings, email: string, kind: OptionalEmail) {
  return `${env.BASE_URL}/emails/stop?e=${encodeURIComponent(email.toLowerCase())}&k=${kind}&s=${await stopSig(env, email, kind)}`;
}

export async function checkStopLink(env: Bindings, email: string, kind: string, sig: string) {
  return !!email && OPTIONAL_EMAILS.some((o) => o.key === kind) && timingSafeEqual(sig, await stopSig(env, email, kind));
}

type SendOpts = { optional?: OptionalEmail };

type TemplateKey = Exclude<keyof Settings['emails'], 'from_name' | 'from_address' | 'reply_to'>;

/** Fill {{placeholders}} in a committee-editable template. */
export function fill(text: string, vars: Record<string, string | number>): string {
  return text.replace(/\{\{(\w+)\}\}/g, (_, k) => (k in vars ? String(vars[k]) : ''));
}

/**
 * Send an email using a committee-editable template. Uses Resend when RESEND_API_KEY is set;
 * otherwise logs it (local development).
 */
export async function sendTemplate(env: Bindings, settings: Settings, to: string | string[], key: TemplateKey, vars: Record<string, string | number>, opts: SendOpts = {}) {
  const tpl = settings.emails[key] as { subject: string; body: string };
  return sendEmail(env, settings, to, fill(tpl.subject, vars), fill(tpl.body, vars), opts);
}

export async function sendEmail(env: Bindings, settings: Settings, to: string | string[], subject: string, text: string, opts: SendOpts = {}) {
  let recipients = (Array.isArray(to) ? to : [to]).filter(Boolean);
  if (opts.optional) recipients = await wantsEmail(env.DB, recipients, opts.optional);
  if (!recipients.length) return { ok: false, reason: 'no recipients' };
  const from = `${settings.emails.from_name} <${settings.emails.from_address}>`;
  // Send one email per recipient so addresses are never exposed to each other.
  for (const r of recipients) {
    let body = text;
    let headers: Record<string, string> | undefined;
    if (opts.optional) {
      const stop = await stopLink(env, r, opts.optional);
      const label = OPTIONAL_EMAILS.find((o) => o.key === opts.optional)!.label;
      body += `\n\n--\nTo stop "${label}" emails: ${stop}\nAll your email settings: ${env.BASE_URL}/settings`;
      headers = { 'List-Unsubscribe': `<${stop}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' };
    }
    if (!env.RESEND_API_KEY) {
      console.log(`[email:dev] to=${r} subject=${subject}\n${body}`);
      continue;
    }
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [r], reply_to: settings.emails.reply_to, subject, text: body, ...(headers ? { headers } : {}) }),
    });
    if (!res.ok) console.error('email failed', r, res.status, await res.text());
  }
  return { ok: true };
}

/** Everyone with any of the given roles (or literal email addresses). */
export async function recipientsFor(db: D1Database, targets: string[]): Promise<string[]> {
  const emails = new Set<string>();
  const roles = targets.filter((t) => !t.includes('@'));
  targets.filter((t) => t.includes('@')).forEach((e) => emails.add(e));
  if (roles.length) {
    const rows = await db.prepare(`SELECT email, roles FROM people WHERE active = 1 AND email IS NOT NULL`).all<{ email: string; roles: string }>();
    for (const r of rows.results ?? []) {
      let rs: string[] = [];
      try {
        rs = JSON.parse(r.roles);
      } catch {}
      if (rs.some((x) => roles.includes(x))) emails.add(r.email);
    }
  }
  return [...emails];
}
