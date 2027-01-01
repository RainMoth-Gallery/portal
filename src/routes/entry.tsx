/** @jsxImportSource hono/jsx */
// One calendar entry: see it, change it, remove it, and its bookings. Also "Close today".
import { Hono, type Context } from 'hono';
import type { Child } from 'hono/jsx';
import type { AppEnv } from '../env';
import { render, form, msg, withMsg } from '../lib/page';
import { CommitteeShell, Flash, Pill, Choices } from '../views/ui';
import { requireSignIn, requirePerm, can } from '../lib/auth';
import { canEditCalendar } from '../lib/calendar';
import { GOLD_COIN, isGoldCoin, priceCents, priceLabel } from '../lib/addflow';
import { changeEntry, changeProblem, closeToday, entryOf, getChange, loadEntry, loadWorkshop, removeEntry, sendPending, KINDS, type Entry, type Kind, type Values } from '../lib/entries';
import { today, prettyDate, prettyTime } from '../lib/time';
import { randomToken } from '../lib/crypto';
import { readFile } from '../lib/github';
import { EVENTS_DIR, EVENT_TYPES, cleanJpeg, readEvent } from '../lib/website';
import { LIST, calendarUrl } from './roster_shift';
import { toCsv } from './committee';
import { canApprove as canPublish, MAX_PHOTO, PhotoShrink } from './website';

type C = Context<AppEnv>;
const ROSTER = '/committee/roster';
/** Back to the roster: the list if that is where they came from, or the calendar on that day. */
const home = (date: string, from?: string) => calendarUrl(date, from === 'list' ? 'list' : undefined);
const gone = (c: C) => c.redirect(withMsg(LIST, 'That has already gone.'));
const path = (kind: Kind, id: number) => `/committee/entry/${kind}/${id}`;
/** A full event's page can only be changed by someone who may publish to the website. */
const canChange = (c: C, e: Entry) => canEditCalendar(c) && (!e.web || canPublish(c));

export const entries = new Hono<AppEnv>();
entries.use('*', requireSignIn, requirePerm('committee.view'));

const Shell = ({ title, back, children }: { title: string; back: [string, string]; children?: Child }) => (
  <CommitteeShell active="Roster">
    <div><a class="btn" href={back[0]}><span aria-hidden="true">‹</span> {back[1]}</a></div>
    <h1 style="overflow-wrap:anywhere">{title}</h1>
    {children}
  </CommitteeShell>
);
const Facts = ({ rows }: { rows: [string, Child][] }) => <dl class="facts stacked">{rows.map(([k, v]) => <><dt>{k}</dt><dd>{v}</dd></>)}</dl>;
const range = (a: string, b: string) => `${prettyDate(a, true)}${b !== a ? ` – ${prettyDate(b, true)}` : ''}`;
const times = (a: string | null, b: string | null) => (a ? `${prettyTime(a)}${b ? ` – ${prettyTime(b)}` : ''}` : '');

// ---------- Close today ----------
entries.get('/close-today', (c) => {
  if (!canEditCalendar(c)) return c.redirect(ROSTER);
  return render(c, 'Close today', (
    <Shell title="Close today" back={[ROSTER, 'Roster']}>
      <Flash msg={msg(c)} kind="warn" />
      <form method="post" class="stack">
        <label class="field">Reason<input name="reason" required maxlength={120} autocomplete="off" /></label>
        <button class="btn btn-danger btn-big" data-confirm="Close the gallery today?" data-confirm-text="Everyone rostered today is emailed and a banner goes on the website." data-confirm-yes="Yes, close today">Close today</button>
      </form>
    </Shell>
  ));
});
entries.post('/close-today', async (c) => {
  if (!canEditCalendar(c)) return c.redirect(ROSTER);
  const reason = ((await form(c)).reason ?? '').slice(0, 120);
  if (!reason) return c.redirect(withMsg('/committee/entry/close-today', 'Please type a reason.'));
  await closeToday(c, reason);
  return c.redirect(withMsg(ROSTER, 'Closure added.'));
});

// ---------- A website event added with the Website pages ----------
entries.get('/web/:file', async (c) => {
  const file = c.req.param('file');
  if (!/^[\w.-]+\.md$/.test(file)) return gone(c);
  const text = await readFile(c.env, c.get('settings'), `${EVENTS_DIR}/${file}`).catch(() => undefined);
  if (text === undefined) return c.redirect(withMsg(LIST, 'The website couldn’t be reached.'));
  const e = text ? readEvent(text) : null;
  if (!e) return gone(c);
  return render(c, e.title, (
    <Shell title={e.title} back={[home(e.date, c.req.query('from')), 'Roster']}>
      <Flash msg={msg(c)} kind="warn" />
      <div><Pill color="dark">Website event</Pill></div>
      <Facts rows={[['When', prettyDate(e.date, true)], ['Time', times(e.startTime, e.endTime)], ['Kind', e.type], ['Price', e.price], ['Description', <span style="white-space:pre-wrap;overflow-wrap:anywhere">{e.summary}</span>]]} />
      {canPublish(c) ? (
        <form method="post" action="/website/events" class="stack">
          <input type="hidden" name="file" value={file} />
          <button class="btn btn-big" name="action" value="edit">Change</button>
          <button class="btn btn-big btn-danger" name="action" value="remove">Remove</button>
        </form>
      ) : null}
    </Shell>
  ));
});

// ---------- Bookings and attendance ----------
const bookingsPath = (id: number) => `/committee/entry/workshop/${id}/bookings`;

entries.get('/workshop/:id/bookings', async (c) => {
  const w = await loadWorkshop(c.env.DB, Number(c.req.param('id')));
  if (!w) return gone(c);
  const entry = await entryOf(c.env.DB, 'workshop', w.id);
  const edit = can(c, 'committee.edit');
  const here = w.bookings.filter((b) => b.attended).length;
  return render(c, 'Bookings', (
    <Shell title={w.title} back={w.cancelled_at ? [home(w.date), 'Roster'] : [entry ? path('event', entry) : path('workshop', w.id), 'Back']}>
      <Flash msg={msg(c)} />
      <p>{prettyDate(w.date, true)} {times(w.start_time, w.end_time)}</p>
      <div class="row">
        {w.cancelled_at ? <Pill color="red">Cancelled</Pill> : null}
        {w.children ? <Pill color="mustard">Children</Pill> : null}
        <b>{w.bookings.length}{w.places ? ` of ${w.places}` : ''} booked · {here} here</b>
      </div>
      {edit && !w.cancelled_at ? <a class="btn btn-primary btn-big" href={`${bookingsPath(w.id)}/new`}>Add a booking</a> : null}
      {w.bookings.length ? <a class="btn" href={`${bookingsPath(w.id)}.csv`}>Download the list</a> : null}
      {!w.cancelled_at ? <a class="btn" href={`/workshops/${w.id}`}>Open the sign-up page</a> : null}
      <div class="stack">
        {w.bookings.map((b) => (
          <div class="card stack" style="gap:8px">
            <b>{b.name}{b.guardian ? ` (with ${b.guardian})` : ''}</b>
            <span>{b.paid ? 'Paid' : 'Not paid'}{b.signup ? ' · booked online' : ''}{b.photo_consent ? ' · photo consent' : ''}</span>
            {edit && !w.cancelled_at ? <form method="post" action={`/committee/entry/booking/${b.id}/here`} class="stack"><button class={`btn ${b.attended ? 'btn-olive' : ''}`} aria-pressed={b.attended ? 'true' : 'false'}>{b.attended ? 'Here ✓' : 'Mark here'}</button></form> : null}
            {b.phone ? <a class="btn" href={`tel:${b.phone.replace(/[^+\d]/g, '')}`}>Ring {b.phone}</a> : null}
            {b.email ? <a class="btn" href={`mailto:${b.email}`}>Send an email</a> : null}
            {edit ? <form method="post" action={`/committee/entry/booking/${b.id}/remove`} class="stack"><button class="btn btn-danger" data-confirm={`Remove ${b.name}?`} data-confirm-yes="Yes, remove">Remove booking</button></form> : null}
          </div>
        ))}
      </div>
    </Shell>
  ));
});

entries.get('/workshop/:id/bookings.csv', async (c) => {
  const w = await loadWorkshop(c.env.DB, Number(c.req.param('id')));
  if (!w) return gone(c);
  const yes = (v: number | string | null) => (v ? 'yes' : 'no');
  const rows = w.bookings.map((b) => ({ Name: b.name, 'Parent or guardian': b.guardian, Phone: b.phone, Email: b.email, Paid: yes(b.paid), Here: yes(b.attended), 'Photos OK': yes(b.photo_consent), 'Booked online': yes(b.signup) }));
  return c.body(toCsv(rows), 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="rainmoth-workshop-${w.date}.csv"` });
});

entries.get('/workshop/:id/bookings/new', requirePerm('committee.edit'), async (c) => {
  const w = await loadWorkshop(c.env.DB, Number(c.req.param('id')));
  if (!w || w.cancelled_at) return gone(c);
  return render(c, 'Add a booking', (
    <Shell title="Add a booking" back={[bookingsPath(w.id), 'Back']}>
      <form method="post" action={bookingsPath(w.id)} class="stack" style="max-width:520px">
        <label class="field">Name<input name="name" required autocomplete="off" /></label>
        {w.children ? <label class="field">Parent or guardian<input name="guardian" autocomplete="off" /></label> : null}
        <label class="field">Phone<input name="phone" inputmode="tel" autocomplete="off" /></label>
        <label class="check tap"><input type="checkbox" name="paid" value="1" />Paid</label>
        <label class="check tap"><input type="checkbox" name="photo_consent" value="1" />Photo consent</label>
        <button class="btn btn-primary btn-big">Add booking</button>
      </form>
    </Shell>
  ));
});

entries.post('/workshop/:id/bookings', requirePerm('committee.edit'), async (c) => {
  const id = Number(c.req.param('id'));
  const f = await form(c);
  const w = await loadWorkshop(c.env.DB, id);
  if (!w || w.cancelled_at || !f.name) return c.redirect(bookingsPath(id));
  await c.env.DB.prepare('INSERT INTO workshop_bookings (workshop_id, name, guardian, phone, paid, photo_consent) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, f.name, f.guardian || null, f.phone || null, f.paid ? 1 : 0, f.photo_consent ? 1 : 0).run();
  return c.redirect(withMsg(bookingsPath(id), 'Booking added.'));
});

async function bookingChange(c: C, sql: string, done: string) {
  const id = Number(c.req.param('id'));
  const b = await c.env.DB.prepare('SELECT workshop_id FROM workshop_bookings WHERE id = ?').bind(id).first<{ workshop_id: number }>();
  if (!b) return gone(c);
  await c.env.DB.prepare(sql).bind(id).run();
  return c.redirect(done ? withMsg(bookingsPath(b.workshop_id), done) : bookingsPath(b.workshop_id));
}
entries.post('/booking/:id/here', requirePerm('committee.edit'), (c) => bookingChange(c, 'UPDATE workshop_bookings SET attended = 1 - attended WHERE id = ?', ''));
entries.post('/booking/:id/remove', requirePerm('committee.edit'), (c) => bookingChange(c, 'DELETE FROM workshop_bookings WHERE id = ?', 'Removed.'));

// ---------- One entry ----------
/** The entry in the address, or where to go instead. */
async function find(c: C): Promise<Entry | Response> {
  const kind = c.req.param('kind') as Kind;
  const id = Number(c.req.param('id'));
  if (!KINDS.includes(kind)) return gone(c);
  const whole = await entryOf(c.env.DB, kind, id);
  if (whole) return c.redirect(path('event', whole));
  return (await loadEntry(c, kind, id)) ?? gone(c);
}

/** "Try again" for an event that didn't reach the website, or didn't come off it. */
entries.post('/event/:id/publish', async (c) => {
  if (!canPublish(c)) return c.redirect(LIST);
  const id = Number(c.req.param('id'));
  const row = await c.env.DB.prepare('SELECT title, change_id FROM calendar_entries WHERE id = ?').bind(id).first<{ title: string; change_id: number }>();
  const change = row ? await getChange(c.env.DB, row.change_id) : null;
  if (!row || !change || change.status === 'published') return c.redirect(LIST);
  const removing = change.action === 'remove';
  const error = await sendPending(c, change);
  if (error) return c.redirect(withMsg(LIST, `${removing ? 'Still' : 'Not'} on the website${removing ? '' : ' yet'}. ${error}`));
  if (removing) await c.env.DB.prepare('DELETE FROM calendar_entries WHERE id = ?').bind(id).run();
  return c.redirect(withMsg(LIST, removing ? `${row.title} is off the website.` : `${row.title} is on the website.`));
});

const LABEL: Record<Kind, [string, 'dark' | 'red' | 'mustard' | 'olive' | 'grey']> = {
  event: ['Event', 'dark'], closure: ['Closed', 'red'], workshop: ['Workshop', 'mustard'], shift: ['Extra shift', 'olive'], note: ['Note', 'grey'],
};

entries.get('/:kind/:id', async (c) => {
  const e = await find(c);
  if (e instanceof Response) return e;
  const x = e.shift;
  const w = e.workshop;
  const web = e.web;
  const leaving = web?.state === 'leaving';
  const data = web?.data;
  const rows: [string, Child][] = [['When', range(e.date, e.last)]];
  const time = data ? times(data.startTime, data.endTime) : times(w?.start_time ?? null, w?.end_time ?? null);
  if (time) rows.push(['Time', time]);
  if (data) rows.push(['Kind', data.type], ['Price', data.price]);
  if (data?.bookingLink && !w) rows.push(['Booking', <span style="overflow-wrap:anywhere">{data.bookingLink}</span>]);
  if (e.closure) rows.push(['Website banner', e.closure.show_banner ? 'Yes' : 'No']);
  if (w) rows.push(['Booked', `${w.bookings.length}${w.places ? ` of ${w.places}` : ''}${w.children ? ', children' : ''}`]);
  if (x) {
    rows.push(['Shift', times(x.start, x.end)], ['Volunteers', `${x.on.length} of ${x.volunteers}`], ['On it', x.on.map((p) => p.name).join(', ') || 'Nobody yet']);
    if (x.note) rows.push(['Note', x.note]);
    if (e.kind === 'shift') rows.push(['Website', x.public ? 'Extra opening' : 'No']);
  }
  if (data) rows.push(['Description', <span style="white-space:pre-wrap;overflow-wrap:anywhere">{data.summary}</span>]);
  const paid = w?.bookings.filter((b) => b.paid).length ?? 0;
  const booked = w && w.date >= today(c.get('settings').gallery.timezone) ? w.bookings.filter((b) => b.email).length : 0;
  const losing = [
    x?.on.length ? `${x.on.length} on the shift will be emailed.` : '',
    w?.bookings.length ? `${w.bookings.length} booked, ${paid} paid.` : '',
    booked ? `${booked} booked will be emailed.` : '',
    e.closure ? 'The gallery will show as open again.' : '',
    web && web.state !== 'off' ? 'The event comes off the website.' : '',
  ].filter(Boolean).join(' ');
  const image = data?.image ? (data.image.startsWith('/') ? c.get('settings').gallery.website + data.image : data.image) : null;
  return render(c, e.title, (
    <Shell title={e.title} back={[home(e.date, c.req.query('from')), 'Roster']}>
      <Flash msg={msg(c)} />
      <div><Pill color={LABEL[e.kind][1]}>{LABEL[e.kind][0]}</Pill></div>
      {web?.state === 'pending' ? <div class="notice notice-warn">Not on the website yet</div> : null}
      {leaving ? <div class="notice notice-warn">Still on the website</div> : null}
      {web?.state === 'off' ? <div class="notice notice-warn">Not on the website</div> : null}
      {image ? <img src={image} alt="" style="max-width:100%;max-height:240px;object-fit:contain;align-self:flex-start;border-radius:12px" /> : null}
      <Facts rows={rows} />
      <div class="stack" style="max-width:420px">
        {(web?.state === 'pending' || leaving) && canPublish(c) ? <form method="post" action={`/committee/entry/event/${e.id}/publish`}><button class="btn btn-primary btn-big btn-block" data-confirm={leaving ? `Take ${e.title} off the website?` : `Put ${e.title} on the website?`} data-confirm-text={leaving ? 'Visitors will no longer see it.' : 'Anyone can see it.'} data-confirm-yes={leaving ? 'Yes, take it off' : 'Yes, put it on'}>{leaving ? 'Take off website' : 'Put on website'}</button></form> : null}
        {w ? <a class="btn btn-big" href={bookingsPath(w.id)}>Bookings</a> : null}
        {x && canEditCalendar(c) && !leaving ? <a class="btn btn-big" href={`/committee/roster/shift?date=${x.date}&slot=x${x.id}`}>People on the shift</a> : null}
        {canChange(c, e) && !leaving ? (
          <>
            <a class="btn btn-big" href={`${path(e.kind, e.id)}/change`}>Change</a>
            <form method="post" action={`${path(e.kind, e.id)}/remove`}>{c.req.query('from') === 'list' ? <input type="hidden" name="from" value="list" /> : null}<button class="btn btn-big btn-block btn-danger" data-confirm={`Remove ${e.title}?`} data-confirm-text={losing} data-confirm-yes="Yes, remove it">Remove</button></form>
          </>
        ) : null}
      </div>
    </Shell>
  ));
});

/** What the change form starts with. */
function current(e: Entry): Values {
  const d = e.web?.data;
  const w = e.workshop;
  const x = e.shift;
  const price = priceCents(d?.price.replace(/^\$/, '') || (w?.price_cents != null ? String(w.price_cents / 100) : ''));
  const gold = isGoldCoin(d?.price);
  return {
    name: e.title, date: e.date, last: e.last,
    start: d?.startTime ?? w?.start_time ?? '', end: d?.endTime ?? w?.end_time ?? '',
    type: d?.type ?? '', about: d?.summary ?? '', price: gold ? GOLD_COIN : price == null ? '' : String(price / 100), link: d?.bookingLink ?? '',
    places: w?.places ? String(w.places) : '', kids: w?.children ? '1' : '',
    from: x?.start ?? '', to: x?.end ?? '', volunteers: x ? String(x.volunteers) : '', max: x?.max ? String(x.max) : '', note: x?.note ?? '',
    public: x?.public ? '1' : '', banner: e.closure?.show_banner ? '1' : '', notify: '1',
  };
}

type Field = 'name' | 'date' | 'time' | 'type' | 'about' | 'photo' | 'price' | 'link' | 'places' | 'shift' | 'volunteers' | 'note' | 'website' | 'banner';
/** The answers each question sets. */
const ASKS: Record<Field, (keyof Values)[]> = {
  name: ['name'], date: ['date', 'last'], time: ['start', 'end'], type: ['type'], about: ['about'], photo: ['nophoto'], price: ['price'], link: ['link'],
  places: ['places', 'kids'], shift: ['from', 'to'], volunteers: ['volunteers', 'max'], note: ['note'], website: ['public'], banner: ['banner'],
};
/** The questions that change what the website says. */
const ON_WEBSITE: Field[] = ['name', 'date', 'time', 'type', 'about', 'photo', 'price', 'link'];
const page = (e: Entry) => (e.web && e.web.state !== 'off' ? e.web.data : null);
const imageUrl = (c: C, image: string) => (image.startsWith('/') ? c.get('settings').gallery.website + image : image);

/** What can be changed about this entry, with what each says now. */
function fields(e: Entry): [Field, string, string][] {
  const v = current(e);
  const d = page(e);
  const out: [Field, string, string][] = [['name', 'Name', e.title], ['date', 'Date', range(e.date, e.last)]];
  if (d || e.workshop) out.push(['time', 'Time', times(v.start ?? null, v.end ?? null) || 'Not set']);
  if (d) out.push(['type', 'Kind of event', d.type], ['about', 'Description', d.summary], ['photo', 'Photo', d.image ? 'Has a photo' : 'No photo']);
  if (d || e.workshop) out.push(['price', 'Price', v.price ? priceLabel(v.price) : d?.price || 'Not set']);
  // Bookings taken here are the Bookings button's job.
  if (d && !e.workshop) out.push(['link', 'Booking on another website', d.bookingLink || 'No']);
  if (e.workshop) out.push(['places', 'Places', `${v.places || 'No limit'}${v.kids ? ', children' : ''}`]);
  if (e.shift) out.push(['shift', 'Shift times', times(e.shift.start, e.shift.end)], ['volunteers', 'Volunteers', String(e.shift.volunteers)], ['note', 'Note for volunteers', e.shift.note || 'None']);
  if (e.kind === 'shift') out.push(['website', 'On the website', e.shift?.public ? 'Extra opening' : 'No']);
  if (e.closure) out.push(['banner', 'Website banner', e.closure.show_banner ? 'Yes' : 'No']);
  return out;
}

/** Who would be emailed by changing this, as the label on its tick box. */
function emailLabel(e: Entry, field: Field): string | null {
  if (e.closure) return field === 'date' ? 'Email rostered volunteers' : null;
  const booked = field === 'date' || field === 'time' ? e.workshop?.bookings.filter((b) => b.email).length ?? 0 : 0;
  const rostered = field === 'date' || field === 'shift' ? e.shift?.on.filter((p) => p.email).length ?? 0 : 0;
  const n = booked + rostered;
  return n ? `Email ${n} ${n === 1 ? 'person' : 'people'}` : null;
}

function questionPage(c: C, e: Entry, field: Field, v: Values, error: string | null) {
  const ranged = e.kind === 'closure' || e.kind === 'note';
  const now = today(c.get('settings').gallery.timezone);
  const d = page(e);
  const image = d?.image ? imageUrl(c, d.image) : null;
  const label = fields(e).find(([k]) => k === field)![1];
  const email = emailLabel(e, field);
  return render(c, `Change ${e.title}`, (
    <Shell title={label} back={[`${path(e.kind, e.id)}/change`, 'Back']}>
      <form method="post" enctype="multipart/form-data" class="stack" style="max-width:520px">
        {field === 'name' ? <input name="name" required maxlength={e.shift ? 60 : 120} value={v.name} autocomplete="off" aria-label="Name" /> : null}
        {field === 'date' ? (
          <>
            <label class="field">{ranged ? 'First day' : 'Date'}<input type="date" name="date" required min={e.date < now ? e.date : now} value={v.date} /></label>
            {ranged ? <label class="field">Last day<input type="date" name="last" required min={now} value={v.last} /></label> : null}
          </>
        ) : null}
        {field === 'time' ? (
          <>
            <label class="field">Start<input type="time" name="start" required={!!e.web} value={v.start} /></label>
            <label class="field">Finish<input type="time" name="end" required={!!e.web} value={v.end} /></label>
          </>
        ) : null}
        {field === 'type' ? <Choices name="type" options={EVENT_TYPES} cols={1} selected={v.type} required /> : null}
        {field === 'about' ? <textarea name="about" rows={8} maxlength={1000} required aria-label="Description">{v.about}</textarea> : null}
        {field === 'price' ? <label class="field">Dollars<input name="price" inputmode="decimal" autocomplete="off" required value={isGoldCoin(v.price) ? '' : v.price} /></label> : null}
        {field === 'link' ? <label class="field">Web address<input name="link" maxlength={300} inputmode="url" autocomplete="off" placeholder="https://" value={v.link} /></label> : null}
        {field === 'places' ? (
          <>
            <label class="field">Places<input type="number" name="places" min={1} max={500} required value={v.places} /></label>
            <label class="check tap"><input type="checkbox" name="kids" value="1" checked={!!v.kids} />For children</label>
          </>
        ) : null}
        {field === 'photo' ? (
          <>
            <img id="preview" src={image ?? undefined} hidden={!image} alt="Photo" style="width:100%;max-height:320px;object-fit:contain;border-radius:12px" />
            <input type="file" id="file" name="file" accept="image/*" class="visually-hidden" />
            <label for="file" class="btn btn-big">{image ? 'Choose a different photo' : 'Choose a photo'}</label>
            <p class="notice notice-warn" id="photo-error" role="alert" hidden />
          </>
        ) : null}
        {field === 'shift' ? (
          <>
            <label class="field">From<input type="time" name="from" required value={v.from} /></label>
            <label class="field">To<input type="time" name="to" required value={v.to} /></label>
          </>
        ) : null}
        {field === 'volunteers' ? (
          <>
            <label class="field">How many<input type="number" name="volunteers" min={1} max={6} required value={v.volunteers} /></label>
            <label class="field">Most allowed<input type="number" name="max" min={1} max={6} value={v.max} /></label>
          </>
        ) : null}
        {field === 'note' ? <textarea name="note" rows={4} maxlength={300} aria-label="Note for volunteers">{v.note}</textarea> : null}
        {field === 'website' ? <label class="check tap"><input type="checkbox" name="public" value="1" checked={!!v.public} />List as an extra opening</label> : null}
        {field === 'banner' ? <label class="check tap"><input type="checkbox" name="banner" value="1" checked={!!v.banner} />Show a banner on the website</label> : null}
        {email ? <label class="check tap"><input type="checkbox" name="notify" value="1" checked={!!v.notify} />{email}</label> : null}
        {error ? <div class="notice notice-warn" role="alert">{error}</div> : null}
        <button class="btn btn-primary btn-big" id="next">{d && ON_WEBSITE.includes(field) ? 'Save and update website' : 'Save'}</button>
        {field === 'price' ? [GOLD_COIN, 'Free'].map((x) => <button class="btn btn-big" name="word" value={x} formnovalidate>{x}</button>) : null}
        {field === 'photo' && image ? <button class="btn btn-big btn-danger" name="nophoto" value="1">Take the photo off</button> : null}
      </form>
      {field === 'photo' ? <PhotoShrink /> : null}
    </Shell>
  ), error ? 400 : 200);
}

entries.get('/:kind/:id/change', async (c) => {
  const e = await find(c);
  if (e instanceof Response) return e;
  if (!canChange(c, e) || e.web?.state === 'leaving') return c.redirect(path(e.kind, e.id));
  return render(c, `Change ${e.title}`, (
    <Shell title="Change what?" back={[path(e.kind, e.id), 'Back']}>
      <div class="stack" style="max-width:520px">
        {fields(e).map(([key, label, value]) => (
          <a class="shift" href={`${path(e.kind, e.id)}/change/${key}`}>
            <span style="min-width:0"><b>{label}</b><small style="overflow-wrap:anywhere;display:block">{value.length > 80 ? `${value.slice(0, 80)}…` : value}</small></span>
            <span aria-hidden="true">›</span>
          </a>
        ))}
      </div>
    </Shell>
  ));
});

/** The entry and the question in the address. */
async function question(c: C): Promise<{ e: Entry; field: Field } | Response> {
  const e = await find(c);
  if (e instanceof Response) return e;
  const field = c.req.param('field') as Field;
  if (!canChange(c, e) || e.web?.state === 'leaving' || !fields(e).some(([k]) => k === field)) return c.redirect(path(e.kind, e.id));
  return { e, field };
}

entries.get('/:kind/:id/change/:field', async (c) => {
  const q = await question(c);
  return q instanceof Response ? q : questionPage(c, q.e, q.field, current(q.e), null);
});

entries.post('/:kind/:id/change/:field', async (c) => {
  const q = await question(c);
  if (q instanceof Response) return q;
  const { e, field } = q;
  const posted: Values = await form(c);
  // Everything this question doesn't ask stays as it is.
  const v: Values = current(e);
  delete v.notify;
  for (const k of ASKS[field]) v[k] = posted[k];
  // The "Gold coin donation" and "Free" buttons.
  const { word } = posted as Record<string, string>;
  if (field === 'price' && word) v.price = word === GOLD_COIN ? GOLD_COIN : '0';
  if (posted.notify) v.notify = posted.notify;
  if (v.about) v.about = v.about.replace(/\r\n/g, '\n').slice(0, 1000);
  if (v.note) v.note = v.note.slice(0, 300);
  const cents = v.price ? priceCents(v.price) : null;
  let error = changeProblem(e, v, cents, today(c.get('settings').gallery.timezone));
  let photoKey: string | null = null;
  const file = (await c.req.parseBody()).file;
  if (!error && field === 'photo' && !v.nophoto && file instanceof File && file.size) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length > MAX_PHOTO || !cleanJpeg(bytes)) error = 'That photo didn’t load properly. Please choose it again.';
    else if (!c.env.UPLOADS) error = 'Photos can’t be saved right now.';
    else {
      photoKey = `website/add-${randomToken(12)}.jpg`;
      await c.env.UPLOADS.put(photoKey, bytes, { httpMetadata: { contentType: 'image/jpeg' } });
    }
  }
  if (error) return questionPage(c, e, field, v, error);
  return c.redirect(withMsg(path(e.kind, e.id), await changeEntry(c, e, v, cents, photoKey)));
});

entries.post('/:kind/:id/remove', async (c) => {
  const e = await find(c);
  if (e instanceof Response) return e;
  if (!canChange(c, e)) return c.redirect(path(e.kind, e.id));
  const { from } = await form(c);
  const { message, bookings } = await removeEntry(c, e);
  // People who booked still need to be rung or refunded: their details are on the bookings page.
  return c.redirect(withMsg(bookings ? bookingsPath(bookings) : home(e.date, from), message));
});
