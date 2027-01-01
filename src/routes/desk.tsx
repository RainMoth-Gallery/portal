/** @jsxImportSource hono/jsx */
import { Hono, type Context } from 'hono';
import { raw } from 'hono/html';
import type { AppEnv } from '../env';
import { render, form, msg, withMsg } from '../lib/page';
import { TabletShell, Flash, Steps, PinPad, Choices, MoneyInput, Done, Pill, PhotoInput, PhotoScript } from '../views/ui';
import { requireDevice, getPerson, setPinCookie, clearPinCookie, can } from '../lib/auth';
import { verifyPin, hashPin } from '../lib/crypto';
import { buildRoster, currentSlot, shiftsForDate } from '../lib/roster';
import { today, nowParts, prettyDate, prettyTime, prettyStamp, isoIn, addDays } from '../lib/time';
import { toCents, money } from '../lib/money';
import { tinBalance, addCash, eftposSince, cashSalesSince, recordCount, tinHasHistory } from '../lib/cash';
import { audit } from '../lib/audit';
import { sendTemplate, recipientsFor } from '../lib/email';
import { nextNumber } from '../lib/numbers';
import { commissionFor, reversePayment } from '../lib/membership';
import { teamRoutes, teamLabel, requireShift } from './desk_team';
import { safeUploadType } from '../lib/uploads';

export const desk = new Hono<AppEnv>();
desk.use('*', requireDevice);
desk.use('/visitors', requireShift);
desk.use('/visitors/*', requireShift);
for (const path of ['/collections', '/workshops', '/petty-cash', '/mailing-list']) { desk.use(path, requireShift); desk.use(`${path}/*`, requireShift); }
teamRoutes(desk);
const onShift = teamLabel;

type C = Context<AppEnv>;

// ---------- Visitors ----------
desk.get('/visitors', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const date = today(s.gallery.timezone);
  const t = await db.prepare('SELECT COALESCE(SUM(people_count),0) AS n, COUNT(*) AS g FROM visitor_entries WHERE date = ?').bind(date).first<{ n: number; g: number }>();
  const sizes = s.visitors.group_sizes.map(String);
  const more = (s.visitors.group_sizes.at(-1) ?? 5) + 1;
  // The entry just saved on this tablet, so it can be undone.
  const saved = Number(c.req.query('saved')) || 0;
  const last = saved ? await db.prepare(`SELECT id, people_count, origin, reason FROM visitor_entries WHERE id = ? AND device_id = ? AND at > datetime('now', '-10 minutes')`).bind(saved, c.get('device')!.id).first<{ id: number; people_count: number; origin: string; reason: string }>() : null;
  return render(c, 'Visitors', (
    <TabletShell title="Visitors" right={onShift(c)}>
      <form method="post" class="tablet-body" id="visitor-form">
        <main class="tablet-main">
          <h1>Who just came in?</h1>
          {last ? <div class="notice notice-ok saved-row" role="status"><span><b>Saved.</b> {last.people_count} {last.people_count === 1 ? 'person' : 'people'}, {last.origin}, {last.reason}</span><button class="btn btn-sm" formaction={`/desk/visitors/undo/${last.id}`} formnovalidate>Undo</button></div> : null}
          <section class="stack"><h2>1. How many people?</h2><Choices name="size" options={[...sizes, 'More']} cols={sizes.length + 1} required />
            <label class="field show-if-more" style="max-width:280px">How many people?<input type="number" name="size_more" inputmode="numeric" min={more} max={500} placeholder={`${more} or more`} /></label></section>
          <section class="stack"><h2>2. Where are they from?</h2><Choices name="origin" options={s.visitors.origins} cols={Math.min(5, s.visitors.origins.length)} required /></section>
          <section class="stack"><h2>3. Why did they come in?</h2><Choices name="reason" options={s.visitors.reasons} cols={Math.min(4, s.visitors.reasons.length)} required /></section>
        </main>
        <aside class="tablet-aside">
          <div><span class="muted">Visitors today</span><div style="font-size:72px;font-weight:600;line-height:1">{t?.n ?? 0}</div><span class="muted">in {t?.g ?? 0} groups</span></div>
          <Flash msg={msg(c)} />
          <div class="grow" />
          <span class="muted center" id="visitor-hint">It saves by itself when you have tapped one in each row.</span>
          <button class="btn btn-primary btn-big" id="visitor-save" hidden>Save</button>
          <a class="btn-link center" href="/desk/visitors/paper">Enter a paper tally</a>
        </aside>
      </form>
      {raw(`<script>(function(){var f=document.getElementById('visitor-form'),b=document.getElementById('visitor-save'),m=f.querySelector('input[name=size_more]'),sent=false;
// Saves on the third tap. "More" needs a number typed, so it shows a Save button instead.
function upd(e){if(sent)return;var more=f.querySelector('input[name=size][value=More]:checked');m.required=!!more;b.hidden=!more;if(more){if(document.activeElement!==m&&!m.value)m.focus();b.disabled=!f.checkValidity();return}if(e&&e.type==='change'&&f.checkValidity()){sent=true;f.requestSubmit(b)}}
f.addEventListener('change',upd);f.addEventListener('input',upd);addEventListener('pageshow',function(e){if(e.persisted){sent=false;f.reset()}});upd();})();</script>`)}
      <noscript><style>{'#visitor-save{display:flex !important}'}</style></noscript>
    </TabletShell>
  ));
});

desk.post('/visitors', async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const n = f.size === 'More' ? parseInt(f.size_more, 10) : parseInt(f.size, 10);
  if (!n || n < 1 || n > 500 || !s.visitors.origins.includes(f.origin) || !s.visitors.reasons.includes(f.reason)) return c.redirect(withMsg('/desk/visitors', 'Tap one button in each row.'));
  const r = await c.env.DB.prepare('INSERT INTO visitor_entries (date, people_count, origin, reason, device_id, person_id) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(today(s.gallery.timezone), n, f.origin, f.reason, c.get('device')!.id, c.get('deskPerson')?.id ?? null).run();
  return c.redirect(`/desk/visitors?saved=${r.meta.last_row_id}`);
});

// Undo the entry just made: only from the same tablet, within 10 minutes.
desk.post('/visitors/undo/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const row = await c.env.DB.prepare(`SELECT * FROM visitor_entries WHERE id = ? AND device_id = ? AND at > datetime('now', '-10 minutes')`).bind(id, c.get('device')!.id).first();
  if (!row) return c.redirect(withMsg('/desk/visitors', 'That entry can no longer be undone here.'));
  await c.env.DB.prepare('DELETE FROM visitor_entries WHERE id = ?').bind(id).run();
  await audit(c.env.DB, { personId: c.get('deskPerson')?.id, deviceId: c.get('device')!.id, action: 'visitors.undo', entity: 'visitor_entry', entityId: id, before: row });
  return c.redirect(withMsg('/desk/visitors', 'Removed. Nothing was saved for that group.'));
});

desk.get('/visitors/paper', (c) => {
  const s = c.get('settings');
  return render(c, 'Paper tally', (
    <TabletShell title="Enter a paper tally" right={onShift(c)}>
      <div class="tablet-center"><div>
        <h1>Enter groups from the paper sheet</h1>
        <form method="post" class="stack">
          <label class="field">Date<input type="date" name="date" value={today(s.gallery.timezone)} required /></label>
          <label class="field">How many people<input type="number" name="size" min={1} required /></label>
          <Choices name="origin" options={s.visitors.origins} cols={3} required />
          <Choices name="reason" options={s.visitors.reasons} cols={2} required />
          <button class="btn btn-primary btn-big">Add this group</button>
        </form>
      </div></div>
    </TabletShell>
  ));
});

desk.post('/visitors/paper', async (c) => {
  const f = await form(c);
  await c.env.DB.prepare(`INSERT INTO visitor_entries (date, people_count, origin, reason, device_id, person_id, source) VALUES (?, ?, ?, ?, ?, ?, 'paper')`)
    .bind(f.date, Number(f.size) || 1, f.origin, f.reason, c.get('device')!.id, c.get('deskPerson')?.id ?? null).run();
  return c.redirect(withMsg('/desk/visitors/paper', 'Added. Enter the next group.'));
});


// ---------- Collections (red dots + artist returns) ----------
desk.get('/collections', async (c) => {
  const db = c.env.DB;
  const tab = c.req.query('tab') === 'artists' ? 'artists' : 'buyers';
  const buyers = (await db.prepare(`SELECT l.id, l.description, l.buyer_name, l.buyer_contact, l.collect_after, s.method FROM sale_lines l JOIN sales s ON s.id = l.sale_id
     WHERE l.red_dot = 1 AND l.collected_at IS NULL AND s.status = 'ok' ORDER BY l.collect_after`).all<any>()).results ?? [];
  const returns = (await db.prepare(`SELECT r.id, r.item_ids, r.reason, p.name FROM artist_returns r JOIN people p ON p.id = r.artist_id WHERE r.returned_at IS NULL ORDER BY r.created_at`).all<any>()).results ?? [];
  const sel = Number(c.req.query('id') ?? 0);
  const list = tab === 'buyers' ? buyers : returns;
  const cur = list.find((x: any) => x.id === sel) ?? list[0];
  return render(c, 'Collections', (
    <TabletShell title="Collections" right={onShift(c)}>
      <div class="tablet-body">
        <main class="tablet-main">
          <div class="grid2"><a class={`btn btn-sm ${tab === 'buyers' ? 'btn-dark' : ''}`} href="/desk/collections?tab=buyers">Buyers collecting (red dots)</a><a class={`btn btn-sm ${tab === 'artists' ? 'btn-dark' : ''}`} href="/desk/collections?tab=artists">Artists collecting unsold work</a></div>
          <Flash msg={msg(c)} />
          {list.length === 0 ? <p class="muted">Nothing waiting to be collected.</p> : null}
          {list.map((x: any) => (
            <a class="shift" href={`/desk/collections?tab=${tab}&id=${x.id}`} style={cur?.id === x.id ? 'border-color:var(--ink);background:var(--cream)' : ''}>
              <span><b>{tab === 'buyers' ? `● ${x.description}` : `${x.name}: ${JSON.parse(x.item_ids).length} piece(s)`}</b><small>{tab === 'buyers' ? `Buyer: ${x.buyer_name ?? 'not given'}` : x.reason ?? ''}</small></span>
              <small>{tab === 'buyers' ? (x.collect_after ? `Collect after ${prettyDate(x.collect_after)}` : '') : 'Ready to collect'}</small>
            </a>
          ))}
        </main>
        <aside class="tablet-aside">
          {cur ? (
            <form method="post" action={`/desk/collections/${tab}/${cur.id}`} class="stack" style="flex:1">
              <h2 style="font-weight:600">{tab === 'buyers' ? 'Hand over to buyer' : 'Return to artist'}</h2>
              <div class="cart-line"><b>{tab === 'buyers' ? cur.description : cur.name}</b></div>
              <label class="check"><input type="checkbox" required />{tab === 'buyers' ? 'Checked their name and that it is fully paid' : 'Checked every piece against the list and its condition'}</label>
              <label class="field">Collected by (name)<input name="by" required /></label>
              <div class="grow" />
              <button class="btn btn-primary btn-big">{tab === 'buyers' ? 'Handed over: sign off' : 'Returned: sign off'}</button>
            </form>
          ) : <p class="muted">Choose a collection.</p>}
        </aside>
      </div>
    </TabletShell>
  ));
});

desk.post('/collections/:tab/:id', async (c) => {
  const f = await form(c);
  const db = c.env.DB;
  const id = Number(c.req.param('id'));
  if (c.req.param('tab') === 'buyers') {
    await db.prepare(`UPDATE sale_lines SET collected_at = datetime('now'), collected_by_name = ? WHERE id = ?`).bind(f.by, id).run();
    const line = await db.prepare('SELECT item_id FROM sale_lines WHERE id = ?').bind(id).first<{ item_id: number | null }>();
    if (line?.item_id) await db.prepare(`UPDATE items SET status = 'sold' WHERE id = ?`).bind(line.item_id).run();
  } else {
    const r = await db.prepare('SELECT item_ids FROM artist_returns WHERE id = ?').bind(id).first<{ item_ids: string }>();
    await db.prepare(`UPDATE artist_returns SET returned_at = datetime('now'), collected_by_name = ? WHERE id = ?`).bind(f.by, id).run();
    for (const itemId of JSON.parse(r?.item_ids ?? '[]')) await db.prepare(`UPDATE items SET status = 'returned' WHERE id = ?`).bind(itemId).run();
  }
  await audit(db, { personId: c.get('deskPerson')?.id, deviceId: c.get('device')!.id, action: `collection.${c.req.param('tab')}`, entityId: id, after: f });
  return c.redirect(withMsg(`/desk/collections?tab=${c.req.param('tab')}`, 'Signed off.'));
});

// ---------- Report a problem ----------
desk.get('/report', (c) => render(c, 'Report a problem', (
  <TabletShell title="Report a problem" right={onShift(c)}>
    <form method="post" class="tablet-body">
      <main class="tablet-main">
        <h1>What kind of problem?</h1>
        <div class="choices" style="grid-template-columns:repeat(3,minmax(0,1fr))">
          <label class="choice"><input type="radio" name="kind" value="repair" checked /><span>Something needs fixing</span></label>
          <label class="choice"><input type="radio" name="kind" value="hazard" /><span>Hazard (could hurt someone)</span></label>
          <label class="choice"><input type="radio" name="kind" value="incident" /><span>Incident or injury</span></label>
        </div>
        <div class="notice notice-warn">Someone badly hurt? Call 000 first. Fill this in afterwards.</div>
        <label class="field">What happened or what is wrong?<textarea name="description" required placeholder="Plain words are fine" /></label>
        <div class="grid2"><label class="field">Where?<input name="location" placeholder="e.g. kitchen, front step" /></label><label class="field">Who was involved? (incidents)<input name="involved" placeholder="Name or ‘visitor’" /></label></div>
        <div class="grid2"><label class="field">When? (incidents)<input name="happened_at" placeholder="e.g. 2:10pm today" /></label><label class="check" style="align-self:end"><input type="checkbox" name="first_aid" value="1" />First aid was given</label></div>
      </main>
      <aside class="tablet-aside">
        <h2 style="font-weight:600">Who gets told</h2>
        <p>Repairs go on the maintenance list. Hazards are emailed to the committee straight away. Incidents go to the president and secretary and are kept as a formal record.</p>
        <div class="grow" />
        <button class="btn btn-primary btn-big">Send report</button>
      </aside>
    </form>
  </TabletShell>
)));

desk.post('/report', async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const kind = ['repair', 'hazard', 'incident'].includes(f.kind) ? f.kind : 'repair';
  const r = await c.env.DB.prepare('INSERT INTO reports (kind, description, location, involved, happened_at, first_aid, reported_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(kind, f.description, f.location || null, f.involved || null, f.happened_at || null, f.first_aid ? 1 : 0, c.get('deskPerson')?.id ?? null).run();
  const to = await recipientsFor(c.env.DB, kind === 'incident' ? s.alerts.incidents : s.alerts.maintenance);
  if (kind !== 'repair') {
    const { sendEmail } = await import('../lib/email');
    await sendEmail(c.env, s, to, `${kind === 'incident' ? 'Incident' : 'Hazard'} reported at the gallery`, `${f.description}\n\nWhere: ${f.location || 'not given'}\nWho: ${f.involved || 'not given'}\nWhen: ${f.happened_at || 'not given'}\nFirst aid: ${f.first_aid ? 'yes' : 'no'}\nReported by: ${c.get('deskPerson')?.name ?? 'tablet'}`);
  }
  await audit(c.env.DB, { personId: c.get('deskPerson')?.id, action: 'report.create', entity: 'report', entityId: r.meta.last_row_id });
  return render(c, 'Report sent', <TabletShell title="Report a problem" right={onShift(c)}><Done title="Report sent" text={kind === 'incident' ? 'The committee has been emailed. Someone will follow up with you.' : 'It is on the maintenance list.'}><a class="btn btn-primary btn-big" href="/desk">Back to desk home</a></Done></TabletShell>);
});

// ---------- Petty cash ----------
type PettyTyped = { what?: string; amount?: string; shop?: string; receiptKey?: string | null };

/** The petty cash form. After a mistake it comes back with everything still filled in, photo included. */
async function pettyPage(c: C, typed: PettyTyped, error: string | null) {
  const s = c.get('settings');
  const balance = await tinBalance(c.env.DB);
  return render(c, 'Petty cash', (
    <TabletShell title="Petty cash" right={onShift(c)}>
      <form method="post" enctype="multipart/form-data" class="tablet-body">
        <main class="tablet-main">
          <h1>Taking cash out of the tin to buy something</h1>
          <Choices name="what" options={['Milk, tea, coffee', 'Cleaning', 'Stationery', 'Other']} cols={4} selected={typed.what} required />
          <div class="grid2"><MoneyInput name="amount" label="How much did you take?" value={typed.amount} required /><label class="field">Where from?<input name="shop" value={typed.shop ?? ''} placeholder="e.g. Foodland" /></label></div>
          {typed.receiptKey ? <input type="hidden" name="receipt_key" value={typed.receiptKey} /> : null}
          <PhotoInput name="receipt" label="Photo of the receipt" required kept={!!typed.receiptKey} />
          <PhotoScript />
          <p class="muted">Put the paper receipt and any change in the tin too.</p>
        </main>
        <aside class="tablet-aside">
          <div><span class="muted">Cash in tin now</span><div class="big-number">{money(balance)}</div></div>
          <p class="small">Over {money(s.money.petty_cash_limit_cents)}? Ask the treasurer first.</p>
          <Flash msg={error} kind="warn" />
          <div class="grow" />
          <button class="btn btn-primary btn-big">Record it</button>
        </aside>
      </form>
    </TabletShell>
  ), error ? 400 : 200);
}

desk.get('/petty-cash', (c) => pettyPage(c, {}, msg(c)));

desk.post('/petty-cash', async (c) => {
  const s = c.get('settings');
  const body = await c.req.parseBody();
  const text = (k: string) => (typeof body[k] === 'string' ? (body[k] as string).trim() : '');
  // A photo kept from an earlier try, when something else needed fixing.
  const kept = text('receipt_key');
  let receiptKey: string | null = /^receipts\/[\w-]+$/.test(kept) && (await c.env.UPLOADS?.head(kept)) ? kept : null;
  let hasPhoto = !!receiptKey;
  let photoError: string | null = null;
  // The photo is saved first, so a mistake elsewhere doesn't lose it.
  const file = body.receipt;
  if (file instanceof File && file.size) {
    const type = safeUploadType(file.type, 'image_or_pdf');
    if (!type || file.size > 8 * 1024 * 1024) photoError = 'The receipt must be a photo (or PDF) under 8 MB.';
    else {
      hasPhoto = true;
      if (c.env.UPLOADS) {
        receiptKey = `receipts/${today(s.gallery.timezone)}-${crypto.randomUUID()}`;
        await c.env.UPLOADS.put(receiptKey, file.stream(), { httpMetadata: { contentType: type } });
      }
    }
  }
  const amount = toCents(body.amount);
  const error = !amount || amount <= 0 ? 'Please enter the amount.'
    : amount > s.money.petty_cash_limit_cents ? `That is over the ${money(s.money.petty_cash_limit_cents)} limit. Please ask the treasurer first.`
    : photoError ?? (hasPhoto ? null : 'Please add a photo of the receipt.');
  if (error || !amount) return pettyPage(c, { what: text('what'), amount: text('amount'), shop: text('shop'), receiptKey }, error);
  await addCash(c.env.DB, { kind: 'petty', amount: -amount, note: `${body.what ?? ''} ${body.shop ? 'from ' + body.shop : ''}`.trim(), receiptKey, personId: c.get('deskPerson')?.id, deviceId: c.get('device')!.id });
  return render(c, 'Recorded', <TabletShell title="Petty cash" right={onShift(c)}><Done title="Recorded" text="The cash tin total has gone down, so your end-of-shift count will still match."><a class="btn btn-primary btn-big" href="/desk">Back to desk home</a></Done></TabletShell>);
});

// ---------- Workshops ----------
desk.get('/workshops', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const date = today(s.gallery.timezone);
  const ws = (await db.prepare('SELECT * FROM workshops WHERE cancelled_at IS NULL AND date >= ? ORDER BY date, start_time LIMIT 5').bind(date).all<any>()).results ?? [];
  const w = ws.find((x: any) => String(x.id) === c.req.query('id')) ?? ws[0];
  const people = w ? (await db.prepare('SELECT * FROM workshop_bookings WHERE workshop_id = ? ORDER BY name').bind(w.id).all<any>()).results ?? [] : [];
  const here = people.filter((p: any) => p.attended).length;
  return render(c, 'Workshops', (
    <TabletShell title="Workshops" right={onShift(c)}>
      <div class="tablet-body">
        <main class="tablet-main">
          {!w ? <p class="muted">No workshops coming up.</p> : <>
            <div><span class="eyebrow" style="color:var(--olive)">{prettyDate(w.date, true)} {w.start_time ? `· ${prettyTime(w.start_time)}–${prettyTime(w.end_time ?? w.start_time)}` : ''}</span><h1>{w.title}</h1></div>
            {w.children ? <div class="row"><Pill color="mustard">Children attending: parent or guardian stays</Pill></div> : null}
            {people.map((p: any) => (
              <form method="post" action={`/desk/workshops/${p.id}/toggle`} class="card row">
                <span class="grow"><b>{p.name}</b>{p.guardian ? <> with {p.guardian}</> : null}<br /><small style={p.paid ? '' : 'color:var(--red)'}>{p.paid ? 'Paid' : 'Pay on the day'}</small></span>
                <button class={`btn btn-sm ${p.attended ? 'btn-olive' : ''}`} aria-pressed={p.attended ? 'true' : 'false'}>{p.attended ? 'Here ✓' : 'Mark here'}</button>
              </form>
            ))}
          </>}
        </main>
        <aside class="tablet-aside">
          {w ? <><div><span class="muted">Here</span><div style="font-size:52px;font-weight:600;line-height:1">{here} <span style="font-size:22px;font-weight:400">of {people.length}</span></div></div>
            {w.places ? <p>Places left: <b>{Math.max(0, w.places - people.length)}</b></p> : null}
            <form method="post" action={`/desk/workshops/${w.id}/walkin`} class="stack"><label class="field">Walk-in name<input name="name" required /></label><button class="btn">Add a walk-in</button></form></> : null}
          <div class="grow" />
          <a class="btn btn-primary btn-big" href="/desk/sales">Take payment</a>
        </aside>
      </div>
    </TabletShell>
  ));
});
desk.post('/workshops/:id/toggle', async (c) => {
  const b = await c.env.DB.prepare('SELECT workshop_id FROM workshop_bookings WHERE id = ?').bind(Number(c.req.param('id'))).first<{ workshop_id: number }>();
  await c.env.DB.prepare('UPDATE workshop_bookings SET attended = 1 - attended WHERE id = ?').bind(Number(c.req.param('id'))).run();
  return c.redirect(`/desk/workshops?id=${b?.workshop_id ?? ''}`);
});
desk.post('/workshops/:id/walkin', async (c) => {
  const f = await form(c);
  await c.env.DB.prepare('INSERT INTO workshop_bookings (workshop_id, name, attended) VALUES (?, ?, 1)').bind(Number(c.req.param('id')), f.name).run();
  return c.redirect(`/desk/workshops?id=${c.req.param('id')}`);
});

// ---------- Mailing list (visitor-facing) ----------
desk.get('/mailing-list', (c) => {
  const s = c.get('settings');
  return render(c, 'Friends of the Rain Moth', (
    <TabletShell title="Friends of the Rain Moth" right="Hand the tablet to the visitor" help={false}>
      <div class="tablet-center"><div>
        <img src="/logo.jpg" alt="Rain Moth Gallery" style="width:72px;height:72px;object-fit:contain;margin:0 auto" />
        <h1 class="center" style="font-size:30px">Hear about new exhibitions</h1>
        <p class="center muted">About one email a month. Unsubscribe any time.</p>
        <Flash msg={msg(c)} />
        <form method="post" class="stack">
          <div class="grid2"><label class="field">First name<input name="first_name" /></label><label class="field">Postcode (optional)<input name="postcode" inputmode="numeric" /></label></div>
          <label class="field">Email address<input type="email" name="email" required autocomplete="off" /></label>
          <label class="check"><input type="checkbox" name="consent" value="1" required />{s.privacy.mailing_list_note}</label>
          <button class="btn btn-primary btn-big">Sign me up</button>
        </form>
      </div></div>
    </TabletShell>
  ));
});
desk.post('/mailing-list', async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  if (!f.consent) return c.redirect('/desk/mailing-list');
  await c.env.DB.prepare(`INSERT INTO mailing_list (first_name, email, postcode, consent_text, source) VALUES (?, ?, ?, ?, 'tablet') ON CONFLICT(email) DO UPDATE SET unsubscribed_at = NULL, consent_text = excluded.consent_text`)
    .bind(f.first_name || null, f.email.toLowerCase(), f.postcode || null, s.privacy.mailing_list_note).run();
  return render(c, 'Thank you', <TabletShell title="Friends of the Rain Moth" help={false}><Done title="Thank you!" text="Please hand the tablet back to the volunteer."><a class="btn btn-big" href="/desk">Volunteer: back to desk home</a></Done></TabletShell>);
});

// ---------- PIN-protected committee / treasurer areas ----------
async function pinGate(c: C, perm: string, title: string, sub: string, action: string) {
  const pp = c.get('pinPerson');
  if (pp && can(c, perm, pp)) return null;
  return render(c, title, <TabletShell title={title} right={<>🔒︎ {perm === 'banking' ? 'Treasurer only' : 'Committee only'}</>}><PinPad action={action} title={perm === 'banking' ? 'Treasurer PIN' : 'Committee PIN'} sub={sub} error={msg(c)} demo={c.get('demo')} /></TabletShell>);
}

/**
 * Check a PIN against everyone who has the permission. In demo mode any 4 digits sign in as the
 * first person with that permission (or a demo committee member).
 */
async function checkPin(c: C, perm: string, pin: string): Promise<number | 'locked' | null> {
  const db = c.env.DB;
  const s = c.get('settings');
  const device = c.get('device')!;
  const rolesWith = Object.entries(s.roles).filter(([, perms]) => perms.includes(perm)).map(([r]) => r);
  const rows = (await db.prepare(`SELECT id, roles, pin_hash FROM people WHERE active = 1 AND pin_hash IS NOT NULL`).all<any>()).results ?? [];
  const eligible = rows.filter((r: any) => (JSON.parse(r.roles) as string[]).some((x) => rolesWith.includes(x)));
  if (c.get('demo') && /^\d{4}$/.test(pin)) {
    const any = (await db.prepare(`SELECT id, roles FROM people WHERE active = 1`).all<any>()).results ?? [];
    return any.find((r: any) => (JSON.parse(r.roles) as string[]).some((x) => rolesWith.includes(x)))?.id ?? null;
  }
  // Wrong tries are counted per tablet: 5 in a row locks the PIN pad on this tablet for 15 minutes.
  const d = await db.prepare('SELECT pin_fails, pin_locked_until FROM devices WHERE id = ?').bind(device.id).first<{ pin_fails: number; pin_locked_until: string | null }>();
  const nowIso = new Date().toISOString().replace('T', ' ').slice(0, 19);
  if (d?.pin_locked_until && d.pin_locked_until > nowIso) return 'locked';
  for (const r of eligible) {
    if (await verifyPin(pin, r.pin_hash)) {
      await db.prepare('UPDATE devices SET pin_fails = 0, pin_locked_until = NULL WHERE id = ?').bind(device.id).run();
      return r.id;
    }
  }
  const fails = (d?.pin_fails ?? 0) + 1;
  await db.prepare('UPDATE devices SET pin_fails = ?, pin_locked_until = ? WHERE id = ?').bind(fails >= 5 ? 0 : fails, fails >= 5 ? isoIn(15) : null, device.id).run();
  await audit(db, { deviceId: device.id, action: 'pin.fail', entity: perm });
  return fails >= 5 ? 'locked' : null;
}

for (const [path, perm, sub] of [
  ['/dropoff', 'stock.manage', 'Enter your committee PIN to add artworks.'],
  ['/fix-sale', 'sales.fix', 'Sales can only be changed by a committee member.'],
  ['/banking', 'banking', 'Only the treasurer (or a nominated banker) can take cash out of the tin.'],
] as const) {
  desk.post(`${path}/pin`, async (c) => {
    const f = await form(c);
    const pid = await checkPin(c, perm, f.pin ?? '');
    if (pid === 'locked') return c.redirect(withMsg(`/desk${path}`, 'Too many wrong tries. The PIN pad is locked for 15 minutes.'));
    if (!pid) return c.redirect(withMsg(`/desk${path}`, 'That PIN didn’t work. Try again.'));
    await setPinCookie(c, pid);
    await audit(c.env.DB, { personId: pid, deviceId: c.get('device')!.id, action: 'pin.ok', entity: path });
    return c.redirect(`/desk${path}`);
  });
  const gateMw = async (c: C, next: () => Promise<void>) => {
    if (c.req.method !== 'GET') return next();
    const gate = await pinGate(c, perm, path === '/banking' ? 'Cash for banking' : path === '/dropoff' ? 'Artist drop-off' : 'Fix a sale', sub, `/desk${path}/pin`);
    if (gate) return gate;
    // The page closes itself when the PIN runs out, and Back must ask the server again.
    c.set('pinPageMs', c.get('pinExpires') - Date.now());
    c.header('Cache-Control', 'no-store');
    return next();
  };
  desk.use(path, gateMw);
  desk.use(`${path}/*`, gateMw);
}

desk.post('/lock', (c) => {
  clearPinCookie(c);
  return c.redirect('/desk');
});

// Artist drop-off
desk.get('/dropoff', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const artists = (await db.prepare(`SELECT id, name FROM people WHERE roles LIKE '%artist%' AND active = 1 ORDER BY name`).all<{ id: number; name: string }>()).results ?? [];
  const dropId = Number(c.req.query('drop') ?? 0);
  const added = dropId ? (await db.prepare('SELECT code, title, price_cents FROM items WHERE dropoff_id = ? ORDER BY id').bind(dropId).all<any>()).results ?? [] : [];
  const last = c.req.query('code');
  const artistSel = Number(c.req.query('artist') ?? 0);
  const rate = await commissionFor(db, s, artistSel || artists[0]?.id || null);
  const expected = artistSel ? (await db.prepare(`SELECT id, title, price_cents FROM items WHERE artist_id = ? AND status = 'expected' ORDER BY id`).bind(artistSel).all<any>()).results ?? [] : [];
  return render(c, 'Artist drop-off', (
    <TabletShell title="Artist drop-off" right={<>🔒︎ {c.get('pinPerson')?.name}</>}>
      <form method="post" class="tablet-body">
        <input type="hidden" name="drop" value={dropId || ''} />
        <main class="tablet-main">
          <div class="grid2">
            <label class="field">Artist<select name="artist" required onchange="if(this.value!=='new'){location.href='/desk/dropoff?artist='+this.value+'&drop='+(this.form.drop.value||'')}">{artists.map((a) => <option value={a.id} selected={String(a.id) === c.req.query('artist')}>{a.name}</option>)}<option value="new">+ New artist…</option></select></label>
            <label class="field">Type<select name="kind"><option value="artwork">Artwork (one-off)</option><option value="shop">Shop stock (quantity)</option></select></label>
          </div>
          <label class="field">New artist name (only if new)<input name="new_artist" /></label>
          <label class="field">Title of the piece<input name="title" required placeholder="e.g. River Gums at Dusk" /></label>
          <div class="grid3">
            <label class="field">Medium<input name="medium" /></label>
            <MoneyInput name="price" label="Sale price" required />
            <label class="field">Gallery commission %<input name="commission" inputmode="decimal" value={String(rate.pct)} /><span class="hint">{rate.member ? 'Member rate' : `Non-member rate (members pay ${s.money.default_commission_pct}%)`}</span></label>
          </div>
          <div class="grid2"><label class="field">Quantity (shop stock)<input name="qty" inputmode="numeric" /></label><label class="field">Notes<input name="notes" placeholder="Size, framing, condition…" /></label></div>
        </main>
        <aside class="tablet-aside">
          {expected.length ? <div class="stack"><b>Listed by the artist</b>{expected.map((x: any) => (
            <div class="cart-line" style="justify-content:space-between"><span>{x.title}<br /><small>{money(x.price_cents)}</small></span>
              <button class="btn btn-sm btn-olive" formaction={`/desk/dropoff/receive/${x.id}`} formnovalidate>Received</button></div>
          ))}</div> : null}
          <h2 style="font-weight:600">This drop-off</h2>
          {added.length === 0 ? <p class="muted">No pieces added yet.</p> : added.map((a: any) => <div class="cart-line" style="justify-content:space-between"><span><b>{a.code}</b><br /><small>{a.title}</small></span><span>{money(a.price_cents)}</span></div>)}
          {last ? <div class="notice notice-ok"><small>Saved. Item number</small><div style="font-size:30px;font-weight:600">{last}</div><small>Write this on the back</small></div> : null}
          <div class="grow" />
          <button class="btn btn-primary btn-big">Save this piece</button>
          {dropId ? <a class="btn btn-big" href={`/desk/dropoff/${dropId}/finish`}>Finish drop-off</a> : null}
        </aside>
      </form>
    </TabletShell>
  ));
});

desk.post('/dropoff', async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const db = c.env.DB;
  const pp = c.get('pinPerson');
  if (!pp || !can(c, 'stock.manage', pp)) return c.redirect('/desk/dropoff');
  let artistId = Number(f.artist);
  if (f.artist === 'new') {
    if (!f.new_artist) return c.redirect('/desk/dropoff');
    const r = await db.prepare(`INSERT INTO people (name, roles) VALUES (?, '["artist"]')`).bind(f.new_artist).run();
    artistId = Number(r.meta.last_row_id);
  }
  let dropId = Number(f.drop) || 0;
  if (!dropId) dropId = Number((await db.prepare('INSERT INTO dropoffs (artist_id, created_by) VALUES (?, ?)').bind(artistId, pp.id).run()).meta.last_row_id);
  const code = await nextNumber(db, s, 'item');
  await db.prepare('INSERT INTO items (code, kind, title, artist_id, medium, price_cents, commission_pct, qty, notes, dropoff_id, created_by, quick_tile) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)')
    .bind(code, f.kind === 'shop' ? 'shop' : 'artwork', f.title, artistId, f.medium || null, toCents(f.price), (f.commission !== '' && Number.isFinite(Number(f.commission)) ? Number(f.commission) : (await commissionFor(db, s, artistId)).pct), f.qty ? Number(f.qty) : null, f.notes || null, dropId, pp.id).run();
  await audit(db, { personId: pp.id, action: 'item.create', entity: 'item', entityId: code });
  return c.redirect(`/desk/dropoff?drop=${dropId}&artist=${artistId}&code=${encodeURIComponent(code)}`);
});

desk.post('/dropoff/receive/:id', async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const db = c.env.DB;
  const pp = c.get('pinPerson');
  if (!pp || !can(c, 'stock.manage', pp)) return c.redirect('/desk/dropoff');
  const item = await db.prepare(`SELECT * FROM items WHERE id = ? AND status = 'expected'`).bind(Number(c.req.param('id'))).first<any>();
  if (!item) return c.redirect('/desk/dropoff');
  let dropId = Number(f.drop) || 0;
  if (!dropId) dropId = Number((await db.prepare('INSERT INTO dropoffs (artist_id, created_by) VALUES (?, ?)').bind(item.artist_id, pp.id).run()).meta.last_row_id);
  const code = await nextNumber(db, s, 'item');
  // The rate is set at drop-off, from the artist's membership on that day.
  const rate = await commissionFor(db, s, item.artist_id);
  await db.prepare(`UPDATE items SET code = ?, status = 'in_gallery', dropoff_id = ?, created_by = ?, commission_pct = ? WHERE id = ?`).bind(code, dropId, pp.id, rate.pct, item.id).run();
  await audit(db, { personId: pp.id, action: 'item.receive', entity: 'item', entityId: code });
  return c.redirect(`/desk/dropoff?drop=${dropId}&artist=${item.artist_id}&code=${encodeURIComponent(code)}`);
});

desk.get('/dropoff/:id/finish', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const id = Number(c.req.param('id'));
  const d = await db.prepare('SELECT d.id, p.name, p.email FROM dropoffs d JOIN people p ON p.id = d.artist_id WHERE d.id = ?').bind(id).first<any>();
  const items = (await db.prepare('SELECT code, title, price_cents, commission_pct FROM items WHERE dropoff_id = ?').bind(id).all<any>()).results ?? [];
  const list = items.map((i: any) => `${i.code}  ${i.title}  ${money(i.price_cents)}  (commission ${i.commission_pct}%)`).join('\n');
  if (d?.email && c.req.query('email') === '1') {
    await sendTemplate(c.env, s, d.email, 'consignment_receipt', { name: d.name, list });
    await db.prepare(`UPDATE dropoffs SET receipt_sent_at = datetime('now') WHERE id = ?`).bind(id).run();
  }
  return render(c, 'Drop-off finished', (
    <TabletShell title="Artist drop-off" right={<>🔒︎ {c.get('pinPerson')?.name}</>}>
      <Done title={`${items.length} piece${items.length === 1 ? '' : 's'} added`} text="A consignment receipt listing every piece, price and commission is ready for the artist.">
        <pre style="text-align:left;white-space:pre-wrap;background:var(--cream);padding:12px;border-radius:12px">{list}</pre>
        <div class="grid2">
          {d?.email ? <a class="btn btn-primary" href={`/desk/dropoff/${id}/finish?email=1`}>Email receipt to artist</a> : <span class="muted">No email on file for this artist.</span>}
          <button class="btn" onclick="window.print()">Print receipt</button>
        </div>
        <form method="post" action="/desk/lock"><button class="btn-link">Lock and go back to desk home</button></form>
      </Done>
    </TabletShell>
  ));
});

// Fix a sale
desk.get('/fix-sale', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const date = c.req.query('date') ?? today(s.gallery.timezone);
  const sales = (await db.prepare(`SELECT s.id, s.at, s.total_cents, s.method, s.status, GROUP_CONCAT(l.description, ', ') AS items FROM sales s LEFT JOIN sale_lines l ON l.sale_id = s.id
     WHERE s.date = ? GROUP BY s.id ORDER BY s.at DESC`).bind(date).all<any>()).results ?? [];
  const sel = Number(c.req.query('id') ?? 0); // nothing chosen in advance
  return render(c, 'Fix a sale', (
    <TabletShell title="Fix a sale" right={<>🔒︎ {c.get('pinPerson')?.name}</>}>
      <form id="datef" method="get" action="/desk/fix-sale" hidden />
      <form method="post" class="tablet-body">
        <main class="tablet-main">
          <h1>Which sale needs fixing?</h1>
          <div class="row"><input form="datef" type="date" name="date" value={date} style="max-width:220px" aria-label="Day of the sale" /><button form="datef" class="btn btn-sm">Show</button></div>
          <Flash msg={msg(c)} />
          {sales.length === 0 ? <p class="muted">No sales on this day.</p> : null}
          {sales.map((x: any) => (
            <label class="choice"><input type="radio" name="sale" value={x.id} checked={x.id === sel} disabled={x.status !== 'ok'} required data-say={`${money(x.total_cents)} sale: ${x.items || 'No items'}`} />
              <span style="justify-content:space-between;gap:16px;text-align:left;padding:10px 16px"><small style="min-width:120px">{prettyStamp(x.at, s.gallery.timezone)}</small><span class="grow" style="display:block">{x.items || 'No items'}</span><small>{x.method}{x.status !== 'ok' ? ` · ${x.status}` : ''}</small><b>{money(x.total_cents)}</b></span>
            </label>
          ))}
        </main>
        <aside class="tablet-aside">
          <h2 style="font-weight:600">What went wrong?</h2>
          <div class="choices">
            <label class="choice"><input type="radio" name="fix" value="voided" required data-no-keep data-say="The whole sale is cancelled." /><span>Cancel the whole sale (mistake)</span></label>
            <label class="choice"><input type="radio" name="fix" value="refunded" required data-no-keep data-say="The sale is recorded as refunded." /><span>Customer returned it: refund</span></label>
          </div>
          <label class="field">Reason (required)<textarea name="reason" required /></label>
          <p class="small">Cash sales: give the money back from the tin. Card sales: refund on the EFTPOS machine first.</p>
          <div class="grow" />
          <button class="btn btn-primary btn-big" data-confirm="Fix this sale?" data-confirm-text="Stock and the cash tin are adjusted." data-confirm-yes="Yes, fix it">Fix this sale</button>
        </aside>
      </form>
    </TabletShell>
  ));
});

desk.post('/fix-sale', async (c) => {
  const f = await form(c);
  const db = c.env.DB;
  const pp = c.get('pinPerson');
  if (!pp || !can(c, 'sales.fix', pp)) return c.redirect('/desk/fix-sale');
  const sale = await db.prepare(`SELECT * FROM sales WHERE id = ? AND status = 'ok'`).bind(Number(f.sale)).first<any>();
  if (!sale || !f.reason) return c.redirect(withMsg('/desk/fix-sale', 'Choose a sale and give a reason.'));
  // A gift voucher sold in this sale that has already been spent can't simply be refunded.
  const spent = await db.prepare('SELECT code FROM vouchers WHERE sold_sale_id = ? AND balance_cents < value_cents').bind(sale.id).first<{ code: string }>();
  if (spent) return c.redirect(withMsg('/desk/fix-sale', `Voucher ${spent.code} from this sale has already been used, so it can't be refunded here. Please ask the treasurer.`));
  const status = f.fix === 'refunded' ? 'refunded' : 'voided';
  const paidLines = (await db.prepare(`SELECT l.description FROM sale_lines l WHERE l.sale_id = ? AND EXISTS (SELECT 1 FROM payouts p, json_each(p.sale_line_ids) j WHERE j.value = l.id)`).bind(sale.id).all<{ description: string }>()).results ?? [];
  await db.prepare(`UPDATE sales SET status = ?, fixed_by = ?, fix_reason = ?, fixed_at = datetime('now') WHERE id = ?`).bind(status, pp.id, f.reason, sale.id).run();
  // Put stock back and reverse cash
  const lines = (await db.prepare('SELECT item_id, qty FROM sale_lines WHERE sale_id = ?').bind(sale.id).all<any>()).results ?? [];
  for (const l of lines) if (l.item_id) await db.prepare(`UPDATE items SET qty = CASE WHEN qty IS NULL THEN NULL ELSE qty + ? END, status = CASE WHEN kind = 'artwork' THEN 'in_gallery' ELSE status END WHERE id = ?`).bind(l.qty, l.item_id).run();
  const cashPart = sale.total_cents - (sale.voucher_cents ?? 0) - (sale.eftpos_cents ?? 0);
  if (cashPart > 0 && (sale.method === 'cash' || sale.method === 'mixed')) await addCash(db, { kind: 'refund', amount: -cashPart, ref: `sale ${sale.id}`, note: f.reason, personId: pp.id, deviceId: c.get('device')!.id });
  if (sale.voucher_code && sale.voucher_cents) await db.prepare('UPDATE vouchers SET balance_cents = balance_cents + ? WHERE code = ?').bind(sale.voucher_cents, sale.voucher_code).run();
  await db.prepare('UPDATE vouchers SET balance_cents = 0 WHERE sold_sale_id = ?').bind(sale.id).run();
  const memberPays = (await db.prepare('SELECT id FROM membership_payments WHERE sale_id = ? AND reversed_at IS NULL').bind(sale.id).all<{ id: number }>()).results ?? [];
  for (const mp of memberPays) await reversePayment(db, mp.id, pp.id, `sale ${sale.id} ${status}: ${f.reason}`);
  // Workshop places paid in this sale are no longer paid (the booking stays, so the person can pay another way).
  await db.prepare('UPDATE workshop_bookings SET paid = 0, sale_id = NULL WHERE sale_id = ?').bind(sale.id).run();
  if (paidLines.length) {
    const st = c.get('settings');
    const { sendEmail } = await import('../lib/email');
    await sendEmail(c.env, st, await recipientsFor(db, st.alerts.banking), `Sale ${status} after the artist was paid`,
      `${pp.name} ${status} sale ${sale.id} (${money(sale.total_cents)}). Reason: ${f.reason}\n\nThe artist had already been paid for: ${paidLines.map((l) => l.description).join(', ')}. You may need to recover that amount from the artist.`);
  }
  await audit(db, { personId: pp.id, deviceId: c.get('device')!.id, action: `sale.${status}`, entity: 'sale', entityId: sale.id, before: sale, after: { status, reason: f.reason } });
  clearPinCookie(c);
  return render(c, 'Sale corrected', <TabletShell title="Fix a sale"><Done title="Sale corrected" text="The original sale is kept and marked as changed, with your name and reason. Stock and the cash tin have been adjusted."><a class="btn btn-primary btn-big" href="/desk">Back to desk home</a></Done></TabletShell>);
});

// Cash for banking
desk.get('/banking', async (c) => {
  const s = c.get('settings');
  const balance = await tinBalance(c.env.DB);
  const above = Math.max(0, balance - s.money.float_cents);
  const step = c.req.query('step') ?? '1';
  const amount = toCents(c.req.query('amount')) ?? above;
  const left = balance - amount;
  if (step === '2') {
    return render(c, 'Cash for banking', (
      <TabletShell title="Cash for banking" right={<>🔒︎ {c.get('pinPerson')?.name}</>}>
        <div class="tablet-center"><form method="post" class="stack" style="width:min(560px,100%)">
          <span class="eyebrow">Step 2 of 2</span>
          <h1>Confirm you've taken {money(amount)} out of the tin</h1>
          <div class="panel stack"><div class="row" style="justify-content:space-between"><span>Taken by</span><b>{c.get('pinPerson')?.name}</b></div><div class="row" style="justify-content:space-between"><span>Left in tin</span><b>{money(left)}</b></div></div>
          <p class="small muted">This is recorded in the takings log and the committee is notified. It can't be edited afterwards, only reversed by another entry.</p>
          <input type="hidden" name="amount" value={(amount / 100).toFixed(2)} /><input type="hidden" name="ref" value={c.req.query('ref') ?? ''} />
          <div class="grid2"><a class="btn btn-big" href="/desk/banking">Go back</a><button class="btn btn-primary btn-big">Yes, record it</button></div>
        </form></div>
      </TabletShell>
    ));
  }
  return render(c, 'Cash for banking', (
    <TabletShell title="Cash for banking" right={<>🔒︎ {c.get('pinPerson')?.name}</>}>
      <form method="get" class="tablet-body">
        <input type="hidden" name="step" value="2" />
        <main class="tablet-main">
          <span class="eyebrow">Step 1 of 2</span>
          <h1>How much are you taking for banking?</h1>
          <p>Leave the float in the tin. Count the cash you're taking out.</p>
          <MoneyInput name="amount" label="Amount taken" value={(above / 100).toFixed(2)} hint={`Everything above the float would be ${money(above)}.`} required />
          <label class="field">Banking bag or deposit slip number (optional)<input name="ref" /></label>
          <Flash msg={msg(c)} kind="warn" />
        </main>
        <aside class="tablet-aside">
          <div><span class="muted">Cash in tin now</span><div class="big-number">{money(balance)}</div></div>
          <div class="row" style="justify-content:space-between"><span>Float stays in tin</span><b>{money(s.money.float_cents)}</b></div>
          <div class="grow" />
          <button class="btn btn-primary btn-big">Next</button>
        </aside>
      </form>
    </TabletShell>
  ));
});

desk.post('/banking', async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const db = c.env.DB;
  const pp = c.get('pinPerson');
  if (!pp || !can(c, 'banking', pp)) return c.redirect('/desk/banking');
  const amount = toCents(f.amount) ?? 0;
  const balance = await tinBalance(db);
  if (amount <= 0 || balance - amount < 0) return c.redirect(withMsg('/desk/banking', 'Please check the amount.'));
  await addCash(db, { kind: 'banking', amount: -amount, ref: f.ref || null, personId: pp.id, deviceId: c.get('device')!.id });
  await audit(db, { personId: pp.id, deviceId: c.get('device')!.id, action: 'cash.banking', after: { amount, ref: f.ref } });
  const { sendEmail } = await import('../lib/email');
  await sendEmail(c.env, s, await recipientsFor(db, s.alerts.banking), `Cash taken for banking: ${money(amount)}`, `${pp.name} took ${money(amount)} from the cash tin for banking${f.ref ? ` (ref ${f.ref})` : ''}. Left in tin: ${money(balance - amount)}.`);
  clearPinCookie(c);
  return render(c, 'Recorded', <TabletShell title="Cash for banking"><Done title={`${money(amount)} recorded for banking`} text={`Cash in tin is now ${money(balance - amount)}. The next end-of-shift count will start from this.`}><a class="btn btn-primary btn-big" href="/desk">Back to desk home</a></Done></TabletShell>);
});

// Tablet sign-out of the current volunteer (e.g. they left without ending the shift)
desk.post('/sign-out', async (c) => {
  await c.env.DB.prepare('UPDATE devices SET current_person_id = NULL WHERE id = ?').bind(c.get('device')!.id).run();
  return c.redirect('/desk');
});
