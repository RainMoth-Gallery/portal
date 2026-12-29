/** @jsxImportSource hono/jsx */
// The committee's "Add to calendar": one question per screen, then check and save.
import { Hono, type Context } from 'hono';
import type { Child } from 'hono/jsx';
import type { AppEnv } from '../env';
import { render, form, withMsg } from '../lib/page';
import { PhoneShell, Flash, Pill } from '../views/ui';
import { requireSignIn, requirePerm } from '../lib/auth';
import { canEditCalendar, createClosure, createNote, createOneOff, activeVolunteers, rosteredEmails } from '../lib/calendar';
import { ASKS, needsVolunteers, nextStep, outsideHours, problem, steps, type Answers, type Step } from '../lib/addflow';
import { closureFor } from '../lib/roster';
import { today, prettyDate, prettyTime, weekday } from '../lib/time';

type C = Context<AppEnv>;
const BASE = '/committee/add';
const DONE = '/committee/roster/coming-up';
const KEYS = ['name', 'date', 'closed', 'last', 'banner', 'notify', 'start', 'end', 'notime', 'public', 'vol', 'from', 'to', 'count', 'max', 'note', 'who'] as const;

export const addFlow = new Hono<AppEnv>();
addFlow.use('*', requireSignIn, requirePerm('committee.view'), async (c, next) => {
  if (!canEditCalendar(c)) return c.redirect(DONE);
  await next();
});

function clean(get: (k: string) => string | undefined): Answers {
  const a: Answers = {};
  for (const k of KEYS) {
    const v = get(k)?.trim();
    if (v) a[k] = v;
  }
  if (a.name) a.name = a.name.slice(0, 60);
  if (a.note) a.note = a.note.slice(0, 300);
  return a;
}

const url = (a: Answers, at?: Step) => `${BASE}?${new URLSearchParams({ ...(a as Record<string, string>), ...(at ? { at } : {}) })}`;
const lined = (a: Answers) => [...new Set((a.who ?? '').split(',').map(Number).filter(Boolean))];
const count = (v: string | undefined, fallback: number) => Math.min(6, Math.max(1, Number(v) || fallback));
const times = (a: string, b: string) => `${prettyTime(a)} – ${prettyTime(b)}`;

/** Opening hours for the chosen date, compared with the times given. */
function hoursFor(c: C, a: Answers) {
  if (!a.date || !/^\d{4}-\d{2}-\d{2}$/.test(a.date) || !a.start || !a.end) return { outside: null, from: a.start ?? '', to: a.end ?? '' };
  return outsideHours(c.get('settings').hours[weekday(a.date)], a.date, a.start, a.end);
}

/** The volunteer shift these answers make. An extra opening is listed with the times given. */
function shiftFrom(a: Answers) {
  const volunteers = count(a.count, 1);
  const who = lined(a);
  return {
    start: (a.public === 'yes' ? a.start : a.from)!,
    end: (a.public === 'yes' ? a.end : a.to)!,
    volunteers,
    max: Math.min(6, Math.max(volunteers, who.length, count(a.max, volunteers))),
    who,
  };
}

/** Hidden copies of the answers this question doesn't change. */
const Carry = ({ a, step }: { a: Answers; step: Step }) => (
  <>{Object.entries(a).filter(([k]) => !ASKS[step].includes(k as keyof Answers)).map(([k, v]) => <input type="hidden" name={k} value={v} />)}</>
);

const Question = ({ a, step, title, children }: { a: Answers; step: Step; title: string; children?: Child }) => (
  <form method="get" action={BASE} class="stack-lg">
    <Carry a={a} step={step} />
    <h1>{title}</h1>
    {children}
  </form>
);

const Next = () => <button class="btn btn-primary btn-big btn-block">Next</button>;

const Choice = ({ name, value, children }: { name: string; value: string; children?: Child }) => (
  <button class="btn btn-big btn-block" name={name} value={value}>{children}</button>
);

addFlow.get('/', async (c) => {
  const s = c.get('settings');
  const now = today(s.gallery.timezone);
  const params = c.req.queries();
  // Ticked volunteers arrive as who=1&who=2 and travel on as who=1,2.
  const a = clean((k) => (k === 'who' ? params.who?.join(',') : params[k]?.[0]));
  const hours = hoursFor(c, a);
  const path = steps(a, !!hours.outside);
  const wrong = problem(a, now);
  const asked = c.req.query('at') as Step | undefined;
  const step = wrong?.step ?? (asked && path.includes(asked) ? asked : nextStep(a, !!hours.outside));
  const prev = path[path.indexOf(step) - 1];
  const body = await screen(c, a, step, hours, now);
  return render(c, 'Add to calendar', (
    <PhoneShell label="Add to calendar" back={prev ? url(a, prev) : DONE}>
      {step !== 'what' && step !== 'check' ? <p class="muted">{a.name} · {prettyDate(a.date!, true)}</p> : null}
      <Flash msg={wrong?.message} kind="warn" />
      {body}
    </PhoneShell>
  ));
});

async function screen(c: C, a: Answers, step: Step, hours: ReturnType<typeof hoursFor>, now: string) {
  const db = c.env.DB;
  if (step === 'what') {
    return (
      <Question a={a} step={step} title="What is it?">
        <label class="field">Name<input name="name" required maxlength={60} value={a.name} autocomplete="off" /></label>
        <label class="field">Date<input type="date" name="date" required min={now} value={a.date ?? now} /></label>
        <Next />
      </Question>
    );
  }
  if (step === 'closed') {
    return (
      <Question a={a} step={step} title="Is the gallery closed?">
        <div class="stack">
          <Choice name="closed" value="yes">Yes, closed</Choice>
          <Choice name="closed" value="no">No</Choice>
        </div>
      </Question>
    );
  }
  if (step === 'closure') {
    const first = !a.last;
    return (
      <Question a={a} step={step} title="Closed until?">
        <label class="field">Last day<input type="date" name="last" required min={a.date} value={a.last ?? a.date} /></label>
        <label class="check"><input type="checkbox" name="banner" value="1" checked={first || !!a.banner} />Show a banner on the website</label>
        <label class="check"><input type="checkbox" name="notify" value="1" checked={first || !!a.notify} />Email rostered volunteers</label>
        <Next />
      </Question>
    );
  }
  if (step === 'time') {
    return (
      <Question a={a} step={step} title="What time?">
        <div class="grid2">
          <label class="field">Start<input type="time" name="start" required step={900} value={a.start} /></label>
          <label class="field">Finish<input type="time" name="end" required step={900} value={a.end} /></label>
        </div>
        <Next />
        <button class="btn btn-big btn-block" name="notime" value="1" formnovalidate>No set time</button>
      </Question>
    );
  }
  if (step === 'until') {
    return (
      <Question a={a} step={step} title="Until when?">
        <label class="field">Last day<input type="date" name="last" required min={a.date} value={a.last ?? a.date} /></label>
        <Next />
      </Question>
    );
  }
  if (step === 'public') {
    return (
      <Question a={a} step={step} title="On the website?">
        <div class="stack">
          <Choice name="public" value="no">No</Choice>
          <Choice name="public" value="yes">Just list the opening hours</Choice>
        </div>
      </Question>
    );
  }
  if (step === 'ask') {
    return (
      <Question a={a} step={step} title="Extra volunteers?">
        <div class="stack">
          <Choice name="vol" value="yes">Yes</Choice>
          <Choice name="vol" value="no">No</Choice>
        </div>
      </Question>
    );
  }
  if (step === 'volunteers') {
    const listed = a.public === 'yes';
    const from = a.from ?? hours.from;
    const to = a.to ?? hours.to;
    // A shift that runs longer than the event still says when the event is.
    const note = a.note ?? (!a.count && !listed && (from !== a.start || to !== a.end) ? `${a.name}: ${times(a.start!, a.end!)}` : '');
    const who = lined(a);
    const vols = await activeVolunteers(db);
    return (
      <Question a={a} step={step} title={hours.outside ? `${hours.outside} Who will be there?` : 'Extra volunteers'}>
        {listed ? null : (
          <div class="grid2">
            <label class="field">From<input type="time" name="from" required step={900} value={from} /></label>
            <label class="field">To<input type="time" name="to" required step={900} value={to} /></label>
          </div>
        )}
        <div class="grid2">
          <label class="field">How many<input type="number" name="count" min={1} max={6} required value={a.count ?? '2'} /></label>
          <label class="field">Most allowed<input type="number" name="max" min={1} max={6} value={a.max ?? '3'} /></label>
        </div>
        <details class="card" open={who.length > 0}>
          <summary><b>Anyone already lined up?</b></summary>
          <div class="stack" style="margin-top:12px">
            {vols.map((v) => <label class="check"><input type="checkbox" name="who" value={String(v.id)} checked={who.includes(v.id)} />{v.name}{v.inducted ? '' : ' (in induction)'}</label>)}
          </div>
        </details>
        <label class="field">Note for volunteers (optional)<textarea name="note" rows={2} maxlength={300}>{note}</textarea></label>
        <label class="check"><input type="checkbox" name="notify" value="1" checked={!a.count || !!a.notify} />Email volunteers</label>
        <button class="btn btn-primary btn-big btn-block" name="vol" value="yes">Next</button>
        {listed ? null : <button class="btn btn-big btn-block" name="vol" value="no" formnovalidate>No extra volunteers</button>}
      </Question>
    );
  }
  return check(c, a);
}

/** Everything that is about to be saved, and who will be emailed. */
async function check(c: C, a: Answers) {
  const db = c.env.DB;
  const date = a.date!;
  const rows: [string, Child][] = [];
  let pill: Child;
  let warning: string | null = null;
  const range = (to: string) => `${prettyDate(date, true)}${to !== date ? ` – ${prettyDate(to, true)}` : ''}`;

  if (a.closed === 'yes') {
    pill = <Pill color="red">Closed</Pill>;
    const n = a.notify ? (await rosteredEmails(db, date, a.last!)).length : 0;
    rows.push(['When', range(a.last!)], ['Website banner', a.banner ? 'Yes' : 'No'], ['Email', n ? `${n} rostered volunteer${n === 1 ? '' : 's'}` : 'Nobody']);
  } else if (needsVolunteers(a)) {
    pill = a.public === 'yes' ? <Pill color="olive">Also open, on the website</Pill> : <Pill color="olive">Extra volunteers</Pill>;
    const shift = shiftFrom(a);
    const on = (await activeVolunteers(db)).filter((v) => shift.who.includes(v.id));
    const need = Math.max(0, shift.volunteers - on.length);
    const closed = await closureFor(db, date);
    if (closed) warning = `The gallery is closed that day (${closed}), so this won’t show on the roster.`;
    const told = !a.notify || closed ? [] : [...on.filter((v) => v.email).map((v) => v.name), ...(need ? [on.length ? 'all other volunteers' : 'All volunteers'] : [])];
    rows.push(
      ['When', range(date)],
      [a.public === 'yes' ? 'Open' : 'Shift', times(shift.start, shift.end)],
      ['On it', on.length ? on.map((v) => v.name).join(', ') : 'Nobody yet'],
      ['Still needed', String(need)],
      ['Most allowed', String(shift.max)],
      ['Email', told.join(', ') || 'Nobody'],
    );
    if (a.note) rows.push(['Note', a.note]);
  } else {
    pill = <Pill color="grey">What’s on</Pill>;
    rows.push(['When', range(a.notime ? a.last! : date)]);
    if (!a.notime) rows.push(['Time', times(a.start!, a.end!)]);
  }

  return (
    <form method="post" action={BASE} class="stack-lg" onsubmit="if(this.sent)return false;this.sent=1">
      {Object.entries(a).map(([k, v]) => <input type="hidden" name={k} value={v} />)}
      <h1>{a.name}</h1>
      <div>{pill}</div>
      <dl class="facts">{rows.map(([k, v]) => <><dt>{k}</dt><dd>{v}</dd></>)}</dl>
      {warning ? <p class="notice notice-warn">{warning}</p> : null}
      <button class="btn btn-primary btn-big btn-block">Save</button>
    </form>
  );
}

addFlow.post('/', async (c) => {
  const f = await form(c);
  const a = clean((k) => f[k]);
  const s = c.get('settings');
  const hours = hoursFor(c, a);
  // Saved only when every question has a good answer.
  if (problem(a, today(s.gallery.timezone)) || nextStep(a, !!hours.outside) !== 'check') return c.redirect(url(a));
  const date = a.date!;
  const done = (m: string) => c.redirect(withMsg(DONE, m));

  if (a.closed === 'yes') {
    const x = { from: date, to: a.last!, reason: a.name!, banner: !!a.banner, notify: !!a.notify };
    await createClosure(c, { ...x, record: x });
    return done('Closure added.');
  }
  if (needsVolunteers(a)) {
    const shift = shiftFrom(a);
    const people = (await activeVolunteers(c.env.DB)).filter((v) => shift.who.includes(v.id));
    const { closed, sent, on } = await createOneOff(c, {
      label: a.name!, date, start: shift.start, end: shift.end, volunteers: shift.volunteers, max: shift.max,
      note: a.note ?? '', public: a.public === 'yes', notify: !!a.notify, lined: people,
    });
    const told = sent || (!!a.notify && !closed && on.some((p) => p.email));
    return done(`${a.name} added for ${prettyDate(date, true)}.${told ? ' Volunteers have been emailed.' : ''}${closed ? ` Note: the gallery is closed that day (${closed}), so the shift won't show until the closure is removed.` : ''}`);
  }
  const text = a.notime ? a.name! : `${a.name}, ${times(a.start!, a.end!)}`;
  await createNote(c, { from: date, to: a.notime ? a.last! : date, text });
  return done(`Added: ${text}.`);
});
