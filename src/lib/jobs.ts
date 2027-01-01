// Scheduled jobs — run by the Cloudflare cron trigger every 5 minutes.
// Each alert is recorded in alerts_sent so it is only ever sent once.
import { clearOldHits } from './ratelimit';
import type { Bindings } from '../env';
import type { Settings } from './defaults';
import { loadSettings } from './settings';
import { nowParts, addDays, prettyDate, prettyTime, monthName, toMinutes, weekday } from './time';
import { buildRoster, materialiseRegulars, shiftsForDate } from './roster';
import { sendTemplate, sendEmail, recipientsFor, fill } from './email';
import { mirrorToSheets, googleConfigured } from './google';
import { money } from './money';
import { syncHours, websiteDaily } from './website';
import { type MemberRow, memberStatus, quote, lapseDate, howToPay, memberEvent } from './membership';

async function once(db: D1Database, key: string): Promise<boolean> {
  const r = await db.prepare('INSERT OR IGNORE INTO alerts_sent (key) VALUES (?)').bind(key).run();
  return (r.meta.changes ?? 0) > 0;
}

async function allVolunteerEmails(db: D1Database): Promise<{ id: number; name: string; email: string }[]> {
  const rows = (await db.prepare(`SELECT id, name, email, roles FROM people WHERE active = 1 AND email IS NOT NULL`).all<{ id: number; name: string; email: string; roles: string }>()).results ?? [];
  return rows.filter((r) => { try { return (JSON.parse(r.roles) as string[]).some((x) => x !== 'artist'); } catch { return false; } });
}

export async function runJobs(env: Bindings, at: Date = new Date()): Promise<string[]> {
  const db = env.DB;
  const s = await loadSettings(db);
  const tz = s.gallery.timezone;
  const n = nowParts(tz, at);
  const log: string[] = [];
  const link = (p: string) => `${env.BASE_URL}${p}`;

  // Daily: regular shifts → sign-ups
  if (await once(db, `regulars:${n.date}`)) {
    await materialiseRegulars(db, s);
    log.push('regulars');
  }

  // Gallery not opened: rostered shift started X minutes ago and nobody has tapped Start
  const closure = await db.prepare('SELECT reason FROM closures WHERE ? BETWEEN date_from AND date_to').bind(n.date).first();
  if (!closure) {
    for (const def of shiftsForDate(s, n.date)) {
      const late = n.minutes - toMinutes(def.start);
      if (late < s.roster.not_opened_minutes || n.minutes >= toMinutes(def.end)) continue;
      const started = await db.prepare(`SELECT 1 FROM shift_logs WHERE date = ? AND (slot = ? OR ended_at IS NULL)`).bind(n.date, def.id).first();
      if (started) continue;
      const rostered = (await db.prepare('SELECT p.name FROM shift_signups x JOIN people p ON p.id = x.person_id WHERE x.date = ? AND x.slot = ?').bind(n.date, def.id).all<{ name: string }>()).results ?? [];
      if (!(await once(db, `notopened:${n.date}:${def.id}`))) continue;
      await sendTemplate(env, s, await recipientsFor(db, s.alerts.not_opened), 'not_opened', { shift: `${prettyDate(n.date, true)} ${prettyTime(def.start)}–${prettyTime(def.end)}`, name: rostered.map((r) => r.name).join(', ') || 'Nobody' });
      log.push(`notopened ${def.id}`);
    }
  }

  // Lone volunteer: still on shift X minutes after the last shift of the day ended
  const open = (await db.prepare(`SELECT l.id, l.date, p.name FROM shift_logs l JOIN people p ON p.id = l.person_id WHERE l.ended_at IS NULL AND l.marked_safe_by IS NULL`).all<{ id: number; date: string; name: string }>()).results ?? [];
  for (const l of open) {
    const defs = shiftsForDate(s, l.date);
    const close = defs.length ? defs[defs.length - 1].end : '17:00';
    const minutesPast = l.date < n.date ? 24 * 60 : n.minutes - toMinutes(close);
    if (minutesPast < s.roster.lone_volunteer_minutes) continue;
    if (!(await once(db, `lone:${l.id}`))) continue;
    await sendTemplate(env, s, await recipientsFor(db, s.alerts.lone_volunteer), 'lone_volunteer', { name: l.name, close: prettyTime(close) });
    log.push(`lone ${l.id}`);
  }

  const tomorrow = addDays(n.date, 1);

  // Urgent: tomorrow's shifts with nobody at all rostered. A short-staffed shift can still open, and
  // calling that urgent too would teach people to ignore these.
  if (n.hour >= s.roster.urgent_email_hour && (await once(db, `urgent:${tomorrow}`))) {
    const [day] = await buildRoster(db, s, tomorrow, tomorrow);
    const empty = (day?.slots ?? []).filter((x) => x.open > 0 && !x.people.length);
    if (empty.length) {
      // One email listing every empty shift: one each would all carry the same subject and look like duplicates.
      const times = empty.map((x) => `${prettyTime(x.start)}–${prettyTime(x.end)}`);
      const last = times.pop()!;
      const shift = `${prettyDate(tomorrow, true)}, ${times.length ? `${times.join(', ')} and ${last}` : last}`;
      const take = (slot: string) => link(`/roster/take?date=${tomorrow}&slot=${slot}`);
      const links = empty.length === 1 ? take(empty[0].slot) : empty.map((x) => `\n${prettyTime(x.start)}–${prettyTime(x.end)}: ${take(x.slot)}`).join('');
      const people = await allVolunteerEmails(db);
      await sendTemplate(env, s, people.map((p) => p.email), 'urgent', { when: `tomorrow (${prettyDate(tomorrow)})`, shift, link: links }, { optional: 'urgent' });
      log.push(`urgent ${empty.length}`);
    }
  }

  // Reminders: everyone rostered tomorrow
  if (n.hour >= s.roster.reminder_email_hour && (await once(db, `reminders:${tomorrow}`))) {
    const [day] = await buildRoster(db, s, tomorrow, tomorrow);
    for (const x of day?.slots ?? []) {
      for (const p of x.people) {
        const person = await db.prepare('SELECT email FROM people WHERE id = ? AND active = 1').bind(p.id).first<{ email: string | null }>();
        if (!person?.email) continue;
        const vars = { name: p.name.split(' ')[0], when: `tomorrow`, shift: `${x.oneOff ? `${x.label}, ` : ''}${prettyDate(tomorrow, true)}, ${prettyTime(x.start)}–${prettyTime(x.end)}` };
        // Add the day's context (pageant, workshop) and any note on a one-off shift.
        const extra = [x.note ? `\n\n${x.note}` : '', day.whatsOn.length ? `\n\nAlso on that day:\n${day.whatsOn.map((t) => `- ${t}`).join('\n')}` : ''].join('');
        await sendEmail(env, s, person.email, fill(s.emails.reminder.subject, vars), fill(s.emails.reminder.body, vars) + extra, { optional: 'reminder' });
      }
    }
    log.push('reminders');
  }

  // Monthly: empty shifts next month
  if (Number(n.date.slice(8)) >= s.roster.monthly_email_day && n.hour >= 9) {
    const next = addDays(n.date.slice(0, 8) + '28', 7).slice(0, 8) + '01';
    if (await once(db, `monthly:${next.slice(0, 7)}`)) {
      const end = addDays(addDays(next.slice(0, 8) + '28', 7).slice(0, 8) + '01', -1);
      const days = await buildRoster(db, s, next, end);
      const empty = days.flatMap((d) => d.slots).filter((x) => x.open > 0);
      if (empty.length) {
        const list = empty.map((x) => `• ${prettyDate(x.date, true)}, ${prettyTime(x.start)}–${prettyTime(x.end)}`).join('\n');
        await sendTemplate(env, s, (await allVolunteerEmails(db)).map((p) => p.email), 'empty_shifts', { count: empty.length, month: monthName(next), list, link: link('/roster') }, { optional: 'empty_shifts' });
      }
      log.push(`monthly ${empty.length}`);
    }
  }

  // Must-read reminders, every N days per person
  const every = Math.max(1, s.guides.must_read_reminder_days);
  const period = Math.floor(at.getTime() / (every * 86400000));
  if (n.hour >= 10 && (await once(db, `mustread:${period}`))) {
    const guides = (await db.prepare('SELECT id, title, version FROM guides WHERE must_read = 1').all<{ id: number; title: string; version: number }>()).results ?? [];
    for (const p of await allVolunteerEmails(db)) {
      const unread: string[] = [];
      for (const g of guides) {
        const r = await db.prepare('SELECT version FROM guide_reads WHERE guide_id = ? AND person_id = ?').bind(g.id, p.id).first<{ version: number }>();
        if (!r || r.version < g.version) unread.push(g.title);
      }
      if (unread.length) await sendTemplate(env, s, p.email, 'must_read', { title: unread.join(', '), link: link('/guides') }, { optional: 'must_read' });
    }
    log.push('mustread');
  }

  // Weekly digest to the committee — Monday morning
  if (weekday(n.date) === 1 && n.hour >= 8 && (await once(db, `digest:${n.date}`))) {
    const from = addDays(n.date, -7);
    const v = (await db.prepare('SELECT COALESCE(SUM(people_count),0) AS n FROM visitor_entries WHERE date >= ? AND date < ?').bind(from, n.date).first<{ n: number }>())?.n ?? 0;
    const sales = (await db.prepare(`SELECT COALESCE(SUM(total_cents - voucher_cents),0) AS n, COUNT(*) AS k FROM sales WHERE status = 'ok' AND date >= ? AND date < ?`).bind(from, n.date).first<{ n: number; k: number }>()) ?? { n: 0, k: 0 };
    const days = await buildRoster(db, s, n.date, addDays(n.date, 13));
    const empty = days.flatMap((d) => d.slots).filter((x) => x.open > 0);
    const reports = (await db.prepare(`SELECT kind, description FROM reports WHERE created_at >= datetime('now', '-7 days')`).all<{ kind: string; description: string }>()).results ?? [];
    const apps = (await db.prepare(`SELECT COUNT(*) AS n FROM applications WHERE status = 'new'`).first<{ n: number }>())?.n ?? 0;
    const digest = [
      `Last week: ${v} visitors, ${sales.k} sales totalling ${money(sales.n)}.`,
      empty.length ? `Shifts still needing someone in the next 2 weeks (${empty.length}):\n${empty.map((x) => `• ${prettyDate(x.date)} ${prettyTime(x.start)}`).join('\n')}` : 'Every shift in the next 2 weeks is covered.',
      reports.length ? `Reported this week:\n${reports.map((r) => `• ${r.kind}: ${r.description.slice(0, 80)}`).join('\n')}` : '',
      apps ? `${apps} artist application(s) waiting for review.` : '',
      await (async () => {
        const waiting = (await db.prepare(`SELECT COUNT(*) AS n FROM members WHERE ended_at IS NULL AND declined_at IS NULL AND (approved_at IS NULL OR reinstate_pending = 1)`).first<{ n: number }>())?.n ?? 0;
        return waiting ? `${waiting} membership application(s) waiting for the committee.` : '';
      })(),
      `Committee page: ${link('/committee')}`,
    ].filter(Boolean).join('\n\n');
    await sendTemplate(env, s, await recipientsFor(db, ['committee']), 'weekly_digest', { digest }, { optional: 'weekly_digest' });
    log.push('digest');
  }

  // Membership: renewal reminders, overdue reminders, and recording when someone stops being a member (rule 9.3)
  if (n.hour >= 9 && (await once(db, `membership:${n.date}`))) {
    const ms = s.membership;
    const rows = (await db.prepare('SELECT * FROM members WHERE approved_at IS NOT NULL AND ended_at IS NULL AND declined_at IS NULL AND honorary = 0 AND paid_until IS NOT NULL').all<MemberRow>()).results ?? [];
    let due = 0, overdue = 0, lapsed = 0;
    for (const m of rows) {
      const st = memberStatus(m, n.date, ms.grace_months);
      const q = quote(s, m, n.date);
      const vars = { name: m.name.split(' ')[0], member_no: m.member_no, until: prettyDate(m.paid_until!, true), amount: money(q.amount), how_to_pay: howToPay(s, m.member_no), grace: ms.grace_months, lapse_on: prettyDate(lapseDate(m.paid_until!, ms.grace_months), true) };
      if (st === 'current' && m.paid_until! <= addDays(n.date, ms.reminder_days_before) && m.email && (await once(db, `mdue:${m.id}:${m.paid_until}`))) {
        await sendTemplate(env, s, m.email, 'membership_due', vars);
        due++;
      }
      if (st === 'overdue' && m.email && (await once(db, `moverdue:${m.id}:${m.paid_until}:${n.date.slice(0, 7)}`))) {
        await sendTemplate(env, s, m.email, 'membership_overdue', vars);
        overdue++;
      }
      if (st === 'lapsed' && (await once(db, `mlapsed:${m.id}:${m.paid_until}`))) {
        await memberEvent(db, m.id, 'lapsed', `Unpaid for more than ${ms.grace_months} months after ${prettyDate(addDays(m.paid_until!, 1), true)}, no longer a member (rule 9.3)`, null);
        lapsed++;
      }
    }
    if (due || overdue || lapsed) log.push(`membership due ${due} overdue ${overdue} lapsed ${lapsed}`);
  }

  // Nightly privacy clean-up
  if (n.hour >= 2 && (await once(db, `cleanup:${n.date}`))) {
    await cleanup(db, s);
    log.push('cleanup');
  }

  // Website: opening hours and closures when they change, and a daily check of the key
  try {
    if (await syncHours(env, s)) log.push('website hours');
    if (await once(db, `website:${n.date}`)) await websiteDaily(env, s);
  } catch (e) {
    console.error('website failed', e);
  }

  // Mirror to Google Sheets every 15 minutes
  if (googleConfigured(env, s) && n.minute % 15 < 5) {
    try {
      await mirrorToSheets(env, s);
      log.push('mirror');
    } catch (e) {
      console.error('mirror failed', e);
    }
  }
  return log;
}

async function cleanup(db: D1Database, s: Settings) {
  const months = (m: number) => `-${Math.max(1, Math.round(m))} months`;
  await clearOldHits(db);
  await db.prepare(`DELETE FROM visitor_entries WHERE at < datetime('now', ?)`).bind(months(s.privacy.visitors_months)).run();
  await db.prepare(`DELETE FROM reports WHERE kind = 'incident' AND created_at < datetime('now', ?)`).bind(months(s.privacy.incidents_months)).run();
  await db.prepare(`DELETE FROM applications WHERE status = 'declined' AND created_at < datetime('now', ?)`).bind(months(s.privacy.applications_months)).run();
  await db.prepare(`UPDATE workshop_bookings SET phone = NULL, email = NULL, guardian = NULL, notes = NULL WHERE workshop_id IN (SELECT id FROM workshops WHERE children = 1 AND date < date('now', ?))`).bind(months(s.workshops.keep_children_details_months)).run();
  await db.prepare(`DELETE FROM login_tokens WHERE expires_at < datetime('now', '-1 day')`).run();
  await db.prepare(`DELETE FROM sessions WHERE expires_at < datetime('now')`).run();
  await db.prepare(`DELETE FROM device_setup_codes WHERE expires_at < datetime('now', '-1 day')`).run();
  await db.prepare(`DELETE FROM alerts_sent WHERE sent_at < datetime('now', '-120 days')`).run();
}
