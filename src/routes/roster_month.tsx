/** @jsxImportSource hono/jsx */
// The committee's roster as a month calendar: up to a year back and a year ahead.
// A computer or tablet shows the whole grid; a phone shows a small month and one day at a time.
import type { Context } from 'hono';
import type { Child } from 'hono/jsx';
import { raw } from 'hono/html';
import type { AppEnv } from '../env';
import { buildRoster, expectRegulars, lastSignupDay, materialiseRegulars, type Day, type Slot } from '../lib/roster';
import { activeVolunteers, canEditCalendar } from '../lib/calendar';
import { entryUrl, loadComingUp, type ComingUp } from '../lib/comingup';
import { addMonths, monthChoices, monthWeeks } from '../lib/month';
import { monthName, prettyDate, prettyTime, today } from '../lib/time';

type C = Context<AppEnv>;
const BASE = '/committee/roster';
const KIND = { entry: 'Event', event: 'Event', workshop: 'Workshop', note: 'Note', closure: 'Closed', shift: 'Extra shift' } as const;
const SHOW = [['shift', 'Shifts'], ['event', 'Events and workshops'], ['closed', 'Closed days'], ['note', 'Notes']] as const;
const dayNumber = (d: string) => Number(d.slice(8));
const monthYear = (m: string) => `${monthName(`${m}-01`)} ${m.slice(0, 4)}`;
/** "10am", then "to 1pm" where there is room for it. */
const Times = ({ a, b }: { a: string; b?: string | null }) => <span class="when">{prettyTime(a)}{b ? <span class="until"> to {prettyTime(b)}</span> : null}</span>;

/** The calendar page for the month in the address (and, on a phone, the day). */
export async function RosterMonth({ c }: { c: C }) {
  const s = c.get('settings');
  const db = c.env.DB;
  const now = today(s.gallery.timezone);
  const edit = canEditCalendar(c);
  const choices = monthChoices(now);
  const asked = c.req.query('month') ?? '';
  const month = choices.includes(asked) ? asked : now.slice(0, 7);
  const weeks = monthWeeks(month);
  const from = weeks[0][0];
  const to = weeks[weeks.length - 1][6];
  const day = weeks.flat().find((d) => d === c.req.query('day')) ?? (now.startsWith(month) ? now : `${month}-01`);
  const last = lastSignupDay(s, now);

  await materialiseRegulars(db, s);
  const [roster, soon, coming, people] = await Promise.all([
    buildRoster(db, s, from, to),
    buildRoster(db, s, now, last),
    loadComingUp(c.env, s, from, 2500),
    activeVolunteers(db),
  ]);
  await expectRegulars(db, s, roster);
  const days = new Map(roster.map((d) => [d.date, d]));
  const needed = soon.flatMap((d) => d.slots).filter((x) => x.open > 0).length;
  const needText = needed ? `${needed} ${needed === 1 ? 'shift needs' : 'shifts need'} someone` : 'Every shift is covered';
  // One-off shifts are already on the day with the other shifts.
  const on = (date: string) => coming.items.filter((x) => x.kind !== 'shift' && x.from <= date && x.to >= date);

  const shiftChip = (x: Slot) => {
    const names = x.people.map((p) => p.name.split(' ')[0]).join(', ');
    const state = x.past ? 'past' : !x.open ? '' : x.date <= last ? 'open' : 'later';
    const text = x.open ? (names ? `${names} + ${x.open} ${x.past ? 'short' : 'needed'}` : x.past ? 'Nobody' : 'Nobody yet') : names;
    const body = <><Times a={x.start} b={x.end} />{x.oneOff ? <b>{x.label}</b> : null}<b>{text}</b></>;
    const common = { class: `cal-item ${state}`, 'data-kind': 'shift', 'data-people': ` ${x.people.map((p) => p.id).join(' ')} ` };
    return edit ? <a {...common} href={`${BASE}/shift?date=${x.date}&slot=${encodeURIComponent(x.slot)}`}>{body}</a> : <span {...common}>{body}</span>;
  };
  const itemChip = (x: ComingUp) => {
    const kind = x.kind === 'closure' ? 'closed' : x.kind === 'note' ? 'note' : 'event';
    return (
      <a class={`cal-item ${kind}`} data-kind={kind} href={entryUrl(x)}>
        {kind === 'closed' ? <b>Closed</b> : <span class="visually-hidden">{KIND[x.kind]}: </span>}
        {x.start ? <Times a={x.start} b={x.end} /> : null}
        {kind === 'closed' ? x.title : <b>{x.title}</b>}
      </a>
    );
  };
  const dayItems = (date: string): Child => {
    const d = days.get(date) as Day;
    const extra = on(date);
    const closure = extra.some((x) => x.kind === 'closure');
    const timed = [
      ...d.slots.map((x) => ({ at: x.start, el: shiftChip(x) })),
      ...extra.filter((x) => x.kind !== 'closure').map((x) => ({ at: x.start ?? '', el: itemChip(x) })),
    ].sort((a, b) => a.at.localeCompare(b.at));
    return <>{extra.filter((x) => x.kind === 'closure').map(itemChip)}{!closure && !d.slots.length ? <span class="cal-closed">Closed</span> : null}{timed.map((x) => x.el)}</>;
  };
  const shut = (date: string) => !days.get(date)!.slots.length;
  const go = (m: string) => `${BASE}?month=${m}`;
  const names = <div class="cal-names" aria-hidden="true">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((n) => <span>{n}</span>)}</div>;
  const prev = addMonths(month, -1);
  const next = addMonths(month, 1);

  return (
    <div class="roster-month" id="roster-month">
      <div class="cal-bar">
        <button type="button" class="btn btn-sm cal-panel-button" id="panel-button" aria-controls="cal-panel" hidden>Show panel</button>
        <a class="btn btn-sm" href={BASE}>Today</a>
        {choices.includes(prev) ? <a class="btn btn-sm" href={go(prev)} aria-label={`Earlier: ${monthYear(prev)}`}>‹ {monthName(`${prev}-01`).slice(0, 3)}</a> : null}
        {choices.includes(next) ? <a class="btn btn-sm" href={go(next)} aria-label={`Later: ${monthYear(next)}`}>{monthName(`${next}-01`).slice(0, 3)} ›</a> : null}
        <form method="get" action={BASE} class="cal-jump">
          <select name="month" aria-label="Month" onchange="this.form.submit()">{choices.map((m) => <option value={m} selected={m === month}>{monthYear(m)}</option>)}</select>
          <noscript><button class="btn btn-sm">Show</button></noscript>
        </form>
        <a class="btn btn-sm cal-wide" href="/committee/settings/hours">Opening hours</a>
        {edit ? <a class="btn btn-sm btn-primary cal-bar-add" href="/committee/add">Add to calendar</a> : null}
      </div>
      {coming.websiteRead ? null : <p class="notice notice-warn">Website events are missing.</p>}
      <div class="cal-body">
        <aside class="cal-panel" id="cal-panel" aria-label="Calendar panel">
          {edit ? <a class="btn btn-primary btn-block" href="/committee/add">Add to calendar</a> : null}
          <a class={`btn btn-block ${needed ? 'btn-danger' : ''}`} href={`${BASE}/open?weeks=all`}>{needText}</a>
          <fieldset><legend>Show</legend>{SHOW.map(([k, label]) => <label class="check tap"><input type="checkbox" id={`show-${k}`} checked />{label}</label>)}</fieldset>
          <label class="field">Whose shifts<select id="whose" autocomplete="off"><option value="">Everyone</option>{people.map((p) => <option value={String(p.id)}>{p.name}</option>)}</select></label>
          {edit ? <a class="btn btn-block btn-danger" href="/committee/entry/close-today">Close today</a> : null}
        </aside>
        <div class="cal-grid">
          {names}
          {weeks.map((w) => (
            <div class="cal-week">
              {w.map((d) => {
                const number = <span>{dayNumber(d)}{d.startsWith(month) ? '' : ` ${monthName(d).slice(0, 3)}`}</span>;
                return (
                  <section class={`cal-day ${d === now ? 'today' : ''} ${d.startsWith(month) ? '' : 'other'} ${shut(d) ? 'shut' : ''}`} aria-label={prettyDate(d, true)}>
                    {edit && d >= now ? <a class="cal-number" href={`/committee/add?date=${d}`} aria-label={`Add to ${prettyDate(d, true)}`}>{number}</a> : <div class="cal-number">{number}</div>}
                    {dayItems(d)}
                  </section>
                );
              })}
            </div>
          ))}
        </div>
        <div class="cal-phone">
          <a class={`btn btn-block ${needed ? 'btn-danger' : ''}`} href={`${BASE}/open?weeks=all`}>{needText}</a>
          <nav class="cal-mini" aria-label="Choose a day">
            {names}
            {weeks.map((w) => (
              <div class="cal-week">
                {w.map((d) => {
                  const open = d >= now && d <= last ? days.get(d)!.slots.reduce((n, x) => n + x.open, 0) : 0;
                  return <a href={`${go(month)}&day=${d}#day`} class={`${d === now ? 'today' : ''} ${d.startsWith(month) ? '' : 'other'}`} aria-current={d === day ? 'date' : undefined} aria-label={`${prettyDate(d, true)}${open ? `, ${open} needed` : ''}`}><span>{dayNumber(d)}</span>{open ? <b>{open}</b> : null}</a>;
                })}
              </div>
            ))}
          </nav>
          <h2 id="day">{prettyDate(day, true)}</h2>
          <div class="cal-list">{dayItems(day)}</div>
          {edit && day >= now ? <a class="btn btn-primary btn-block" href={`/committee/add?date=${day}`}>Add to this day</a> : null}
          {edit ? <a class="btn btn-block btn-danger" href="/committee/entry/close-today">Close today</a> : null}
        </div>
      </div>
      {raw(`<script>${SCRIPT}</script>`)}
    </div>
  );
}

// Ticks, the chosen volunteer and the panel stay as they were while moving between months.
const SCRIPT = `(function(){
var root=document.getElementById('roster-month'),whose=document.getElementById('whose'),btn=document.getElementById('panel-button'),boxes=root.querySelectorAll('[id^=show-]'),wide=matchMedia('(min-width:62.01em)'),s={};
try{s=JSON.parse(sessionStorage.getItem('roster-month'))||{}}catch(e){}
function save(){try{sessionStorage.setItem('roster-month',JSON.stringify(s))}catch(e){}}
function panel(){var open=s.panel==null?wide.matches:s.panel;root.classList.toggle('panel-open',open);root.classList.toggle('panel-shut',!open);btn.textContent=open?'Hide panel':'Show panel';btn.setAttribute('aria-expanded',open)}
function fade(){root.querySelectorAll('[data-people]').forEach(function(x){x.classList.toggle('faded',!!whose.value&&x.dataset.people.indexOf(' '+whose.value+' ')<0)})}
boxes.forEach(function(b){b.checked=(s.hide||[]).indexOf(b.id)<0;b.onchange=function(){s.hide=[].filter.call(boxes,function(x){return !x.checked}).map(function(x){return x.id});save()}});
whose.value=s.whose||'';if(whose.selectedIndex<0)whose.value='';
whose.onchange=function(){s.whose=whose.value;save();fade()};
btn.onclick=function(){s.panel=!root.classList.contains('panel-open');save();panel()};
btn.hidden=false;wide.addEventListener('change',panel);panel();fade();
})();`;
