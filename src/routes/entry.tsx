/** @jsxImportSource hono/jsx */
// One calendar entry: see it, change it, remove it, and its bookings. Also "Close today".
import { Hono, type Context } from 'hono';
import type { Child } from 'hono/jsx';
import type { AppEnv } from '../env';
import { render, form, msg, withMsg } from '../lib/page';
import { CommitteeShell, Flash, Pill } from '../views/ui';
import { requireSignIn, requirePerm, can } from '../lib/auth';
import { canEditCalendar } from '../lib/calendar';
import { priceCents } from '../lib/addflow';
import { changeEntry, changeProblem, closeToday, entryOf, getChange, loadEntry, loadWorkshop, removeEntry, sendPending, KINDS, type Entry, type Kind, type Values } from '../lib/entries';
import { today, prettyDate, prettyTime } from '../lib/time';
import { randomToken } from '../lib/crypto';
import { readFile } from '../lib/github';
import { EVENTS_DIR, EVENT_TYPES, cleanJpeg, readEvent } from '../lib/website';
import { canApprove as canPublish, canUse as canUseWebsite, MAX_PHOTO, PhotoShrink } from './website';

type C = Context<AppEnv>;
const DONE = '/committee/roster/coming-up';
const gone = (c: C) => c.redirect(withMsg(DONE, 'That has already gone.'));
const path = (kind: Kind, id: number) => `/committee/entry/${kind}/${id}`;
/** A full event's page can only be changed by someone who may publish to the website. */
const canChange = (c: C, e: Entry) => canEditCalendar(c) && (!e.web || canPublish(c));

export const entries = new Hono<AppEnv>();
entries.use('*', requireSignIn, requirePerm('committee.view'));

const Shell = ({ title, back, children }: { title: string; back: [string, string]; children?: Child }) => (
  <CommitteeShell active="Roster" tab="Coming up">
    <p><a href={back[0]}>‹ {back[1]}</a></p>
    <h1 style="overflow-wrap:anywhere">{title}</h1>
    {children}
  </CommitteeShell>
);
const Facts = ({ rows }: { rows: [string, Child][] }) => <dl class="facts">{rows.map(([k, v]) => <><dt>{k}</dt><dd>{v}</dd></>)}</dl>;
const range = (a: string, b: string) => `${prettyDate(a, true)}${b !== a ? ` – ${prettyDate(b, true)}` : ''}`;
const times = (a: string | null, b: string | null) => (a ? `${prettyTime(a)}${b ? ` – ${prettyTime(b)}` : ''}` : '');

// ---------- Close today ----------
entries.get('/close-today', (c) => {
  if (!canEditCalendar(c)) return c.redirect(DONE);
  return render(c, 'Close today', (
    <Shell title="Close today" back={[DONE, 'Coming up']}>
      <Flash msg={msg(c)} kind="warn" />
      <form method="post" class="stack">
        <label class="field">Reason<input name="reason" required maxlength={120} autocomplete="off" /></label>
        <button class="btn btn-danger btn-big" data-confirm="Close the gallery today?" data-confirm-text="Everyone rostered today is emailed and a banner goes on the website." data-confirm-yes="Yes, close today">Close today</button>
      </form>
    </Shell>
  ));
});
entries.post('/close-today', async (c) => {
  if (!canEditCalendar(c)) return c.redirect(DONE);
  const reason = ((await form(c)).reason ?? '').slice(0, 120);
  if (!reason) return c.redirect(withMsg('/committee/entry/close-today', 'Please type a reason.'));
  await closeToday(c, reason);
  return c.redirect(withMsg(DONE, 'Closure added.'));
});

// ---------- A website event added with the Website pages ----------
entries.get('/web/:file', async (c) => {
  const file = c.req.param('file');
  if (!/^[\w.-]+\.md$/.test(file)) return gone(c);
  const text = await readFile(c.env, c.get('settings'), `${EVENTS_DIR}/${file}`).catch(() => undefined);
  if (text === undefined) return c.redirect(withMsg(DONE, 'The website couldn’t be reached.'));
  const e = text ? readEvent(text) : null;
  if (!e) return gone(c);
  return render(c, e.title, (
    <Shell title={e.title} back={[DONE, 'Coming up']}>
      <div><Pill color="dark">Website event</Pill></div>
      <Facts rows={[['When', prettyDate(e.date, true)], ['Time', times(e.startTime, e.endTime)], ['Kind', e.type], ['Price', e.price], ['Description', <span style="white-space:pre-wrap;overflow-wrap:anywhere">{e.summary}</span>]]} />
      {canUseWebsite(c) ? (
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
    <Shell title={w.title} back={w.cancelled_at ? [DONE, 'Coming up'] : [entry ? path('event', entry) : path('workshop', w.id), 'Back']}>
      <Flash msg={msg(c)} />
      <p>{prettyDate(w.date, true)} {times(w.start_time, w.end_time)}</p>
      <div class="row">
        {w.cancelled_at ? <Pill color="red">Cancelled</Pill> : null}
        {w.children ? <Pill color="mustard">Children</Pill> : null}
        <b>{w.bookings.length}{w.places ? ` of ${w.places}` : ''} booked · {here} here</b>
      </div>
      <div class="stack">
        {w.bookings.map((b) => (
          <div class="card stack" style="gap:6px">
            <b>{b.name}{b.guardian ? ` (with ${b.guardian})` : ''}</b>
            {b.phone ? <a href={`tel:${b.phone.replace(/[^+\d]/g, '')}`}>{b.phone}</a> : null}
            {b.email ? <a href={`mailto:${b.email}`} style="overflow-wrap:anywhere">{b.email}</a> : null}
            <small class="muted">{b.paid ? 'Paid' : 'Not paid'}{b.photo_consent ? ' · photo consent' : ''}</small>
            {edit ? (
              <div class="row">
                {w.cancelled_at ? null : <form method="post" action={`/committee/entry/booking/${b.id}/here`}><button class={`btn btn-sm ${b.attended ? 'btn-olive' : ''}`} aria-pressed={b.attended ? 'true' : 'false'}>{b.attended ? 'Here ✓' : 'Mark here'}</button></form>}
                <form method="post" action={`/committee/entry/booking/${b.id}/remove`}><button class="btn btn-sm btn-danger" data-confirm={`Remove ${b.name}?`} data-confirm-yes="Yes, remove">Remove</button></form>
              </div>
            ) : null}
          </div>
        ))}
      </div>
      {edit && !w.cancelled_at ? (
        <form method="post" class="stack card">
          <h2>Add a booking</h2>
          <label class="field">Name<input name="name" required autocomplete="off" /></label>
          <label class="field">Parent or guardian<input name="guardian" autocomplete="off" /></label>
          <label class="field">Phone<input name="phone" inputmode="tel" autocomplete="off" /></label>
          <label class="check"><input type="checkbox" name="paid" value="1" />Paid</label>
          <label class="check"><input type="checkbox" name="photo_consent" value="1" />Photo consent</label>
          <button class="btn btn-primary">Add booking</button>
        </form>
      ) : null}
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
  if (!canPublish(c)) return c.redirect(DONE);
  const id = Number(c.req.param('id'));
  const row = await c.env.DB.prepare('SELECT title, change_id FROM calendar_entries WHERE id = ?').bind(id).first<{ title: string; change_id: number }>();
  const change = row ? await getChange(c.env.DB, row.change_id) : null;
  if (!row || !change || change.status === 'published') return c.redirect(DONE);
  const removing = change.action === 'remove';
  const error = await sendPending(c, change);
  if (error) return c.redirect(withMsg(DONE, `${removing ? 'Still' : 'Not'} on the website${removing ? '' : ' yet'}. ${error}`));
  if (removing) await c.env.DB.prepare('DELETE FROM calendar_entries WHERE id = ?').bind(id).run();
  return c.redirect(withMsg(DONE, removing ? `${row.title} is off the website.` : `${row.title} is on the website.`));
});

const LABEL: Record<Kind, [string, 'dark' | 'red' | 'mustard' | 'olive' | 'grey']> = {
  event: ['Event', 'dark'], closure: ['Closed', 'red'], workshop: ['Workshop', 'mustard'], shift: ['One-off shift', 'olive'], note: ['What’s on', 'grey'],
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
  if (e.closure) rows.push(['Website banner', e.closure.show_banner ? 'Yes' : 'No']);
  if (w) rows.push(['Booked', `${w.bookings.length}${w.places ? ` of ${w.places}` : ''}${w.children ? ', children' : ''}`]);
  if (x) {
    rows.push(['Shift', times(x.start, x.end)], ['Volunteers', `${x.on.length} of ${x.volunteers}`], ['On it', x.on.map((p) => p.name).join(', ') || 'Nobody yet']);
    if (x.note) rows.push(['Note', x.note]);
    if (e.kind === 'shift') rows.push(['Website', x.public ? 'Extra opening' : 'No']);
  }
  if (data) rows.push(['Description', <span style="white-space:pre-wrap;overflow-wrap:anywhere">{data.summary}</span>]);
  const paid = w?.bookings.filter((b) => b.paid).length ?? 0;
  const losing = [
    x?.on.length ? `${x.on.length} on the shift will be emailed.` : '',
    w?.bookings.length ? `${w.bookings.length} booked, ${paid} paid.` : '',
    e.closure ? 'The gallery will show as open again.' : '',
    web && web.state !== 'off' ? 'The event comes off the website.' : '',
  ].filter(Boolean).join(' ');
  const image = data?.image ? (data.image.startsWith('/') ? c.get('settings').gallery.website + data.image : data.image) : null;
  return render(c, e.title, (
    <Shell title={e.title} back={[DONE, 'Coming up']}>
      <Flash msg={msg(c)} />
      <div><Pill color={LABEL[e.kind][1]}>{LABEL[e.kind][0]}</Pill></div>
      {web?.state === 'pending' ? <div class="notice notice-warn">Not on the website yet</div> : null}
      {leaving ? <div class="notice notice-warn">Still on the website</div> : null}
      {web?.state === 'off' ? <div class="notice notice-warn">Not on the website</div> : null}
      {image ? <img src={image} alt="" style="max-width:100%;max-height:240px;object-fit:contain;align-self:flex-start;border-radius:12px" /> : null}
      <Facts rows={rows} />
      <div class="stack" style="max-width:420px">
        {(web?.state === 'pending' || leaving) && canPublish(c) ? <form method="post" action={`/committee/entry/event/${e.id}/publish`}><button class="btn btn-primary btn-big btn-block">Try again</button></form> : null}
        {w ? <a class="btn btn-big" href={bookingsPath(w.id)}>Bookings</a> : null}
        {x && canEditCalendar(c) && !leaving ? <a class="btn btn-big" href={`/committee/roster/shift?date=${x.date}&slot=x${x.id}`}>People</a> : null}
        {canChange(c, e) && !leaving ? (
          <>
            <a class="btn btn-big" href={`${path(e.kind, e.id)}/change`}>Change</a>
            <form method="post" action={`${path(e.kind, e.id)}/remove`}><button class="btn btn-big btn-block btn-danger" data-confirm={`Remove ${e.title}?`} data-confirm-text={losing} data-confirm-yes="Yes, remove it">Remove</button></form>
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
  return {
    name: e.title, date: e.date, last: e.last,
    start: d?.startTime ?? w?.start_time ?? '', end: d?.endTime ?? w?.end_time ?? '',
    type: d?.type ?? '', about: d?.summary ?? '', price: price == null ? '' : String(price / 100),
    places: w?.places ? String(w.places) : '', kids: w?.children ? '1' : '',
    from: x?.start ?? '', to: x?.end ?? '', volunteers: x ? String(x.volunteers) : '', max: x?.max ? String(x.max) : '', note: x?.note ?? '',
    public: x?.public ? '1' : '', banner: e.closure?.show_banner ? '1' : '', notify: '1',
  };
}

function changeForm(c: C, e: Entry, v: Values, error: string | null) {
  const ranged = e.kind === 'closure' || e.kind === 'note';
  const now = today(c.get('settings').gallery.timezone);
  const d = e.web && e.web.state !== 'off' ? e.web.data : null;
  const image = d?.image ? (d.image.startsWith('/') ? c.get('settings').gallery.website + d.image : d.image) : null;
  const people = !!(e.shift?.on.length || e.workshop?.bookings.length);
  return render(c, `Change ${e.title}`, (
    <Shell title="Change" back={[path(e.kind, e.id), 'Back']}>
      <form method="post" enctype="multipart/form-data" class="stack" style="max-width:520px">
        <label class="field">Name<input name="name" required maxlength={e.shift ? 60 : 120} value={v.name} autocomplete="off" /></label>
        <label class="field">{ranged ? 'First day' : 'Date'}<input type="date" name="date" required min={e.date < now ? e.date : now} value={v.date} /></label>
        {ranged ? <label class="field">Last day<input type="date" name="last" required min={now} value={v.last} /></label> : null}
        {e.web || e.workshop ? (
          <div class="grid2">
            <label class="field">Start<input type="time" name="start" required={!!e.web} value={v.start} /></label>
            <label class="field">Finish<input type="time" name="end" required={!!e.web} value={v.end} /></label>
          </div>
        ) : null}
        {e.web ? (
          <>
            <label class="field">Kind<select name="type" required>{EVENT_TYPES.map((t) => <option selected={t === v.type}>{t}</option>)}</select></label>
            <label class="field">Description<textarea name="about" rows={5} maxlength={1000} required>{v.about}</textarea></label>
          </>
        ) : null}
        {e.web || e.workshop ? <label class="field">Price in dollars<input name="price" inputmode="decimal" autocomplete="off" value={v.price} /></label> : null}
        {e.workshop ? (
          <>
            <label class="field">Places<input type="number" name="places" min={1} max={500} value={v.places} /></label>
            <label class="check"><input type="checkbox" name="kids" value="1" checked={!!v.kids} />For children</label>
          </>
        ) : null}
        {e.web && d ? (
          <>
            <img id="preview" src={image ?? undefined} hidden={!image} alt="Photo" style="width:100%;max-height:240px;object-fit:contain;border-radius:12px" />
            <input type="file" id="file" name="file" accept="image/*" class="visually-hidden" />
            <label for="file" class="btn">{image ? 'Choose a different photo' : 'Choose a photo'}</label>
            <p class="notice notice-warn" id="photo-error" role="alert" hidden />
            {image ? <label class="check"><input type="checkbox" name="nophoto" value="1" checked={!!v.nophoto} />Take the photo off</label> : null}
          </>
        ) : null}
        {e.shift ? (
          <>
            <div class="grid2">
              <label class="field">Shift from<input type="time" name="from" required value={v.from} /></label>
              <label class="field">Shift to<input type="time" name="to" required value={v.to} /></label>
              <label class="field">Volunteers<input type="number" name="volunteers" min={1} max={6} required value={v.volunteers} /></label>
              <label class="field">Most allowed<input type="number" name="max" min={1} max={6} value={v.max} /></label>
            </div>
            <label class="field">Note for volunteers<textarea name="note" rows={2} maxlength={300}>{v.note}</textarea></label>
          </>
        ) : null}
        {e.kind === 'shift' ? <label class="check"><input type="checkbox" name="public" value="1" checked={!!v.public} />On the website as an extra opening</label> : null}
        {e.closure ? (
          <>
            <label class="check"><input type="checkbox" name="banner" value="1" checked={!!v.banner} />Show a banner on the website</label>
            <label class="check"><input type="checkbox" name="notify" value="1" checked={!!v.notify} />Email rostered volunteers</label>
          </>
        ) : people ? <label class="check"><input type="checkbox" name="notify" value="1" checked={!!v.notify} />Email people affected</label> : null}
        {error ? <div class="notice notice-warn" role="alert">{error}</div> : null}
        <button class="btn btn-primary btn-big" id="next">Save</button>
      </form>
      {e.web && d ? <PhotoShrink /> : null}
    </Shell>
  ), error ? 400 : 200);
}

entries.get('/:kind/:id/change', async (c) => {
  const e = await find(c);
  if (e instanceof Response) return e;
  if (!canChange(c, e) || e.web?.state === 'leaving') return c.redirect(path(e.kind, e.id));
  return changeForm(c, e, current(e), null);
});

entries.post('/:kind/:id/change', async (c) => {
  const e = await find(c);
  if (e instanceof Response) return e;
  if (!canChange(c, e) || e.web?.state === 'leaving') return c.redirect(path(e.kind, e.id));
  const v: Values = await form(c);
  if (v.name) v.name = v.name.trim();
  if (v.about) v.about = v.about.replace(/\r\n/g, '\n').slice(0, 1000);
  if (v.note) v.note = v.note.slice(0, 300);
  const cents = v.price ? priceCents(v.price) : null;
  let error = changeProblem(e, v, cents, today(c.get('settings').gallery.timezone));
  let photoKey: string | null = null;
  const file = (await c.req.parseBody()).file;
  if (!error && e.web && !v.nophoto && file instanceof File && file.size) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length > MAX_PHOTO || !cleanJpeg(bytes)) error = 'That photo didn’t load properly. Please choose it again.';
    else if (!c.env.UPLOADS) error = 'Photos can’t be saved right now.';
    else {
      photoKey = `website/add-${randomToken(12)}.jpg`;
      await c.env.UPLOADS.put(photoKey, bytes, { httpMetadata: { contentType: 'image/jpeg' } });
    }
  }
  if (error) return changeForm(c, e, v, error);
  return c.redirect(withMsg(path(e.kind, e.id), await changeEntry(c, e, v, cents, photoKey)));
});

entries.post('/:kind/:id/remove', async (c) => {
  const e = await find(c);
  if (e instanceof Response) return e;
  if (!canChange(c, e)) return c.redirect(path(e.kind, e.id));
  const { message, bookings } = await removeEntry(c, e);
  // People who booked still need to be rung or refunded: their details are on the bookings page.
  return c.redirect(withMsg(bookings ? bookingsPath(bookings) : DONE, message));
});
