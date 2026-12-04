// Dates and times in the gallery's own time zone (a setting, default Australia/Adelaide).
// Dates are handled as 'YYYY-MM-DD' strings in local gallery time.

export function nowParts(tz: string, at: Date = new Date()) {
  const f = new Intl.DateTimeFormat('en-AU', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
  });
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(at)) p[x.type] = x.value;
  const date = `${p.year}-${p.month}-${p.day}`;
  return { date, hour: Number(p.hour), minute: Number(p.minute), minutes: Number(p.hour) * 60 + Number(p.minute) };
}

export function today(tz: string): string {
  return nowParts(tz).date;
}

export function addDays(date: string, n: number): string {
  const d = new Date(date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function weekday(date: string): number {
  return new Date(date + 'T12:00:00Z').getUTCDay();
}

export function daysBetween(a: string, b: string): number {
  return Math.round((new Date(b + 'T12:00:00Z').getTime() - new Date(a + 'T12:00:00Z').getTime()) / 86400000);
}

export function startOfWeek(date: string): string {
  return addDays(date, -weekday(date)); // weeks start on Sunday
}

export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + (m || 0);
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function dayName(date: string, short = false): string {
  return (short ? DAYS_SHORT : DAYS)[weekday(date)];
}

export function monthName(date: string): string {
  return MONTHS[Number(date.slice(5, 7)) - 1];
}

/** "Wed 3 Dec" or "Wednesday 3 December" */
export function prettyDate(date: string, long = false): string {
  const d = Number(date.slice(8, 10));
  const m = MONTHS[Number(date.slice(5, 7)) - 1];
  // Show the year only when it isn't this year (e.g. membership dates), so roster dates stay short.
  const y = date.slice(0, 4) !== String(new Date().getUTCFullYear()) ? ` ${date.slice(0, 4)}` : '';
  return long ? `${DAYS[weekday(date)]} ${d} ${m}${y}` : `${DAYS_SHORT[weekday(date)]} ${d} ${m.slice(0, 3)}${y}`;
}

/** "10:00" -> "10am", "13:30" -> "1:30pm" */
export function prettyTime(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  const suffix = h >= 12 ? 'pm' : 'am';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m ? `${h12}:${String(m).padStart(2, '0')}${suffix}` : `${h12}${suffix}`;
}

/** SQLite datetime('now') (UTC) -> short local text */
export function prettyStamp(utc: string | null | undefined, tz: string): string {
  if (!utc) return '';
  const d = new Date(utc.replace(' ', 'T') + 'Z');
  return new Intl.DateTimeFormat('en-AU', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(d);
}

export function isoNow(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

export function isoIn(minutes: number): string {
  return new Date(Date.now() + minutes * 60000).toISOString().replace('T', ' ').slice(0, 19);
}
