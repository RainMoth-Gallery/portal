import type { Bindings } from '../env';
import type { Settings } from './defaults';

type TemplateKey = Exclude<keyof Settings['emails'], 'from_name' | 'from_address' | 'reply_to'>;

/** Fill {{placeholders}} in a committee-editable template. */
export function fill(text: string, vars: Record<string, string | number>): string {
  return text.replace(/\{\{(\w+)\}\}/g, (_, k) => (k in vars ? String(vars[k]) : ''));
}

/**
 * Send an email using a committee-editable template. Uses Resend when RESEND_API_KEY is set;
 * otherwise logs it (local development).
 */
export async function sendTemplate(env: Bindings, settings: Settings, to: string | string[], key: TemplateKey, vars: Record<string, string | number>) {
  const tpl = settings.emails[key] as { subject: string; body: string };
  return sendEmail(env, settings, to, fill(tpl.subject, vars), fill(tpl.body, vars));
}

export async function sendEmail(env: Bindings, settings: Settings, to: string | string[], subject: string, text: string) {
  const recipients = (Array.isArray(to) ? to : [to]).filter(Boolean);
  if (!recipients.length) return { ok: false, reason: 'no recipients' };
  const from = `${settings.emails.from_name} <${settings.emails.from_address}>`;
  if (!env.RESEND_API_KEY) {
    console.log(`[email:dev] to=${recipients.join(',')} subject=${subject}\n${text}`);
    return { ok: true, dev: true };
  }
  // Send one email per recipient so addresses are never exposed to each other.
  for (const r of recipients) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [r], reply_to: settings.emails.reply_to, subject, text }),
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
