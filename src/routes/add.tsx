/** @jsxImportSource hono/jsx */
// The committee's "Add to calendar": one question at a time, then check and save.
// On a computer or tablet the questions show in a box on the month calendar (box=1 asks for just
// that part). An event's own questions, from its kind on, and everything on a phone are full pages.
import { Hono, type Context } from 'hono';
import type { Child } from 'hono/jsx';
import type { AppEnv } from '../env';
import { render, form, withMsg } from '../lib/page';
import { PhoneShell, Flash, Pill } from '../views/ui';
import { requireSignIn, requirePerm } from '../lib/auth';
import { canEditCalendar, createClosure, createNote, createOneOff, activeVolunteers, rosteredEmails } from '../lib/calendar';
import { ADD_PHOTO, ASKS, KINDS, isEvent, needsVolunteers, isGoldCoin, GOLD_COIN, nextStep, outsideHours, priceCents, priceLabel, problem, steps, type Answers, type Step } from '../lib/addflow';
import { calendarUrl } from './roster_shift';
import { closureFor } from '../lib/roster';
import { createEventEntry } from '../lib/entries';
import { randomToken } from '../lib/crypto';
import { serveUpload } from '../lib/uploads';
import { EVENT_TYPES, cleanJpeg } from '../lib/website';
import { canApprove as canPublish, MAX_PHOTO, PhotoShrink } from './website';
import { today, prettyDate, prettyTime, weekday } from '../lib/time';

type C = Context<AppEnv>;
const BASE = '/committee/add';
const ROSTER = '/committee/roster';
/** The calendar, where the thing being added will show. */
const calendar = (a: Answers) => (/^\d{4}-\d{2}-\d{2}$/.test(a.date ?? '') ? calendarUrl(a.date!) : ROSTER);
const KEYS = [...new Set(Object.values(ASKS).flat())];

export const addFlow = new Hono<AppEnv>();
addFlow.use('*', requireSignIn, requirePerm('committee.view'), async (c, next) => {
  if (!canEditCalendar(c)) return c.redirect(ROSTER);
  await next();
});

function clean(get: (k: string) => string | undefined): Answers {
  const a: Answers = {};
  for (const k of KEYS) {
    const v = get(k)?.trim();
    if (v) a[k] = v;
  }
  if (a.name) a.name = a.name.slice(0, 120);
  if (a.about) a.about = a.about.replace(/\r\n/g, '\n').slice(0, 1000);
  if (a.nonote) delete a.note;
  if (a.note) a.note = a.note.slice(0, 300);
  // The ticked volunteers, or 'none'.
  if (a.who) a.who = [...new Set(a.who.split(',').map(Number).filter((n) => n > 0))].join(',') || 'none';
  return a;
}

const url = (a: Answers, at?: Step) => `${BASE}?${new URLSearchParams({ ...(a as Record<string, string>), ...(at ? { at } : {}) })}`;
const lined = (a: Answers) => (a.who ?? '').split(',').map(Number).filter(Boolean);
const count = (v: string | undefined, fallback: number) => Math.min(6, Math.max(1, Number(v) || fallback));
const times = (a: string, b: string) => `${prettyTime(a)} – ${prettyTime(b)}`;

/** Opening hours for the chosen date, compared with the times given. */
function hoursFor(c: C, a: Answers) {
  if (!a.date || !/^\d{4}-\d{2}-\d{2}$/.test(a.date) || !a.start || !a.end) return { outside: null, from: a.start ?? '', to: a.end ?? '' };
  return outsideHours(c.get('settings').hours[weekday(a.date)], a.date, a.start, a.end);
}

/** The volunteer shift these answers make. An extra shift has the times given; an event's can be different. */
function shiftFrom(a: Answers) {
  const volunteers = count(a.count, 1);
  const who = lined(a);
  return { start: (a.kind === 'shift' ? a.start : a.from)!, end: (a.kind === 'shift' ? a.end : a.to)!, volunteers, max: Math.min(6, Math.max(volunteers, who.length)), who };
}

/** Hidden copies of the answers this question doesn't change. */
const Carry = ({ a, step }: { a: Answers; step: Step | 'none' }) => (
  <>{Object.entries(a).filter(([k]) => step === 'none' || !ASKS[step].includes(k as keyof Answers)).map(([k, v]) => <input type="hidden" name={k} value={v} />)}</>
);

type Ask = { a: Answers; step: Step; box: boolean };
const Title = ({ box, children }: { box: boolean; children?: Child }) => (box ? <h2 id="shift-title">{children}</h2> : <h1>{children}</h1>);

const Question = ({ a, step, box, title, children }: Ask & { title: string; children?: Child }) => (
  <form method="get" action={BASE} class="stack-lg">
    <Carry a={a} step={step} />
    <Title box={box}>{title}</Title>
    {children}
  </form>
);

const YesNo = ({ name, title, ...ask }: Ask & { name: string; title: string }) => (
  <Question {...ask} title={title}>
    <div class="stack">
      <Choice name={name} value="yes">Yes</Choice>
      <Choice name={name} value="no">No</Choice>
    </div>
  </Question>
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
  if (c.req.query('free')) a.price = '0';
  if (c.req.query('gold')) a.price = GOLD_COIN;
  if (a.kind === 'event' && !canPublish(c)) delete a.kind;
  const path = steps(a);
  const wrong = problem(a, now);
  const asked = c.req.query('at') as Step | undefined;
  const step = wrong?.step ?? (asked && path.includes(asked) ? asked : nextStep(a));
  const box = !!c.req.query('box');
  // The box leaves an event's own questions to the full page.
  if (box && a.kind === 'event' && path.indexOf(step) > path.indexOf('time')) return c.redirect(url(a, asked ? step : undefined));
  const prev = path[path.indexOf(step) - 1];
  const body = await screen(c, { a, step, box }, now);
  const message = wrong?.message ?? c.req.query('msg');
  const about = step === 'check' ? '' : [step !== 'name' ? a.name : '', a.date && step !== 'date' ? prettyDate(a.date, true) : ''].filter(Boolean).join(' · ');
  if (box) {
    return c.html(
      <div class="shift-body">
        <div class="shift-head">
          {prev ? <a class="btn btn-sm" href={url(a, prev)} data-step>‹ Back</a> : <span />}
          <button type="button" class="btn btn-sm" data-close>Close</button>
        </div>
        {about ? <p class="muted">{about}</p> : null}
        <Flash msg={message} kind="warn" />
        {body}
      </div>,
    );
  }
  return render(c, 'Add to calendar', (
    <PhoneShell label="Add to calendar" back={prev ? url(a, prev) : calendar(a)}>
      {about ? <p class="muted">{about}</p> : null}
      <Flash msg={message} kind="warn" />
      {body}
    </PhoneShell>
  ));
});

async function screen(c: C, ask: Ask, now: string) {
  const { a, step } = ask;
  if (step === 'kind') {
    return (
      <Question {...ask} title="What are you adding?">
        <div class="stack">{Object.entries(KINDS).filter(([k]) => k !== 'event' || canPublish(c)).map(([k, label]) => <Choice name="kind" value={k}>{label}</Choice>)}</div>
      </Question>
    );
  }
  if (step === 'name') {
    const closed = a.kind === 'closed';
    return (
      <Question {...ask} title={closed ? 'Why is the gallery closed?' : a.kind === 'note' ? 'What does the note say?' : 'What is it called?'}>
        <label class="field">{closed ? 'Reason' : a.kind === 'note' ? 'Note' : 'Name'}<input name="name" required maxlength={120} value={a.name} autocomplete="off" /></label>
        <Next />
      </Question>
    );
  }
  if (step === 'date') {
    return (
      <Question {...ask} title={a.kind === 'closed' ? 'First day closed?' : 'Which day?'}>
        <label class="field">Date<input type="date" name="date" required min={now} value={a.date ?? now} /></label>
        <Next />
      </Question>
    );
  }
  if (step === 'last') {
    return (
      <Question {...ask} title={a.kind === 'closed' ? 'Last day closed?' : 'Last day?'}>
        <label class="field">Date<input type="date" name="last" required min={a.date} value={a.last ?? a.date} /></label>
        <Next />
      </Question>
    );
  }
  if (step === 'banner') return <YesNo {...ask} name="banner" title="Show a banner on the website?" />;
  if (step === 'time') {
    return (
      <Question {...ask} title="What time?">
        <div class="stack">
          <label class="field">Start<input type="time" name="start" required value={a.start} /></label>
          <label class="field">Finish<input type="time" name="end" required value={a.end} /></label>
        </div>
        <Next />
        {a.kind === 'note' ? <button class="btn btn-big btn-block" name="notime" value="1" formnovalidate>No set time</button> : null}
      </Question>
    );
  }
  if (step === 'public') return <YesNo {...ask} name="public" title="Show on the website as open?" />;
  if (step === 'type') {
    return (
      <Question {...ask} title="What kind?">
        <div class="stack">{EVENT_TYPES.map((t) => <Choice name="type" value={t}>{t}</Choice>)}</div>
      </Question>
    );
  }
  if (step === 'about') {
    return (
      <Question {...ask} title="Description">
        <textarea name="about" rows={7} maxlength={1000} required aria-label="Description">{a.about}</textarea>
        <Next />
      </Question>
    );
  }
  if (step === 'photo') {
    const photo = a.photo && a.photo !== 'none' ? `${BASE}/photo-file?k=${encodeURIComponent(a.photo)}` : null;
    return (
      <>
        <form method="post" action={`${BASE}/photo`} enctype="multipart/form-data" class="stack-lg">
          <Carry a={a} step="none" />
          <Title box={ask.box}>Photo</Title>
          <img id="preview" src={photo ?? undefined} hidden={!photo} alt="The photo that will be used" style="width:100%;max-height:320px;object-fit:contain;border-radius:12px" />
          <input type="file" id="file" name="file" accept="image/*" class="visually-hidden" />
          <label for="file" class="btn btn-big">{photo ? 'Choose a different photo' : 'Choose a photo'}</label>
          <p class="notice notice-warn" id="photo-error" role="alert" hidden />
          {photo ? <button class="btn btn-danger" name="remove" value="1">Take the photo off</button> : null}
          <button class="btn btn-primary btn-big btn-block" id="next">{photo ? 'Next' : 'No photo'}</button>
        </form>
        <PhotoShrink />
      </>
    );
  }
  if (step === 'price') {
    return (
      <Question {...ask} title="Price">
        <label class="field">Dollars<input name="price" required inputmode="decimal" autocomplete="off" value={isGoldCoin(a.price) ? '' : a.price} /></label>
        <Next />
        <button class="btn btn-big btn-block" name="gold" value="1" formnovalidate>{GOLD_COIN}</button>
        <button class="btn btn-big btn-block" name="free" value="1" formnovalidate>Free</button>
      </Question>
    );
  }
  if (step === 'book') {
    return (
      <Question {...ask} title="Take bookings?">
        <div class="stack">
          <Choice name="book" value="yes">Yes, here</Choice>
          <Choice name="book" value="other">On another website</Choice>
          <Choice name="book" value="no">No</Choice>
        </div>
      </Question>
    );
  }
  if (step === 'link') {
    return (
      <Question {...ask} title="Where do people book?">
        <label class="field">Web address<input name="link" required maxlength={300} inputmode="url" autocomplete="off" placeholder="https://" value={a.link} /></label>
        <Next />
      </Question>
    );
  }
  if (step === 'places') {
    return (
      <Question {...ask} title="How many places?">
        <label class="field">Places<input type="number" name="places" min={1} max={500} required value={a.places ?? String(c.get('settings').workshops.default_places)} /></label>
        <Next />
      </Question>
    );
  }
  if (step === 'kids') return <YesNo {...ask} name="kids" title="Is it for children?" />;
  const hours = hoursFor(c, a);
  if (step === 'vol') return <YesNo {...ask} name="vol" title={`${hours.outside ? `${hours.outside} ` : ''}Do you need extra volunteers?`} />;
  if (step === 'hours') {
    return (
      <Question {...ask} title="When are volunteers needed?">
        <div class="stack">
          <label class="field">Start<input type="time" name="from" required value={a.from ?? hours.from} /></label>
          <label class="field">Finish<input type="time" name="to" required value={a.to ?? hours.to} /></label>
        </div>
        <Next />
      </Question>
    );
  }
  if (step === 'count') {
    return (
      <Question {...ask} title="How many volunteers?">
        <div class="grid3">{['1', '2', '3', '4', '5', '6'].map((n) => <Choice name="count" value={n}>{n}</Choice>)}</div>
      </Question>
    );
  }
  if (step === 'who') {
    const who = lined(a);
    return (
      <Question {...ask} title="Is anyone already lined up?">
        <div class="pick-list">
          {(await activeVolunteers(c.env.DB)).map((v) => <label class="check tap"><input type="checkbox" name="who" value={String(v.id)} checked={who.includes(v.id)} />{v.name}{v.inducted ? '' : ' (in induction)'}</label>)}
        </div>
        <button class="btn btn-primary btn-big btn-block" name="who" value="none">Next</button>
      </Question>
    );
  }
  if (step === 'note') {
    // A shift that runs longer than the event still says when the event is.
    const note = a.note ?? (isEvent(a) && (a.from !== a.start || a.to !== a.end) ? `${a.name}: ${times(a.start!, a.end!)}` : '');
    return (
      <Question {...ask} title="A note for volunteers?">
        <textarea name="note" rows={3} maxlength={300} required aria-label="Note for volunteers">{note}</textarea>
        <Next />
        <button class="btn btn-big btn-block" name="nonote" value="1" formnovalidate>No note</button>
      </Question>
    );
  }
  if (step === 'email') return <YesNo {...ask} name="notify" title={a.kind === 'closed' ? 'Email the volunteers on those days?' : 'Email volunteers?'} />;
  return check(c, ask);
}

/** Everything that is about to be saved, and who will be emailed. */
async function check(c: C, { a, box }: Ask) {
  const db = c.env.DB;
  const date = a.date!;
  const rows: [string, Child][] = [];
  let pill: Child;
  let warning: string | null = null;
  const range = (to: string) => `${prettyDate(date, true)}${to !== date ? ` – ${prettyDate(to, true)}` : ''}`;

  if (a.kind === 'closed') {
    pill = <Pill color="red">Closed</Pill>;
    const n = a.notify === 'yes' ? (await rosteredEmails(db, date, a.last!)).length : 0;
    rows.push(['When', range(a.last!)], ['Website banner', a.banner === 'yes' ? 'Yes' : 'No'], ['Email', n ? `${n} rostered volunteer${n === 1 ? '' : 's'}` : 'Nobody']);
  } else {
    const event = isEvent(a);
    const volunteers = needsVolunteers(a);
    pill = event ? <Pill color="dark">{a.type}</Pill>
      : volunteers ? <Pill color="olive">Extra shift</Pill>
      : <Pill color="grey">Note</Pill>;
    rows.push(['When', range(a.notime ? a.last! : date)]);
    if (event) {
      rows.push(
        ['Time', times(a.start!, a.end!)],
        ['Price', priceLabel(a.price!)],
        ['Bookings', a.book === 'yes' ? `${a.places} places${a.kids === 'yes' ? ', children' : ''}` : a.book === 'other' ? <span style="overflow-wrap:anywhere">{a.link}</span> : 'No'],
        ['Website', 'Publishes now'],
        ['Description', <span style="white-space:pre-wrap;overflow-wrap:anywhere">{a.about}</span>],
      );
      if (a.photo !== 'none') rows.push(['Photo', <img src={`${BASE}/photo-file?k=${encodeURIComponent(a.photo!)}`} alt="" style="max-width:100%;max-height:200px;border-radius:12px" />]);
    } else if (!volunteers && !a.notime) rows.push(['Time', times(a.start!, a.end!)]);
    const closed = event || volunteers ? await closureFor(db, date) : null;
    if (closed) warning = `The gallery is closed that day (${closed}), so ${volunteers ? 'the shift won’t show on the roster' : 'check the event is still on'}.`;
    if (volunteers) {
      const shift = shiftFrom(a);
      const on = (await activeVolunteers(db)).filter((v) => shift.who.includes(v.id));
      const need = Math.max(0, shift.volunteers - on.length);
      const told = a.notify !== 'yes' || closed ? [] : [...on.filter((v) => v.email).map((v) => v.name), ...(need ? [on.length ? 'all other volunteers' : 'All volunteers'] : [])];
      rows.push(
        [event ? 'Volunteers' : 'Time', times(shift.start, shift.end)],
        ['On it', on.length ? on.map((v) => v.name).join(', ') : 'Nobody yet'],
        ['Still needed', String(need)],
        ...(event ? [] : [['Website', a.public === 'yes' ? 'Shown as open' : 'No'] as [string, Child]]),
        ['Email', told.join(', ') || 'Nobody'],
      );
      if (a.note) rows.push(['Note', a.note]);
    }
  }

  return (
    <form method="post" action={BASE} class="stack-lg" onsubmit="if(this.sent)return false;this.sent=1">
      <Carry a={a} step="none" />
      <input type="hidden" name="token" value={randomToken(12)} />
      <Title box={box}>{a.name}</Title>
      <div>{pill}</div>
      <dl class="facts stacked">{rows.map(([k, v]) => <><dt>{k}</dt><dd>{v}</dd></>)}</dl>
      {warning ? <p class="notice notice-warn">{warning}</p> : null}
      <button class="btn btn-primary btn-big btn-block">{isEvent(a) ? 'Save and put on website' : 'Save'}</button>
    </form>
  );
}

addFlow.get('/photo-file', async (c) => {
  const key = c.req.query('k') ?? '';
  const obj = ADD_PHOTO.test(key) ? await c.env.UPLOADS?.get(key) : null;
  return obj ? serveUpload(obj, 'private, max-age=600') : c.notFound();
});

// The photo can't travel in the address like the other answers, so it waits in storage.
addFlow.post('/photo', async (c) => {
  const f = await form(c);
  const a = clean((k) => f[k]);
  const file = (await c.req.parseBody()).file;
  let error: string | null = null;
  if (f.remove) a.photo = 'none';
  else if (file instanceof File && file.size) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length > MAX_PHOTO || !cleanJpeg(bytes)) error = 'That photo didn’t load properly. Please choose it again.';
    else if (!c.env.UPLOADS) error = 'Photos can’t be saved right now.';
    else {
      a.photo = `website/add-${randomToken(12)}.jpg`;
      await c.env.UPLOADS.put(a.photo, bytes, { httpMetadata: { contentType: 'image/jpeg' } });
    }
  } else a.photo ??= 'none';
  return c.redirect(error ? withMsg(url(a, 'photo'), error) : url(a));
});

addFlow.post('/', async (c) => {
  const f = await form(c);
  const a = clean((k) => f[k]);
  const s = c.get('settings');
  // Saved only when every question has a good answer.
  if (problem(a, today(s.gallery.timezone)) || nextStep(a) !== 'check') return c.redirect(url(a));
  const date = a.date!;
  const done = (m: string) => c.redirect(withMsg(calendar(a), m));

  if (a.kind === 'closed') {
    const x = { from: date, to: a.last!, reason: a.name!, banner: a.banner === 'yes', notify: a.notify === 'yes' };
    await createClosure(c, { ...x, record: x });
    return done('Closure added.');
  }
  if (isEvent(a)) {
    if (!canPublish(c)) return c.redirect(url(a));
    const photoKey = a.photo === 'none' ? null : a.photo!;
    if (photoKey && !(await c.env.UPLOADS?.head(photoKey))) return c.redirect(withMsg(url({ ...a, photo: 'none' }, 'photo'), 'Please choose the photo again.'));
    const volunteers = needsVolunteers(a);
    const shift = volunteers ? shiftFrom(a) : null;
    const people = shift ? (await activeVolunteers(c.env.DB)).filter((v) => shift.who.includes(v.id)) : [];
    const made = await createEventEntry(c, f.token || randomToken(12), {
      title: a.name!, date, start: a.start!, end: a.end!, type: a.type!, about: a.about!, cents: priceCents(a.price)!, price: priceLabel(a.price!), link: a.book === 'other' ? a.link! : '', photoKey,
      bookings: a.book === 'yes' ? { places: Number(a.places), children: a.kids === 'yes' } : null,
      shift: shift && { start: shift.start, end: shift.end, volunteers: shift.volunteers, max: shift.max, note: a.note ?? '', notify: a.notify === 'yes', lined: people },
    });
    if (!made) return done(`${a.name} is already added.`);
    return done(`${a.name} added for ${prettyDate(date, true)}.${made.error ? ` Not on the website yet. ${made.error}` : ''}${made.told ? ' Volunteers have been emailed.' : ''}`);
  }
  if (needsVolunteers(a)) {
    const shift = shiftFrom(a);
    const people = (await activeVolunteers(c.env.DB)).filter((v) => shift.who.includes(v.id));
    const { closed, sent, on } = await createOneOff(c, {
      label: a.name!, date, start: shift.start, end: shift.end, volunteers: shift.volunteers, max: shift.max,
      note: a.note ?? '', public: a.public === 'yes', notify: a.notify === 'yes', lined: people,
    });
    const told = sent || (a.notify === 'yes' && !closed && on.some((p) => p.email));
    return done(`${a.name} added for ${prettyDate(date, true)}.${told ? ' Volunteers have been emailed.' : ''}${closed ? ` Note: the gallery is closed that day (${closed}), so the shift won't show until the closure is removed.` : ''}`);
  }
  const text = a.notime ? a.name! : `${a.name}, ${times(a.start!, a.end!)}`;
  await createNote(c, { from: date, to: a.notime ? a.last! : date, text });
  return done(`Added: ${text}.`);
});
