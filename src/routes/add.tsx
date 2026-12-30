/** @jsxImportSource hono/jsx */
// The committee's "Add to calendar": one question per screen, then check and save.
import { Hono, type Context } from 'hono';
import type { Child } from 'hono/jsx';
import type { AppEnv } from '../env';
import { render, form, withMsg } from '../lib/page';
import { PhoneShell, Flash, Pill } from '../views/ui';
import { requireSignIn, requirePerm } from '../lib/auth';
import { canEditCalendar, createClosure, createNote, createOneOff, activeVolunteers, rosteredEmails } from '../lib/calendar';
import { ADD_PHOTO, ASKS, isEvent, needsVolunteers, nextStep, outsideHours, priceCents, priceText, problem, steps, type Answers, type Step } from '../lib/addflow';
import { closureFor } from '../lib/roster';
import { createEventEntry } from '../lib/entries';
import { randomToken } from '../lib/crypto';
import { serveUpload } from '../lib/uploads';
import { EVENT_TYPES, cleanJpeg } from '../lib/website';
import { canApprove as canPublish, MAX_PHOTO, PhotoShrink } from './website';
import { today, prettyDate, prettyTime, weekday } from '../lib/time';

type C = Context<AppEnv>;
const BASE = '/committee/add';
const DONE = '/committee/roster/coming-up';
const KEYS = ['name', 'date', 'closed', 'last', 'banner', 'notify', 'start', 'end', 'notime', 'public', 'vol', 'from', 'to', 'count', 'max', 'note', 'who', 'type', 'about', 'photo', 'price', 'book', 'places', 'kids'] as const;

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
  if (a.name) a.name = a.name.slice(0, 120);
  if (a.about) a.about = a.about.replace(/\r\n/g, '\n').slice(0, 1000);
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
const Carry = ({ a, step }: { a: Answers; step: Step | 'none' }) => (
  <>{Object.entries(a).filter(([k]) => step === 'none' || !ASKS[step].includes(k as keyof Answers)).map(([k, v]) => <input type="hidden" name={k} value={v} />)}</>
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
  if (c.req.query('free')) a.price = '0';
  if (a.public === 'event' && !canPublish(c)) delete a.public;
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
      <Flash msg={wrong?.message ?? c.req.query('msg')} kind="warn" />
      {body}
    </PhoneShell>
  ));
});

async function screen(c: C, a: Answers, step: Step, hours: ReturnType<typeof hoursFor>, now: string) {
  const db = c.env.DB;
  if (step === 'what') {
    return (
      <Question a={a} step={step} title="What is it?">
        <label class="field">Name<input name="name" required maxlength={120} value={a.name} autocomplete="off" /></label>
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
        <label class="check tap"><input type="checkbox" name="banner" value="1" checked={first || !!a.banner} />Show a banner on the website</label>
        <label class="check tap"><input type="checkbox" name="notify" value="1" checked={first || !!a.notify} />Email rostered volunteers</label>
        <Next />
      </Question>
    );
  }
  if (step === 'time') {
    return (
      <Question a={a} step={step} title="What time?">
        <div class="stack">
          <label class="field">Start<input type="time" name="start" required value={a.start} /></label>
          <label class="field">Finish<input type="time" name="end" required value={a.end} /></label>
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
          {canPublish(c) ? <Choice name="public" value="event">Full event</Choice> : null}
        </div>
      </Question>
    );
  }
  if (step === 'type') {
    return (
      <Question a={a} step={step} title="What kind?">
        <div class="stack">{EVENT_TYPES.map((t) => <Choice name="type" value={t}>{t}</Choice>)}</div>
      </Question>
    );
  }
  if (step === 'about') {
    return (
      <Question a={a} step={step} title="Description">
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
          <h1>Photo</h1>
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
      <Question a={a} step={step} title="Price">
        <label class="field">Dollars<input name="price" required inputmode="decimal" autocomplete="off" value={a.price} /></label>
        <Next />
        <button class="btn btn-big btn-block" name="free" value="1" formnovalidate>Free</button>
      </Question>
    );
  }
  if (step === 'book') {
    return (
      <Question a={a} step={step} title="Bookings here?">
        <div class="stack">
          <Choice name="book" value="yes">Yes</Choice>
          <Choice name="book" value="no">No</Choice>
        </div>
      </Question>
    );
  }
  if (step === 'places') {
    return (
      <Question a={a} step={step} title="How many places?">
        <label class="field">Places<input type="number" name="places" min={1} max={500} required value={a.places ?? String(c.get('settings').workshops.default_places)} /></label>
        <label class="check tap"><input type="checkbox" name="kids" value="1" checked={!!a.kids} />For children</label>
        <Next />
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
          <div class="stack">
            <label class="field">From<input type="time" name="from" required value={from} /></label>
            <label class="field">To<input type="time" name="to" required value={to} /></label>
          </div>
        )}
        <div class="stack">
          <label class="field">How many<input type="number" name="count" min={1} max={6} required value={a.count ?? '2'} /></label>
          <label class="field">Most allowed<input type="number" name="max" min={1} max={6} value={a.max ?? '3'} /></label>
        </div>
        <details class="card" open={who.length > 0}>
          <summary class="tap"><b>Anyone already lined up?</b></summary>
          <div class="stack" style="margin-top:12px">
            {vols.map((v) => <label class="check tap"><input type="checkbox" name="who" value={String(v.id)} checked={who.includes(v.id)} />{v.name}{v.inducted ? '' : ' (in induction)'}</label>)}
          </div>
        </details>
        <label class="field">Note for volunteers (optional)<textarea name="note" rows={2} maxlength={300}>{note}</textarea></label>
        <label class="check tap"><input type="checkbox" name="notify" value="1" checked={!a.count || !!a.notify} />Email volunteers</label>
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
  } else {
    const event = isEvent(a);
    const volunteers = needsVolunteers(a);
    pill = event ? <Pill color="dark">{a.type}</Pill>
      : volunteers ? <Pill color="olive">{a.public === 'yes' ? 'Also open, on the website' : 'Extra volunteers'}</Pill>
      : <Pill color="grey">What’s on</Pill>;
    rows.push(['When', range(a.notime ? a.last! : date)]);
    if (event) {
      rows.push(
        ['Time', times(a.start!, a.end!)],
        ['Price', priceText(priceCents(a.price)!)],
        ['Bookings', a.book === 'yes' ? `${a.places} places${a.kids ? ', children' : ''}` : 'No'],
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
      const told = !a.notify || closed ? [] : [...on.filter((v) => v.email).map((v) => v.name), ...(need ? [on.length ? 'all other volunteers' : 'All volunteers'] : [])];
      rows.push(
        [a.public === 'yes' ? 'Open' : 'Shift', times(shift.start, shift.end)],
        ['On it', on.length ? on.map((v) => v.name).join(', ') : 'Nobody yet'],
        ['Still needed', String(need)],
        ['Most allowed', String(shift.max)],
        ['Email', told.join(', ') || 'Nobody'],
      );
      if (a.note) rows.push(['Note', a.note]);
    }
  }

  return (
    <form method="post" action={BASE} class="stack-lg" onsubmit="if(this.sent)return false;this.sent=1">
      <Carry a={a} step="none" />
      <input type="hidden" name="token" value={randomToken(12)} />
      <h1>{a.name}</h1>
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
  if (isEvent(a)) {
    if (!canPublish(c)) return c.redirect(url(a));
    const photoKey = a.photo === 'none' ? null : a.photo!;
    if (photoKey && !(await c.env.UPLOADS?.head(photoKey))) return c.redirect(withMsg(url({ ...a, photo: 'none' }, 'photo'), 'Please choose the photo again.'));
    const volunteers = needsVolunteers(a);
    const shift = volunteers ? shiftFrom(a) : null;
    const people = shift ? (await activeVolunteers(c.env.DB)).filter((v) => shift.who.includes(v.id)) : [];
    const made = await createEventEntry(c, f.token || randomToken(12), {
      title: a.name!, date, start: a.start!, end: a.end!, type: a.type!, about: a.about!, cents: priceCents(a.price)!, photoKey,
      bookings: a.book === 'yes' ? { places: Number(a.places), children: !!a.kids } : null,
      shift: shift && { start: shift.start, end: shift.end, volunteers: shift.volunteers, max: shift.max, note: a.note ?? '', notify: !!a.notify, lined: people },
    });
    if (!made) return done(`${a.name} is already added.`);
    return done(`${a.name} added for ${prettyDate(date, true)}.${made.error ? ` Not on the website yet. ${made.error}` : ''}${made.told ? ' Volunteers have been emailed.' : ''}`);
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
