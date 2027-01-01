/** @jsxImportSource hono/jsx */
import type { Context } from 'hono';
import type { Child } from 'hono/jsx';
import type { AppEnv } from '../env';
import { Layout, type AccessInfo } from '../views/ui';

const PHONE = 'All volunteers, on their own phone';
const DESK = 'Volunteers on shift, on the gallery tablet only';
const COMMITTEE = 'Committee members, on any device once signed in';

/** Who can see each area. Shown as a note in demo mode only. */
const ACCESS: [RegExp, AccessInfo][] = [
  [/^\/workshops/, { who: 'Anyone: this is the public workshop sign-up', detail: 'rainmoth.org links to it from “Book a place”.' }],
  [/^\/join/, { who: 'Anyone: this is the public join page', detail: 'rainmoth.org can link to it. Applications go to the committee.' }],
  [/^\/sign-in/, { who: 'Anyone whose email is on the volunteer list', detail: 'Everyone else is told to ask at the gallery.' }],
  [/^\/desk\/contacts/, { who: 'Anyone at the front desk tablet', detail: 'Members’ phone and email only if Settings › Privacy allows.' }],
  [/^\/contacts/, { who: 'Every signed-in volunteer', detail: 'Members’ phone and email only if Settings › Privacy allows.' }],
  [/^\/desk\/dropoff/, { who: 'Committee only, with a committee PIN on the tablet', detail: 'Each committee member has their own PIN.' }],
  [/^\/desk\/fix-sale/, { who: 'Committee only, with a committee PIN on the tablet', detail: 'Each committee member has their own PIN.' }],
  [/^\/desk\/banking/, { who: 'Treasurer only, with the treasurer PIN on the tablet', detail: 'Only the treasurer (and a backup) have this PIN.' }],
  [/^\/desk\/mailing-list/, { who: 'Visitors who are handed the gallery tablet', detail: 'They only see this sign-up screen.' }],
  [/^\/desk/, { who: DESK, detail: 'Phones are refused. The tablet is registered by the committee.' }],
  [/^\/committee\/members/, { who: COMMITTEE, detail: 'Recording payments: committee or treasurer.' }],
  [/^\/committee\/registers/, { who: 'Committee members only', detail: 'Child safety concerns: Child Safe Officer and president only.' }],
  [/^\/committee\/settings/, { who: COMMITTEE, detail: 'Money settings: Treasurer only. Every change is logged.' }],
  [/^\/committee/, { who: COMMITTEE, detail: 'Volunteers never see committee pages.' }],
  [/^\/membership/, { who: 'Every signed-in volunteer, artist and committee member', detail: 'Each person sees only their own membership.' }],
  [/^\/website/, { who: 'Website editors, and the committee', detail: 'What a website editor sends waits for the committee’s OK.' }],
  [/^\/artist/, { who: 'Artists. Each sees only their own work', detail: 'Full bank details are never shown, even to the artist.' }],
  [/^\/getting-started/, { who: 'New volunteers, until the committee signs them off', detail: 'Existing volunteers never see this.' }],
  [/^\//, { who: PHONE, detail: 'Shift tasks, sales and visitors are not shown on phones.' }],
];

export function render(c: Context<AppEnv>, title: string, body: Child, status: 200 | 400 | 403 | 404 = 200) {
  const path = new URL(c.req.url).pathname;
  const access = c.get('demo') ? ACCESS.find(([re]) => re.test(path))?.[1] ?? null : null;
  return c.html(<Layout title={title} access={access}>{body}</Layout>, status);
}

/** Form helpers */
export async function form(c: Context<AppEnv>): Promise<Record<string, string>> {
  const f = await c.req.parseBody();
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(f)) out[k] = typeof v === 'string' ? v.trim() : '';
  return out;
}

export function msg(c: Context<AppEnv>): string | null {
  return c.req.query('msg') ?? null;
}

export function withMsg(path: string, m: string): string {
  const [base, hash] = path.split('#');
  return `${base}${base.includes('?') ? '&' : '?'}msg=${encodeURIComponent(m)}${hash ? `#${hash}` : ''}`;
}
