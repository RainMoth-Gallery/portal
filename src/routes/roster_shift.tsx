/** @jsxImportSource hono/jsx */
// One shift: who is on it, and putting people on, swapping them and taking them off.
// The same content is a box on the month calendar and, on a phone, a page of its own.
import type { Context } from 'hono';
import type { AppEnv } from '../env';
import { shiftMax, type ShiftDef } from '../lib/defaults';
import type { SlotPerson } from '../lib/roster';
import { withMsg } from '../lib/page';
import { prettyDate, prettyTime, today } from '../lib/time';
import { Flash } from '../views/ui';

export type OnShift = { id: number; date: string; slot: string; person_id: number; source: string; name: string; email: string | null; inducted: number };
type Volunteer = { id: number; name: string; email: string | null; inducted: number };

/** The shift's own page. */
export const shiftUrl = (date: string, slot: string, m?: string) => {
  const u = `/committee/roster/shift?date=${date}&slot=${encodeURIComponent(slot)}`;
  return m ? withMsg(u, m) : u;
};

/** Everything coming up, as a list. */
export const LIST = '/committee/roster?view=list';

/** The calendar, on the month it was showing ('list' = the list). */
export const calendarUrl = (date: string, month?: string) => month === 'list' ? `${LIST}&day=${date}` : `/committee/roster?month=${/^\d{4}-\d{2}$/.test(month ?? '') ? month : date.slice(0, 7)}&day=${date}`;

/**
 * Where to go after a change. The page stays on the shift. The box goes back to the calendar,
 * opening again if something needs fixing.
 */
export function afterShift(f: Record<string, string>, date: string, slot: string, message: string, ok = false) {
  if (!f.month) return shiftUrl(date, slot, message);
  const back = calendarUrl(date, f.month);
  return withMsg(ok ? back : `${back}&shift=${encodeURIComponent(slot)}`, message);
}

const SOURCE: Record<string, string> = { regular: 'Regular shift', swap: 'Covering for someone', coordinator: 'Put on by the committee' };
const plain = (p: { name: string; inducted: number }) => `${p.name}${p.inducted ? '' : ' (in induction)'}`;

export function ShiftBody({ c, date, slot, def, people, expected, volunteers, closed, message, month }: {
  c: Context<AppEnv>; date: string; slot: string; def: ShiftDef; people: OnShift[]; expected: SlotPerson[]; volunteers: Volunteer[];
  closed: string | null; message: string | null;
  /** Set in the box: the month behind it. */
  month?: string;
}) {
  const past = date < today(c.get('settings').gallery.timezone);
  const max = shiftMax(def);
  const count = people.length + expected.length;
  const need = Math.max(0, def.volunteers - count);
  const free = volunteers.filter((v) => !people.some((p) => p.person_id === v.id) && !expected.some((p) => p.id === v.id));
  const email = (id: number) => volunteers.find((v) => v.id === id)?.email;
  const rows = [
    ...people.map((p) => ({ name: plain(p), how: SOURCE[p.source] ?? 'Picked it themselves', regular: p.source === 'regular', email: p.email, swap: `/committee/roster/signup/${p.id}/replace`, off: `/committee/roster/signup/${p.id}/remove` })),
    ...expected.map((p) => ({ name: p.name, how: SOURCE.regular, regular: true, email: email(p.id), swap: `/committee/roster/regular/${p.regularId}/replace`, off: `/committee/roster/regular/${p.regularId}/skip` })),
  ];
  const Title = month ? 'h2' : 'h1';
  const Carry = () => <><input type="hidden" name="date" value={date} /><input type="hidden" name="slot" value={slot} /><input type="hidden" name="tell" value="1" />{month ? <input type="hidden" name="month" value={month} /> : null}</>;
  const Who = ({ label }: { label: string }) => <label class="field">{label}<select name="person_id" required><option value="">Choose…</option>{free.map((v) => <option value={String(v.id)}>{plain(v)}</option>)}</select></label>;
  const putOn = (
    <form method="post" action="/committee/roster/shift" class="stack">
      <input type="hidden" name="date" value={date} /><input type="hidden" name="slot" value={slot} />{month ? <input type="hidden" name="month" value={month} /> : null}
      <Who label="Volunteer" />
      <label class="check tap"><input type="checkbox" name="tell" value="1" checked />Email them</label>
      <button class="btn btn-primary btn-block">Put on shift</button>
    </form>
  );
  return (
    <div class="shift-body">
      <div class="shift-head">
        <div>
          <Title id="shift-title">{prettyDate(date, true)}</Title>
          <p>{prettyTime(def.start)} to {prettyTime(def.end)}{def.oneOff ? `, ${def.label}` : ''}</p>
        </div>
        {month ? <button type="button" class="btn btn-sm" data-close>Close</button> : null}
      </div>
      <Flash msg={message} kind={month ? 'warn' : 'ok'} />
      {closed ? <p class="notice notice-warn">Gallery closed: {closed}</p> : null}
      {def.note ? <p class="notice notice-info">{def.note}</p> : null}
      {rows.map((p) => (
        <div class="shift-person">
          <div><b>{p.name}</b><span class="muted">{p.how}</span></div>
          {past ? null : (
            <>
              {free.length ? (
                <details>
                  <summary class="btn btn-sm">Swap</summary>
                  <form method="post" action={p.swap} class="stack">
                    <Carry />
                    <Who label={`Who instead of ${p.name.split(' ')[0]}?`} />
                    <button class="btn btn-primary btn-block" data-confirm="Swap these volunteers?" data-confirm-text={`${p.name} comes off${p.regular ? ' for this date only' : ''}. Both are emailed, if they have an email address.`} data-confirm-yes="Yes, swap">Swap</button>
                  </form>
                </details>
              ) : null}
              <form method="post" action={p.off}>
                <Carry />
                <button class="btn btn-sm btn-danger" data-confirm={`Take ${p.name} off this shift?`} data-confirm-text={`${p.regular ? 'Only this date changes. ' : ''}${p.email ? 'They will be emailed.' : 'They have no email, so please tell them yourself.'}`} data-confirm-yes="Yes, take off">Take off</button>
              </form>
            </>
          )}
        </div>
      ))}
      {need ? <p><b>{rows.length ? `${need} more needed` : past ? 'Nobody' : 'Nobody yet'}</b></p> : null}
      {past ? null : count >= max ? (
        <a class="btn btn-block" href={def.oneOff ? `/committee/entry/shift/${slot.slice(1)}` : '/committee/settings/hours'}>Change how many can be on</a>
      ) : !free.length ? <p>Every volunteer is already on.</p>
      : need ? putOn : <details class="shift-more"><summary class="btn btn-block">Add another volunteer</summary>{putOn}</details>}
    </div>
  );
}
