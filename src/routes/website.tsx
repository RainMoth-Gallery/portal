/** @jsxImportSource hono/jsx */
// "Update the website": step-by-step pages that change rainmoth.org. A website editor's changes wait
// for the committee; the committee's (or anyone with website.publish) go straight on.
import { Hono, type Context } from 'hono';
import type { FC } from 'hono/jsx';
import { raw } from 'hono/html';
import type { AppEnv, Person } from '../env';
import { render, form, msg, withMsg } from '../lib/page';
import { PhoneShell, Flash, Steps, Choices, Pill } from '../views/ui';
import { requireSignIn, can, getPerson } from '../lib/auth';
import { audit } from '../lib/audit';
import { sendEmail, recipientsFor } from '../lib/email';
import { randomToken } from '../lib/crypto';
import { today, prettyDate, prettyTime, prettyStamp } from '../lib/time';
import { serveUpload } from '../lib/uploads';
import { listFiles, readFile, saveFiles, websiteConnected, WebsiteError, type FileChange } from '../lib/github';
import { EVENTS_DIR, EVENT_TYPES, EMPTY_EVENT, checkStep, cleanJpeg, getState, readEvent, slug, writeEvent, type EventData, type Step } from '../lib/website';

type C = Context<AppEnv>;
export type Change = {
  id: number; action: 'add' | 'edit' | 'remove'; status: 'draft' | 'waiting' | 'publishing' | 'published' | 'declined' | 'undone';
  title: string; data: string; rev: number; path: string | null; before_text: string | null; after_text: string | null;
  photo_key: string | null; image_path: string | null; note: string | null; created_by: number | null; updated_at: string; decided_at: string | null; author?: string | null;
};

const STEPS: Step[] = ['title', 'type', 'when', 'about', 'cost', 'photo'];
export const MAX_PHOTO = 3 * 1024 * 1024;
const VERB = { add: 'Add', edit: 'Change', remove: 'Remove' } as const;

export const canApprove = (c: C, who?: Person | null) => can(c, 'committee.edit', who) || can(c, 'website.publish', who);
export const canUse = (c: C) => canApprove(c) || can(c, 'website.edit');
const me = (c: C) => c.get('person')!;
const answers = (w: Change): EventData => ({ ...EMPTY_EVENT, ...JSON.parse(w.data) });
const now = (c: C) => today(c.get('settings').gallery.timezone);
const friendly = (e: unknown) => {
  if (e instanceof WebsiteError) return e.message;
  console.error(e);
  return 'Something went wrong and nothing was changed. Please try again.';
};

export const website = new Hono<AppEnv>();
website.use('*', requireSignIn, async (c, next) => {
  if (!canUse(c)) return c.redirect('/');
  await next();
});

/** For the committee To do list: something about the website connection that needs fixing. */
export async function websiteProblem(db: D1Database): Promise<string | null> {
  const err = (await getState(db, 'key_error')) ?? (await getState(db, 'hours_error'));
  return err ? `Website: ${err}` : null;
}

/** A change this person may see: their own, or anyone's if they can approve. */
async function load(c: C): Promise<Change | null> {
  const w = await c.env.DB.prepare('SELECT w.*, p.name AS author FROM website_changes w LEFT JOIN people p ON p.id = w.created_by WHERE w.id = ?').bind(Number(c.req.param('id'))).first<Change>();
  return w && (w.created_by === me(c).id || canApprove(c)) ? w : null;
}
const editable = (w: Change) => w.status === 'draft' || w.status === 'waiting';
const gone = (c: C) => c.redirect(withMsg('/website', 'That is finished or no longer there.'));

// ---------- Start page ----------
website.get('/', async (c) => {
  const db = c.env.DB;
  const boss = canApprove(c);
  const tz = c.get('settings').gallery.timezone;
  const rows = (await db.prepare(`SELECT w.*, p.name AS author FROM website_changes w LEFT JOIN people p ON p.id = w.created_by
    WHERE (w.created_by = ?1 AND (w.status IN ('draft','waiting') OR w.decided_at > datetime('now','-30 days')))
       OR (?2 = 1 AND (w.status = 'waiting' OR (w.status = 'published' AND w.decided_at > datetime('now','-30 days'))))
    ORDER BY w.updated_at DESC LIMIT 30`).bind(me(c).id, boss ? 1 : 0).all<Change>()).results ?? [];
  const waiting = boss ? rows.filter((w) => w.status === 'waiting') : [];
  const drafts = rows.filter((w) => w.status === 'draft' && w.created_by === me(c).id);
  const rest = rows.filter((w) => !drafts.includes(w) && !waiting.includes(w) && w.status !== 'draft');
  const on = websiteConnected(c.env);
  const hoursOn = c.get('settings').website.hours_on;
  return render(c, 'Update the website', (
    <PhoneShell label="Website" back={can(c, 'committee.view') ? '/committee/roster' : '/'}>
      <h1>Update the website</h1>
      <Flash msg={msg(c)} kind="info" />
      {!on ? <div class="notice notice-warn">This isn't switched on yet. The committee needs to connect the website first.</div> : null}
      {waiting.length ? <><h2>Waiting for your OK</h2>{waiting.map((w) => <Row w={w} text={`From ${w.author ?? 'someone'}`} cta="Look at it" />)}</> : null}
      {on ? <>
        <a class="home-btn go" href="/website/add">Add an event</a>
        <a class="home-btn" href="/website/events">Change or remove an event</a>
      </> : null}
      {can(c, 'committee.edit') && hoursOn ? <a class="home-btn" href="/committee/add?kind=closed">Close the gallery for a day</a> : null}
      {can(c, 'settings.edit') && hoursOn ? <a class="home-btn" href="/committee/settings/hours">Change opening hours</a> : null}
      <a class="home-btn quiet" href={`${c.get('settings').gallery.website}/whats-on/events/`} target="_blank" rel="noopener">See the website</a>
      {drafts.length ? <><h2>Not finished</h2>{drafts.map((w) => <Row w={w} text={`${VERB[w.action]} event, not sent yet`} cta="Carry on" />)}</> : null}
      {rest.length ? <><h2>Last 30 days</h2>{rest.map((w) => <Row w={w} text={`${w.status === 'waiting' ? 'Waiting for the committee' : w.status === 'published' ? `${w.action === 'remove' ? 'Removed from' : 'On'} the website` : w.status === 'declined' ? 'Not used' : w.status === 'undone' ? 'Undone' : 'Being saved'}${boss && w.author ? ` · ${w.author}` : ''}${w.decided_at ? ` · ${prettyStamp(w.decided_at, tz)}` : ''}`} cta="Open" />)}</> : null}
    </PhoneShell>
  ));
});

const Row: FC<{ w: Change; text: string; cta: string }> = ({ w, text, cta }) => (
  <a class="shift" href={`/website/change/${w.id}`}><span><b>{w.title}</b><small>{text}</small></span><b style="white-space:nowrap">{cta} ›</b></a>
);

// ---------- Existing events ----------
website.get('/events', async (c) => {
  let list: { file: string; e: EventData }[] = [];
  let error: string | null = null;
  try {
    const s = c.get('settings');
    // File names start with the date, so newest first. 40 is well inside Cloudflare's limit per page.
    const files = (await listFiles(c.env, s, EVENTS_DIR)).filter((f) => /^[\w.-]+\.md$/.test(f) && !f.startsWith('sample-')).sort().reverse().slice(0, 40);
    const read = await Promise.all(files.map(async (file) => ({ file, e: readEvent((await readFile(c.env, s, `${EVENTS_DIR}/${file}`)) ?? '') })));
    list = read.filter((x): x is { file: string; e: EventData & { draft: boolean } } => !!x.e && !x.e.draft && x.e.date >= now(c)).sort((a, b) => a.e.date.localeCompare(b.e.date));
  } catch (e) { error = friendly(e); }
  return render(c, 'Events on the website', (
    <PhoneShell label="Website" back="/website">
      <h1>Which event?</h1>
      <Flash msg={error ?? msg(c)} kind="warn" />
      {!error && !list.length ? <p>There are no events coming up on the website.</p> : null}
      {list.map(({ file, e }) => (
        <div class="card stack">
          <div><b style="font-size:1.1875rem">{e.title}</b><p>{prettyDate(e.date, true)}{e.startTime ? `, ${prettyTime(e.startTime)}` : ''}</p></div>
          <form method="post" action="/website/events" class="grid2"><input type="hidden" name="file" value={file} />
            <button class="btn" name="action" value="edit" aria-label={`Change ${e.title}`}>Change</button><button class="btn btn-danger" name="action" value="remove" aria-label={`Remove ${e.title}`}>Remove</button></form>
        </div>
      ))}
      <a class="btn-link center" href="/website/add">Add a new event</a>
    </PhoneShell>
  ));
});

website.post('/events', async (c) => {
  const f = await form(c);
  if (!/^[\w.-]+\.md$/.test(f.file ?? '') || !['edit', 'remove'].includes(f.action)) return c.redirect('/website/events');
  const path = `${EVENTS_DIR}/${f.file}`;
  try {
    const text = await readFile(c.env, c.get('settings'), path);
    const e = text ? readEvent(text) : null;
    if (!text || !e) return c.redirect(withMsg('/website/events', 'That event couldn’t be opened.'));
    const { draft: _, ...data } = e;
    const r = await c.env.DB.prepare('INSERT INTO website_changes (action, title, data, path, before_text, created_by) VALUES (?, ?, ?, ?, ?, ?)').bind(f.action, e.title, JSON.stringify(data), path, text, me(c).id).run();
    return c.redirect(`/website/change/${r.meta.last_row_id}`);
  } catch (e) { return c.redirect(withMsg('/website/events', friendly(e))); }
});

// ---------- Add an event, one question at a time ----------
const Question: FC<{ step: Step; e: EventData; w?: Change; error?: string | null; fromCheck?: boolean; min?: string; site: string }> = ({ step, e, w, error, fromCheck, min, site }) => {
  const at = STEPS.indexOf(step);
  const back = fromCheck ? `/website/change/${w!.id}` : at === 0 ? '/website' : `/website/change/${w!.id}/${STEPS[at - 1]}`;
  const action = w ? `/website/change/${w.id}/${step}${fromCheck ? '?check=1' : ''}` : '/website/add';
  const photo = w?.photo_key ? `/website/change/${w.id}/photo-file?v=${w.rev}` : e.image ? (e.image.startsWith('/') ? site + e.image : e.image) : null;
  return (
    <PhoneShell label={w?.action === 'edit' ? 'Change an event' : 'Add an event'} back={back}>
      {!fromCheck ? <Steps total={STEPS.length + 1} at={at + 1} /> : null}
      <form method="post" action={action} enctype="multipart/form-data" class="stack-lg" id="q">
        {step === 'title' ? <label class="field"><h1>What is the event called?</h1><input name="title" value={e.title} maxlength={120} required autocomplete="off" /></label> : null}
        {step === 'type' ? <fieldset class="stack" style="border:0;padding:0;margin:0"><legend><h1 style="margin-bottom:14px">What kind of event is it?</h1></legend><Choices name="type" options={EVENT_TYPES} cols={1} selected={e.type} required /></fieldset> : null}
        {step === 'when' ? <>
          <h1>When is it?</h1>
          <label class="field">Date<input type="date" name="date" value={e.date} min={min} required /></label>
          <div class="grid2"><label class="field">Starts<input type="time" name="startTime" value={e.startTime} required /></label><label class="field">Finishes<input type="time" name="endTime" value={e.endTime} /><span class="hint">If you know it</span></label></div>
        </> : null}
        {step === 'about' ? <label class="field"><h1>Tell people about it</h1><span class="hint">One or two sentences. What will happen, and who is it for?</span><textarea name="summary" rows={6} maxlength={1000} required>{e.summary}</textarea></label> : null}
        {step === 'cost' ? <>
          <h1>What does it cost?</h1>
          <label class="field">Price<input name="price" value={e.price} maxlength={80} list="prices" placeholder="Free" autocomplete="off" /><span class="hint">For example: Free, Gold coin donation, $10</span></label>
          <datalist id="prices"><option value="Free" /><option value="Gold coin donation" /></datalist>
          <details open={!!e.bookingLink}><summary>People book on another website</summary><label class="field" style="margin-top:12px">Web address for bookings<input name="bookingLink" value={e.bookingLink} inputmode="url" placeholder="https://" autocomplete="off" /></label></details>
        </> : null}
        {step === 'photo' ? <>
          <h1>Add a photo?</h1>
          <p>You don't have to. Make sure anyone in it is happy to be on the website. For a child, ask their parent first.</p>
          <img id="preview" src={photo ?? undefined} hidden={!photo} alt="The photo that will be used" style="width:100%;max-height:320px;object-fit:contain;border-radius:12px" />
          <input type="file" id="file" name="photo" accept="image/*" class="visually-hidden" />
          <label for="file" class="btn btn-big">{photo ? 'Choose a different photo' : 'Choose a photo'}</label>
          <p class="notice notice-warn" id="photo-error" role="alert" hidden />
          {photo ? <button class="btn btn-danger" name="remove" value="1">Take the photo off</button> : null}
        </> : null}
        {error ? <div class="notice notice-warn" role="alert">{error}</div> : null}
        <button class="btn btn-primary btn-big" id="next">{fromCheck ? 'Save' : step === 'photo' && !photo ? 'Continue without a photo' : 'Continue'}</button>
      </form>
      {step === 'photo' ? <PhotoShrink /> : null}
    </PhoneShell>
  );
};

/** Shrinks the photo on the phone before it is sent. Re-saving it also removes where it was taken. */
export const PhotoShrink: FC = () => raw(`<script>(function(){var i=document.getElementById('file'),p=document.getElementById('preview'),n=document.getElementById('next'),x=document.getElementById('photo-error'),t=n.textContent;
var l=document.querySelector('label[for=file]');i.addEventListener('change',function(){var f=i.files&&i.files[0];if(!f)return;if(l)l.textContent='Choose a different photo';x.hidden=true;n.disabled=true;n.textContent='Getting the photo ready';
var u=URL.createObjectURL(f),m=new Image();
m.onload=function(){var k=Math.min(1,1800/Math.max(m.naturalWidth,m.naturalHeight)),c=document.createElement('canvas');c.width=Math.max(1,Math.round(m.naturalWidth*k));c.height=Math.max(1,Math.round(m.naturalHeight*k));var g=c.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,c.width,c.height);g.drawImage(m,0,0,c.width,c.height);
c.toBlob(function(b){if(!b)return bad();var d=new DataTransfer();d.items.add(new File([b],'photo.jpg',{type:'image/jpeg'}));i.files=d.files;p.src=URL.createObjectURL(b);p.hidden=false;n.disabled=false;n.textContent=t==='Save'?t:'Use this photo'},'image/jpeg',0.85)};
m.onerror=bad;m.src=u;
function bad(){i.value='';n.disabled=false;n.textContent=t;x.textContent='That photo can\\u2019t be used. Please choose another one.';x.hidden=false}})})();</script>`);

website.get('/add', (c) => render(c, 'Add an event', <Question step="title" e={EMPTY_EVENT} site="" />));
website.post('/add', async (c) => {
  const e = { ...EMPTY_EVENT, title: (await form(c)).title ?? '' };
  const error = checkStep('title', e, now(c));
  if (error) return render(c, 'Add an event', <Question step="title" e={e} error={error} site="" />, 400);
  const r = await c.env.DB.prepare(`INSERT INTO website_changes (action, title, data, created_by) VALUES ('add', ?, ?, ?)`).bind(e.title, JSON.stringify(e), me(c).id).run();
  return c.redirect(`/website/change/${r.meta.last_row_id}/type`);
});

website.get('/change/:id/photo-file', async (c) => {
  const w = await load(c);
  const obj = w?.photo_key ? await c.env.UPLOADS?.get(w.photo_key) : null;
  return obj ? serveUpload(obj, 'private, max-age=600') : c.notFound();
});

website.get('/change/:id/:step', async (c) => {
  const w = await load(c);
  const step = c.req.param('step') as Step;
  if (!w || !editable(w) || w.action === 'remove' || !STEPS.includes(step)) return gone(c);
  return render(c, 'Event', <Question step={step} e={answers(w)} w={w} fromCheck={!!c.req.query('check')} min={now(c)} site={c.get('settings').gallery.website} />);
});

website.post('/change/:id/:step{title|type|when|about|cost|photo}', async (c) => {
  const w = await load(c);
  const step = c.req.param('step') as Step;
  if (!w || !editable(w) || w.action === 'remove') return gone(c);
  const check = !!c.req.query('check');
  const f = await form(c);
  const e = answers(w);
  let photoKey = w.photo_key;
  let error: string | null = null;
  if (step === 'title') e.title = f.title ?? '';
  if (step === 'type') e.type = f.type ?? '';
  if (step === 'when') { e.date = f.date ?? ''; e.startTime = f.startTime ?? ''; e.endTime = f.endTime ?? ''; }
  if (step === 'about') e.summary = (f.summary ?? '').replace(/\r\n/g, '\n');
  if (step === 'cost') { e.price = f.price ?? ''; e.bookingLink = f.bookingLink ?? ''; }
  if (step === 'photo') {
    const file = (await c.req.parseBody()).photo;
    if (f.remove) { photoKey = null; e.image = ''; }
    else if (file instanceof File && file.size) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length > MAX_PHOTO || !cleanJpeg(bytes)) error = 'That photo didn’t load properly. Please choose it again.';
      else if (!c.env.UPLOADS) error = 'Photos can’t be saved right now. You can carry on without one.';
      else {
        photoKey = `website/${w.id}-${randomToken(8)}.jpg`;
        await c.env.UPLOADS.put(photoKey, bytes, { httpMetadata: { contentType: 'image/jpeg' } });
      }
    }
  }
  error ??= checkStep(step, e, now(c));
  if (error) return render(c, 'Event', <Question step={step} e={e} w={w} error={error} fromCheck={check} min={now(c)} site={c.get('settings').gallery.website} />, 400);
  // Only while it is still open: someone may have approved it a moment ago.
  const r = await c.env.DB.prepare(`UPDATE website_changes SET title = ?, data = ?, photo_key = ?, rev = rev + 1, updated_at = datetime('now') WHERE id = ? AND rev = ? AND status IN ('draft','waiting')`).bind(e.title, JSON.stringify(e), photoKey, w.id, w.rev).run();
  if (!r.meta.changes) {
    if (photoKey && photoKey !== w.photo_key) await c.env.UPLOADS?.delete(photoKey);
    return c.redirect(withMsg(`/website/change/${w.id}`, 'Someone else changed this at the same time, so your last answer wasn’t saved. Please check it.'));
  }
  if (w.photo_key && w.photo_key !== photoKey) await c.env.UPLOADS?.delete(w.photo_key);
  const next = STEPS[STEPS.indexOf(step) + 1];
  return c.redirect(check || !next ? `/website/change/${w.id}` : `/website/change/${w.id}/${next}`);
});

// ---------- Check it, then send or publish ----------
const Preview: FC<{ e: EventData; photo: string | null }> = ({ e, photo }) => (
  <article class="card stack" aria-label="How it will look">
    {photo ? <img src={photo} alt="" style="width:100%;max-height:320px;object-fit:contain;border-radius:12px" /> : null}
    <div><small class="muted">{e.type}</small><h2 style="font-weight:600;overflow-wrap:anywhere">{e.title}</h2></div>
    <p>{[e.date && prettyDate(e.date, true), e.startTime && `${prettyTime(e.startTime)}${e.endTime ? ` to ${prettyTime(e.endTime)}` : ''}`, e.price].filter(Boolean).join(' · ')}</p>
    <p style="overflow-wrap:anywhere">{e.summary}</p>
    {e.bookingLink ? <p class="small" style="overflow-wrap:anywhere">The Book button goes to {e.bookingLink}</p> : null}
  </article>
);

const LABELS: Record<Step, string> = { title: 'Name', type: 'Kind of event', when: 'Date and time', about: 'Description', cost: 'Price and booking', photo: 'Photo' };

website.get('/change/:id', async (c) => {
  const w = await load(c);
  if (!w) return gone(c);
  const s = c.get('settings');
  const e = answers(w);
  const boss = canApprove(c);
  const open = editable(w);
  const missing = open && w.action !== 'remove' ? STEPS.find((x) => checkStep(x, e, now(c))) : undefined;
  // A half-finished new event picks up where it stopped.
  if (missing && w.action === 'add' && w.status === 'draft') return c.redirect(`/website/change/${w.id}/${missing}`);
  const photo = w.photo_key ? `/website/change/${w.id}/photo-file?v=${w.rev}` : e.image ? (e.image.startsWith('/') ? s.gallery.website + e.image : e.image) : null;
  const before = w.action === 'edit' && w.before_text ? readEvent(w.before_text) : null;
  const changed = before ? STEPS.filter((x) => (x === 'when' ? before.date !== e.date || before.startTime !== e.startTime || before.endTime !== e.endTime : x === 'cost' ? before.price !== e.price || before.bookingLink !== e.bookingLink : x === 'photo' ? before.image !== e.image || !!w.photo_key : x === 'about' ? before.summary !== e.summary : before[x] !== e[x])) : [];
  const mine = w.created_by === me(c).id;
  const removing = w.action === 'remove';
  const title = !open ? w.title : w.status === 'waiting' && !boss ? 'Sent to the committee' : removing ? 'Remove this event?' : w.status === 'waiting' && boss && !mine ? 'Is this OK for the website?' : 'Check it looks right';
  return render(c, 'Website change', (
    <PhoneShell label="Website" back="/website">
      <h1>{title}</h1>
      <Flash msg={msg(c)} kind="info" />
      {w.status === 'waiting' ? (boss && !mine ? <p>{w.author ?? 'Someone'} sent this.</p> : !boss ? <div class="notice notice-info">They will look at it, and you will get an email.</div> : null) : null}
      {w.status === 'published' ? <p><Pill color="olive">{removing ? 'Removed from the website' : 'On the website'}</Pill></p> : null}
      {w.status === 'undone' ? <p><Pill color="grey">Undone</Pill></p> : null}
      {w.status === 'declined' ? <div class="notice notice-info">The committee didn't use this one.{w.note ? ` They said: ${w.note}` : ''}</div> : null}
      {w.status === 'publishing' ? <div class="notice notice-info">This is being saved. Look again in a minute.</div> : null}
      <Preview e={e} photo={photo} />
      {before && open ? <p>{changed.length ? <>Changed: <b>{changed.map((x) => LABELS[x].toLowerCase()).join(', ')}</b></> : 'Nothing is changed yet. Choose what to change below.'}</p> : null}
      {missing ? <div class="notice notice-warn">{checkStep(missing, e, now(c))} <a href={`/website/change/${w.id}/${missing}?check=1`}>{LABELS[missing]}</a></div> : null}
      {open && !missing && (removing || w.action === 'add' || changed.length) ? (
        boss ? (
          <form method="post" action={`/website/change/${w.id}/publish`}><input type="hidden" name="rev" value={w.rev} />
            <button class={`btn btn-big btn-block ${removing ? 'btn-danger-solid' : 'btn-primary'}`} onclick="var b=this;setTimeout(function(){b.disabled=true;b.textContent='Saving'},0)">{removing ? 'Yes, remove it from the website' : 'Put it on the website'}</button></form>
        ) : w.status === 'draft' ? (
          <form method="post" action={`/website/change/${w.id}/send`}><button class="btn btn-big btn-block btn-primary">Send to the committee</button></form>
        ) : null
      ) : null}
      {open && !removing ? <details open={w.action === 'edit' && !changed.length}><summary class="btn btn-block">Change something</summary><div class="stack" style="margin-top:12px">{STEPS.map((x) => <a class="shift" href={`/website/change/${w.id}/${x}?check=1`}><b>{LABELS[x]}</b><span aria-hidden="true">›</span></a>)}</div></details> : null}
      {w.status === 'waiting' && boss && !mine ? (
        <details><summary class="btn btn-block">Don't use it</summary><form method="post" action={`/website/change/${w.id}/decline`} class="stack" style="margin-top:12px">
          <label class="field">What should {w.author?.split(' ')[0] ?? 'they'} know?<textarea name="note" rows={3} maxlength={500} /><span class="hint">Goes in the email to them. You can leave it empty.</span></label><button class="btn btn-danger">Don't use it</button></form></details>
      ) : open && mine ? (
        <form method="post" action={`/website/change/${w.id}/discard`} class="center"><button class="btn-link" data-confirm={removing ? 'Keep the event?' : 'Throw this away?'} data-confirm-text="Nothing on the website changes." data-confirm-yes={removing ? 'Yes, keep it' : 'Yes, throw it away'}>{removing ? 'No, keep the event' : 'Throw this away'}</button></form>
      ) : null}
      {w.status === 'published' && boss ? <form method="post" action={`/website/change/${w.id}/undo`}><button class="btn btn-block" data-confirm="Undo this?" data-confirm-text={w.action === 'add' ? 'The event comes off the website.' : w.action === 'edit' ? 'The event goes back to how it was before.' : 'The event goes back on the website.'} data-confirm-yes="Yes, undo it">Undo this</button></form> : null}
      {!open ? <a class="btn btn-block" href="/website">Done</a> : null}
    </PhoneShell>
  ));
});

website.post('/change/:id/send', async (c) => {
  const w = await load(c);
  if (!w || w.status !== 'draft') return gone(c);
  const e = answers(w);
  if (w.action !== 'remove' && STEPS.some((x) => checkStep(x, e, now(c)))) return c.redirect(`/website/change/${w.id}`);
  const r = await c.env.DB.prepare(`UPDATE website_changes SET status = 'waiting', updated_at = datetime('now') WHERE id = ? AND status = 'draft'`).bind(w.id).run();
  if (r.meta.changes) {
    await audit(c.env.DB, { personId: me(c).id, action: 'website.send', entity: 'website_change', entityId: w.id, after: { action: w.action, title: w.title } });
    const s = c.get('settings');
    await sendEmail(c.env, s, await recipientsFor(c.env.DB, s.alerts.website), `Website: ${VERB[w.action].toLowerCase()} “${w.title}”?`, `${me(c).name} would like to ${VERB[w.action].toLowerCase()} this event on the website: ${w.title}, ${prettyDate(e.date, true)}.\n\nNothing changes until someone on the committee says yes.\n\nLook at it: ${c.env.BASE_URL}/website/change/${w.id}`);
  }
  return c.redirect(`/website/change/${w.id}`);
});

website.post('/change/:id/discard', async (c) => {
  const w = await load(c);
  if (!w || !editable(w) || w.created_by !== me(c).id) return gone(c);
  const r = await c.env.DB.prepare(`DELETE FROM website_changes WHERE id = ? AND status IN ('draft','waiting')`).bind(w.id).run();
  if (r.meta.changes && w.photo_key) await c.env.UPLOADS?.delete(w.photo_key);
  return c.redirect(withMsg('/website', w.action === 'remove' ? 'The event stays on the website.' : 'Thrown away.'));
});

website.post('/change/:id/decline', async (c) => {
  const w = await load(c);
  if (!w || !canApprove(c) || w.status !== 'waiting') return gone(c);
  const note = ((await form(c)).note ?? '').slice(0, 500);
  const r = await c.env.DB.prepare(`UPDATE website_changes SET status = 'declined', note = ?, photo_key = NULL, decided_by = ?, decided_at = datetime('now') WHERE id = ? AND status = 'waiting'`).bind(note || null, me(c).id, w.id).run();
  if (r.meta.changes) {
    if (w.photo_key) await c.env.UPLOADS?.delete(w.photo_key);
    await audit(c.env.DB, { personId: me(c).id, action: 'website.decline', entity: 'website_change', entityId: w.id, after: { title: w.title, note } });
    await tellAuthor(c, w, `About “${w.title}” for the website`, `The committee decided not to use this one: ${w.title}.${note ? `\n\n${note}` : ''}`);
  }
  return c.redirect(withMsg('/website', 'Not used. Nothing changed on the website.'));
});

async function tellAuthor(c: C, w: Change, subject: string, text: string) {
  if (!w.created_by || w.created_by === me(c).id) return;
  const p = await getPerson(c.env.DB, w.created_by);
  if (p?.active && p.email) await sendEmail(c.env, c.get('settings'), p.email, subject, `Hi ${p.name.split(' ')[0]},\n\n${text}`);
}

website.post('/change/:id/publish', async (c) => {
  const w = await load(c);
  if (!w || !canApprove(c) || !(editable(w) || stuck(w))) return gone(c);
  const here = `/website/change/${w.id}`;
  if (Number((await form(c)).rev) !== w.rev) return c.redirect(withMsg(here, 'This was changed after you opened it. Please look again.'));
  if (w.action !== 'remove' && STEPS.some((x) => checkStep(x, answers(w), now(c)))) return c.redirect(here);
  const error = await publishChange(c, w);
  return c.redirect(withMsg(here, error ? `Not saved. ${error}` : 'Saved. The website updates in a few minutes.'));
});

/** "Publishing" for over 2 minutes means the last try was cut off, so it can be tried again. */
const stuck = (w: Change) => w.status === 'publishing' && w.updated_at < new Date(Date.now() - 120000).toISOString().replace('T', ' ').slice(0, 19);

/**
 * Save one change to the website. Returns null when it is there, or what went wrong.
 * Safe to try again after a failure, even one where the save did reach the website: the file's
 * name is fixed before the first try, and a file that is already right is left alone.
 */
export async function publishChange(c: C, w: Change): Promise<string | null> {
  const wasStuck = stuck(w);
  if (!(editable(w) || wasStuck)) return 'That is finished or no longer there.';
  const e = answers(w);
  const wrong = w.action === 'remove' ? undefined : STEPS.map((x) => checkStep(x, e, now(c))).find(Boolean);
  if (wrong) return wrong;
  const db = c.env.DB;
  const s = c.get('settings');
  const path = w.path ?? `${EVENTS_DIR}/${e.date}-${slug(e.title)}-${w.id}.md`;
  const lock = await db.prepare(`UPDATE website_changes SET status = 'publishing', path = ?, updated_at = datetime('now') WHERE id = ? AND rev = ? AND status = ?`).bind(path, w.id, w.rev, w.status).run();
  if (!lock.meta.changes) return 'This is being saved. Look again in a minute.';
  let after: string | null = null;
  let imagePath: string | null = null;
  try {
    const files: FileChange[] = [];
    if (w.action === 'remove') files.push({ path, remove: true });
    else {
      if (w.photo_key) {
        const obj = await c.env.UPLOADS?.get(w.photo_key);
        if (!obj) throw new WebsiteError('The photo couldn’t be found. Please add it again.');
        const name = `/images/uploads/events/${e.date}-${slug(e.title)}-${w.id}-${w.rev}.jpg`;
        imagePath = `public${name}`;
        files.push({ path: imagePath, base64: toBase64(new Uint8Array(await obj.arrayBuffer())) });
        e.image = name;
      }
      after = writeEvent(w.before_text, e);
      files.push({ path, text: after });
    }
    const there = await readFile(c.env, s, path);
    // A new event's file is named after this change, so anything already there is our own cut-off try.
    // The website's history is public, so volunteers' names stay out of it. The portal keeps who did what.
    if (there !== after) await saveFiles(c.env, s, `Portal: ${VERB[w.action].toLowerCase()} event (${w.id})`, files, { path, text: w.action === 'add' ? there : w.before_text });
  } catch (err) {
    await db.prepare(`UPDATE website_changes SET status = ? WHERE id = ? AND status = 'publishing'`).bind(wasStuck ? 'waiting' : w.status, w.id).run();
    return friendly(err);
  }
  await db.prepare(`UPDATE website_changes SET status = 'published', data = ?, path = ?, after_text = ?, image_path = ?, photo_key = NULL, decided_by = ?, decided_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`).bind(JSON.stringify(e), path, after, imagePath, me(c).id, w.id).run();
  if (w.photo_key) await c.env.UPLOADS?.delete(w.photo_key);
  await audit(db, { personId: me(c).id, action: `website.${w.action}`, entity: 'website_change', entityId: w.id, before: w.before_text, after: after ?? 'removed' });
  await tellAuthor(c, w, w.action === 'remove' ? `“${w.title}” is off the website` : `“${w.title}” is on the website`, `The committee said yes. ${w.action === 'remove' ? 'It comes off' : 'It shows on'} the website in a few minutes:\n${s.gallery.website}/whats-on/events/`);
  return null;
}

function toBase64(b: Uint8Array): string {
  let out = '';
  for (let i = 0; i < b.length; i += 0x8000) out += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(out);
}

website.post('/change/:id/undo', async (c) => {
  const w = await load(c);
  if (!w || !canApprove(c) || w.status !== 'published' || !w.path) return gone(c);
  const here = `/website/change/${w.id}`;
  try {
    const files: FileChange[] = [w.before_text === null ? { path: w.path, remove: true } : { path: w.path, text: w.before_text }];
    if (w.image_path) files.push({ path: w.image_path, remove: true });
    await saveFiles(c.env, c.get('settings'), `Portal: undo event change (${w.id})`, files, { path: w.path, text: w.after_text });
  } catch (err) { return c.redirect(withMsg(here, `Not undone. ${friendly(err)}`)); }
  await c.env.DB.prepare(`UPDATE website_changes SET status = 'undone', updated_at = datetime('now') WHERE id = ?`).bind(w.id).run();
  await audit(c.env.DB, { personId: me(c).id, action: 'website.undo', entity: 'website_change', entityId: w.id, after: { title: w.title } });
  return c.redirect(withMsg(here, 'Undone. The website updates in a few minutes.'));
});
