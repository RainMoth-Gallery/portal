/** @jsxImportSource hono/jsx */
import { Hono, type Context } from 'hono';
import { teamLabel, requireShift } from './desk_team';
import { raw } from 'hono/html';
import type { AppEnv } from '../env';
import { render, form, msg, withMsg } from '../lib/page';
import { TabletShell, Flash, Done, MoneyInput, Pill } from '../views/ui';
import { requireDevice } from '../lib/auth';
import { toCents, money, likelyTendered, unusualCash } from '../lib/money';
import { addCash } from '../lib/cash';
import { audit } from '../lib/audit';
import { nextNumber } from '../lib/numbers';
import { today, addDays } from '../lib/time';
import { type MemberRow, memberStatus, quote, STATUS_LABEL, recordPayment, getMember, GOOD_STANDING } from '../lib/membership';
import { createMember } from './members';
import { prettyDate, prettyTime } from '../lib/time';
import { sendTemplate, sendEmail } from '../lib/email';
import { receiptText, receiptSettings, receiptNo } from '../lib/receipt';

export const sales = new Hono<AppEnv>();
sales.use('*', requireDevice);
sales.use('*', requireShift);

type C = Context<AppEnv>;

export type Line = {
  key: string;
  itemId: number | null;
  kind: 'artwork' | 'shop' | 'voucher' | 'custom' | 'membership' | 'workshop' | 'donation';
  memberId?: number;
  // Workshop place: an existing booking, or the person to book in when the sale is paid
  workshopId?: number;
  bookingId?: number;
  attendee?: { name: string; contact?: string; guardian?: string; memberId?: number };
  description: string;
  priceCents: number;
  qty: number;
  redDot?: boolean;
  buyerName?: string;
  buyerContact?: string;
  collectAfter?: string;
};
export type Draft = { lines: Line[]; voucher: { code: string; cents: number } | null };

export function draftTotal(d: Draft): number {
  return d.lines.reduce((t, l) => t + l.priceCents * l.qty, 0);
}
export function amountDue(d: Draft): number {
  return Math.max(0, draftTotal(d) - (d.voucher?.cents ?? 0));
}

async function loadDraft(c: C): Promise<Draft> {
  const r = await c.env.DB.prepare('SELECT lines FROM sale_drafts WHERE device_id = ?').bind(c.get('device')!.id).first<{ lines: string }>();
  if (!r) return { lines: [], voucher: null };
  const v = JSON.parse(r.lines);
  const d: Draft = Array.isArray(v) ? { lines: v, voucher: null } : { lines: v.lines ?? [], voucher: v.voucher ?? null };
  // If items were removed after a voucher was applied, never take more off the voucher than the sale is worth.
  if (d.voucher) d.voucher.cents = Math.min(d.voucher.cents, draftTotal(d));
  if (d.voucher && d.voucher.cents <= 0) d.voucher = null;
  return d;
}
async function saveDraft(c: C, d: Draft) {
  await c.env.DB.prepare(`INSERT INTO sale_drafts (device_id, lines, updated_at) VALUES (?, ?, datetime('now'))
    ON CONFLICT(device_id) DO UPDATE SET lines = excluded.lines, updated_at = excluded.updated_at`).bind(c.get('device')!.id, JSON.stringify(d)).run();
}

const right = (c: C) => teamLabel(c);

// ---------- Sales screen ----------
sales.get('/', async (c) => {
  const db = c.env.DB;
  const d = await loadDraft(c);
  const tiles = (await db.prepare(`SELECT id, code, title, price_cents, kind, qty FROM items WHERE quick_tile = 1 AND status = 'in_gallery' AND (qty IS NULL OR qty > 0) ORDER BY title LIMIT 12`).all<any>()).results ?? [];
  const total = draftTotal(d);
  const due = amountDue(d);
  const editing = c.req.query('line');
  const notFound = c.req.query('notfound'); // an item number that isn't in the stock list
  const s = c.get('settings');
  const workshopsOn = await db.prepare('SELECT 1 FROM workshops WHERE cancelled_at IS NULL AND date >= ? LIMIT 1').bind(today(s.gallery.timezone)).first();
  return render(c, 'Sales', (
    <TabletShell homeHref="/desk/sales/leave" title="Sales" right={right(c)}>
      <div class="tablet-body">
        <main class="tablet-main">
          <form method="post" action="/desk/sales/code" class="row">
            <label class="field grow">Type the number on the label<input name="code" placeholder="e.g. RM-0042" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck={false} inputmode="text" /></label>
            <button class="btn btn-primary" style="align-self:end">Add</button>
          </form>
          <Flash msg={msg(c)} kind="warn" />
          <Flash msg={c.req.query('done') ?? null} />
          <span class="eyebrow" style="color:var(--olive)">Quick items</span>
          <div class="grid3">
            {tiles.map((t: any) => (
              <form method="post" action="/desk/sales/add"><input type="hidden" name="item" value={t.id} />
                <button class="big-tile outline-red" style="width:100%;min-height:96px;cursor:pointer;text-align:left"><b>{t.title}</b><small>{money(t.price_cents)}{t.qty != null ? ` · ${t.qty} left` : ''}</small></button>
              </form>
            ))}
            {workshopsOn ? <a class="big-tile" href="/desk/sales/workshop" style="min-height:96px"><b>Workshop</b><small>Members and non-members</small></a> : null}
            <a class="big-tile" href="/desk/sales/donation" style="min-height:96px"><b>Donation</b><small>Any amount</small></a>
            <a class={`big-tile ${notFound ? 'red attention' : ''}`} href={notFound ? `/desk/sales/other?code=${encodeURIComponent(notFound)}` : '/desk/sales/other'} style="min-height:96px"><b>No item number</b><small>{notFound ? `Enter ${notFound} by hand` : 'Type the description and price'}</small></a>
            <a class="big-tile mustard" href="/desk/sales/voucher-sell" style="min-height:96px"><b>Sell a gift voucher</b><small>Choose the value</small></a>
            <a class="big-tile olive" href="/desk/sales/membership" style="min-height:96px"><b>Membership</b><small>Join or renew</small></a>
          </div>
          {d.lines.length ? <><div class="grow" /><a class="btn btn-danger-solid btn-big" href="/desk/sales/leave?cancel=1" style="align-self:center;min-width:320px">Cancel sale</a></> : null}
        </main>
        <aside class="tablet-aside">
          <h2 style="font-weight:600">This sale</h2>
          {d.lines.length === 0 ? <p class="muted">Nothing added yet.</p> : null}
          <div class="cart-lines">
          {d.lines.map((l) => (
            <div class="card stack" style="padding:10px 12px">
              <div class="row" style="justify-content:space-between">
                <span class="grow"><b>{l.description}</b>{l.qty > 1 ? <> × {l.qty}</> : null}{l.redDot ? <> <Pill color="red">● Red dot</Pill></> : null}</span>
                <b>{money(l.priceCents * l.qty)}</b>
              </div>
              <div class="row" style="gap:6px">
                {l.kind === 'shop' ? <>
                  <form method="post" action={`/desk/sales/qty/${l.key}`}><input type="hidden" name="d" value="-1" /><button class="btn btn-sm" aria-label="One fewer" {...(l.qty > 1 ? {} : { 'data-confirm': `Remove ${l.description}?`, 'data-confirm-text': 'It comes off this sale.', 'data-confirm-yes': 'Yes, remove it' })}>−</button></form>
                  <form method="post" action={`/desk/sales/qty/${l.key}`}><input type="hidden" name="d" value="1" /><button class="btn btn-sm" aria-label="One more">+</button></form>
                </> : null}
                {l.kind === 'artwork' ? <a class="btn btn-sm" href={`/desk/sales?line=${l.key}`}>{l.redDot ? 'Edit red dot' : 'Buyer collects later?'}</a> : null}
                <form method="post" action={`/desk/sales/remove/${l.key}`}><button class="btn btn-sm btn-danger" data-confirm={`Remove ${l.description}?`} data-confirm-text="It comes off this sale." data-confirm-yes="Yes, remove it">Remove</button></form>
              </div>
              {editing === l.key ? (
                <form method="post" action={`/desk/sales/reddot/${l.key}`} class="stack">
                  <label class="field">Buyer's name<input name="buyer_name" value={l.buyerName ?? ''} required autocorrect="off" /></label>
                  <label class="field">Phone or email<input name="buyer_contact" value={l.buyerContact ?? ''} required autocorrect="off" /></label>
                  <label class="field">Can collect after (exhibition end)<input type="date" name="collect_after" value={l.collectAfter ?? ''} /></label>
                  <div class="row"><button class="btn btn-primary btn-sm">Save red dot</button>{l.redDot ? <button class="btn btn-sm" name="clear" value="1">Takes it today</button> : null}</div>
                </form>
              ) : null}
            </div>
          ))}
          </div>
          {d.voucher ? <div class="row" style="justify-content:space-between"><span>Voucher {d.voucher.code}</span><b>−{money(d.voucher.cents)}</b></div> : null}
          <div class="row" style="justify-content:space-between;font-size:24px"><span>{d.voucher ? 'Still to pay' : 'Total'}</span><b>{money(due)}</b></div>
          {d.lines.length ? <>
            <a class="btn btn-primary btn-big" href="/desk/sales/pay">Pay {money(due)}</a>
            <form method="post" action="/desk/sales/clear" class="center"><button class="btn-link btn-danger" data-confirm="Clear all items?" data-confirm-text={`Everything comes off this sale (${money(total)}).`} data-confirm-yes="Yes, clear them">Clear all items</button></form>
          </> : null}
          {total === 0 && d.lines.length ? <p class="small muted">Total is $0.00.</p> : null}
        </aside>
      </div>
    </TabletShell>
  ));
});

function newKey() {
  return crypto.randomUUID().slice(0, 8);
}

async function addItem(c: C, item: any): Promise<string | null> {
  if (!item) return 'That item number was not found. Check the label and try again.';
  if (item.status !== 'in_gallery') {
    const why: Record<string, string> = { reserved: 'already sold (red dot)', sold: 'already sold', returning: 'waiting to go back to the artist', returned: 'back with the artist', expected: 'not dropped off yet' };
    return `${item.code} is ${why[item.status] ?? item.status} so it can't be sold.`;
  }
  const d = await loadDraft(c);
  if (item.kind === 'artwork') {
    if (d.lines.some((l) => l.itemId === item.id)) return `${item.code} is already in this sale.`;
    d.lines.push({ key: newKey(), itemId: item.id, kind: 'artwork', description: `${item.code} ${item.title}`, priceCents: item.price_cents ?? 0, qty: 1 });
  } else {
    const existing = d.lines.find((l) => l.itemId === item.id);
    const inCart = existing?.qty ?? 0;
    if (item.qty != null && inCart + 1 > item.qty) return `Only ${item.qty} of ${item.title} in stock.`;
    if (existing) existing.qty += 1;
    else d.lines.push({ key: newKey(), itemId: item.id, kind: 'shop', description: item.title, priceCents: item.price_cents ?? 0, qty: 1 });
  }
  await saveDraft(c, d);
  return null;
}

sales.post('/code', async (c) => {
  const f = await form(c);
  const code = (f.code ?? '').toUpperCase().replace(/\s+/g, '');
  if (!code) return c.redirect('/desk/sales');
  let item = await c.env.DB.prepare('SELECT * FROM items WHERE code = ? COLLATE NOCASE').bind(code).first<any>();
  if (!item) {
    // Let volunteers type just the digits: 42 → RM-0042
    const s = c.get('settings').item_numbers;
    if (/^\d+$/.test(code)) item = await c.env.DB.prepare('SELECT * FROM items WHERE code = ?').bind(`${s.prefix}${code.padStart(s.digits, '0')}`).first<any>();
  }
  if (!item) return c.redirect(withMsg(`/desk/sales?notfound=${encodeURIComponent(code)}`, `${code} isn't in the stock list. Check the label, or tap No item number to enter it by hand.`));
  const err = await addItem(c, item);
  return c.redirect(err ? withMsg('/desk/sales', err) : '/desk/sales');
});

sales.post('/add', async (c) => {
  const f = await form(c);
  const item = await c.env.DB.prepare('SELECT * FROM items WHERE id = ?').bind(Number(f.item)).first<any>();
  const err = await addItem(c, item);
  return c.redirect(err ? withMsg('/desk/sales', err) : '/desk/sales');
});

sales.post('/qty/:key', async (c) => {
  const f = await form(c);
  const d = await loadDraft(c);
  const l = d.lines.find((x) => x.key === c.req.param('key'));
  if (l) {
    const item = l.itemId ? await c.env.DB.prepare('SELECT qty FROM items WHERE id = ?').bind(l.itemId).first<{ qty: number | null }>() : null;
    const next = l.qty + (Number(f.d) || 0);
    if (item?.qty != null && next > item.qty) return c.redirect(withMsg('/desk/sales', `Only ${item.qty} in stock.`));
    l.qty = next;
    if (l.qty <= 0) d.lines = d.lines.filter((x) => x !== l);
    await saveDraft(c, d);
    if (l.qty <= 0) return c.redirect(`/desk/sales?done=${encodeURIComponent(`${l.description} removed.`)}`);
  }
  return c.redirect('/desk/sales');
});

sales.post('/remove/:key', async (c) => {
  const d = await loadDraft(c);
  const gone = d.lines.find((x) => x.key === c.req.param('key'));
  d.lines = d.lines.filter((x) => x.key !== c.req.param('key'));
  if (!d.lines.length) d.voucher = null;
  await saveDraft(c, d);
  return c.redirect(gone ? `/desk/sales?done=${encodeURIComponent(`${gone.description} removed.`)}` : '/desk/sales');
});

sales.post('/reddot/:key', async (c) => {
  const f = await form(c);
  const d = await loadDraft(c);
  const l = d.lines.find((x) => x.key === c.req.param('key'));
  if (l) {
    if (f.clear) Object.assign(l, { redDot: false, buyerName: undefined, buyerContact: undefined, collectAfter: undefined });
    else Object.assign(l, { redDot: true, buyerName: f.buyer_name, buyerContact: f.buyer_contact, collectAfter: f.collect_after || undefined });
    await saveDraft(c, d);
  }
  return c.redirect('/desk/sales');
});

sales.post('/clear', async (c) => {
  await saveDraft(c, { lines: [], voucher: null });
  return c.redirect(`/desk/sales?done=${encodeURIComponent('All items cleared.')}`);
});

// Other amount
sales.get('/other', (c) => render(c, 'No item number', (
  <TabletShell homeHref="/desk/sales/leave" title="No item number" right={right(c)}>
    <div class="tablet-center"><form method="post" class="stack" style="width:min(560px,100%)">
      <h1>What are they buying?</h1>
      {c.req.query('code') ? <p>{c.req.query('code')} isn't in the stock list. Write what's on the label so the committee can sort it out.</p> : null}
      <label class="field">Description<input name="description" required value={c.req.query('code') ? `${c.req.query('code')} ` : ''} placeholder="e.g. Small blue bowl, artist's name if known" /></label>
      <MoneyInput name="amount" label="Amount" required />
      <button class="btn btn-primary btn-big">Add to sale</button>
      <a class="btn-link center" href="/desk/sales">Cancel</a>
    </form></div>
  </TabletShell>
)));
sales.post('/other', async (c) => {
  const f = await form(c);
  const cents = toCents(f.amount);
  if (!cents || cents <= 0 || !f.description) return c.redirect('/desk/sales/other');
  const d = await loadDraft(c);
  d.lines.push({ key: newKey(), itemId: null, kind: 'custom', description: f.description, priceCents: cents, qty: 1 });
  await saveDraft(c, d);
  return c.redirect('/desk/sales');
});

// ---------- Leaving the sales screen with items in the sale ----------
sales.get('/leave', async (c) => {
  const d = await loadDraft(c);
  if (!d.lines.length) return c.redirect('/desk');
  const cancelOnly = c.req.query('cancel') === '1';
  const n = d.lines.reduce((t, l) => t + l.qty, 0);
  return render(c, 'Sale in progress', (
    <TabletShell homeHref="/desk/sales" title="Sale in progress" right={right(c)}>
      <div class="tablet-center"><div class="stack" style="width:min(600px,100%)">
        <h1>{cancelOnly ? 'Cancel this sale?' : 'This sale isn’t finished'}</h1>
        <p style="font-size:20px">{n} item{n === 1 ? '' : 's'}, {money(amountDue(d))}. Nothing has been paid yet.</p>
        {!cancelOnly ? <a class="btn btn-olive btn-big" href="/desk">Keep it for later</a> : null}
        <form method="post" action="/desk/sales/cancel"><button class="btn btn-danger-solid btn-big" style="width:100%">Cancel the sale</button></form>
        <a class="btn btn-big" href="/desk/sales">Back to the sale</a>
      </div></div>
    </TabletShell>
  ));
});
sales.post('/cancel', async (c) => {
  await saveDraft(c, { lines: [], voucher: null });
  return c.redirect('/desk');
});

// ---------- Choose how they are paying ----------
sales.get('/pay', async (c) => {
  const d = await loadDraft(c);
  if (!d.lines.length) return c.redirect('/desk/sales');
  const due = amountDue(d);
  return render(c, 'Pay', (
    <TabletShell homeHref="/desk/sales/leave" title="Pay" right={right(c)}>
      <div class="tablet-center"><div class="stack-lg" style="width:min(640px,100%)">
        <div class="panel center"><span>To pay</span><div class="big-number">{money(due)}</div>{d.voucher ? <span class="muted">after voucher {d.voucher.code} ({money(d.voucher.cents)})</span> : null}</div>
        <h1>How are they paying?</h1>
        <a class="big-tile red pay-tile" href="/desk/sales/cash"><b>Cash</b></a>
        <a class="big-tile olive pay-tile" href="/desk/sales/eftpos"><b>Card (EFTPOS)</b></a>
        {!d.voucher ? <a class="big-tile pay-tile" href="/desk/sales/voucher"><b>Gift voucher</b></a> : null}
        <a class="btn-link center" href="/desk/sales">Back to the sale</a>
      </div></div>
    </TabletShell>
  ));
});

// ---------- Donation ----------
sales.get('/donation', (c) => render(c, 'Donation', (
  <TabletShell homeHref="/desk/sales/leave" title="Donation" right={right(c)}>
    <div class="tablet-center"><form method="post" class="stack" style="width:min(600px,100%)">
      <h1>How much are they donating?</h1>
      <div class="choices" style="grid-template-columns:repeat(5,minmax(0,1fr))">
        {[500, 1000, 2000, 5000].map((v) => <label class="choice"><input type="radio" name="preset" value={String(v / 100)} required /><span>{money(v)}</span></label>)}
        <label class="choice"><input type="radio" name="preset" value="other" required /><span>Other</span></label>
      </div>
      <div class="show-if-other stack"><MoneyInput name="amount" label="Amount" /></div>
      <label class="field">Their name (optional, for a thank-you or receipt)<input name="name" autocomplete="off" /></label>
      <Flash msg={msg(c)} kind="warn" />
      <button class="btn btn-primary btn-big">Add to sale</button>
      <a class="btn-link center" href="/desk/sales">Back to the sale</a>
    </form></div>
  </TabletShell>
)));
sales.post('/donation', async (c) => {
  const f = await form(c);
  const cents = toCents(f.preset === 'other' ? f.amount : f.preset);
  if (!cents || cents <= 0) return c.redirect(withMsg('/desk/sales/donation', 'Choose or type an amount.'));
  const d = await loadDraft(c);
  d.lines.push({ key: newKey(), itemId: null, kind: 'donation', description: f.name ? `Donation from ${f.name}` : 'Donation', priceCents: cents, qty: 1 });
  await saveDraft(c, d);
  return c.redirect('/desk/sales');
});

// ---------- Workshop place ----------
sales.get('/workshop', async (c) => {
  const db = c.env.DB;
  const s = c.get('settings');
  const ws = (await db.prepare(`SELECT w.*, (SELECT COUNT(*) FROM workshop_bookings b WHERE b.workshop_id = w.id) AS booked FROM workshops w WHERE w.cancelled_at IS NULL AND w.date >= ? ORDER BY w.date, w.start_time LIMIT 8`).bind(today(s.gallery.timezone)).all<any>()).results ?? [];
  if (!ws.length) return c.redirect(withMsg('/desk/sales', 'No workshops are listed.'));
  const w = ws.find((x: any) => String(x.id) === c.req.query('w')) ?? (ws.length === 1 ? ws[0] : null);
  const when = (x: any) => `${prettyDate(x.date, true)}${x.start_time ? `, ${prettyTime(x.start_time)}` : ''}`;
  if (!w) {
    return render(c, 'Workshop', (
      <TabletShell homeHref="/desk/sales/leave" title="Workshop" right={right(c)}>
        <div class="tablet-center"><div class="stack" style="width:min(640px,100%)">
          <h1>Which workshop?</h1>
          {ws.map((x: any) => (
            <a class="big-tile" href={`/desk/sales/workshop?w=${x.id}`} style="min-height:96px"><b>{x.title}</b><small>{when(x)} · {money(x.price_cents ?? s.workshops.default_price_cents)}{x.places ? ` · ${Math.max(0, x.places - x.booked)} places left` : ''}</small></a>
          ))}
          <a class="btn-link center" href="/desk/sales">Back to the sale</a>
        </div></div>
      </TabletShell>
    ));
  }
  const unpaid = (await db.prepare('SELECT id, name, guardian FROM workshop_bookings WHERE workshop_id = ? AND paid = 0 ORDER BY name').bind(w.id).all<any>()).results ?? [];
  const now = today(s.gallery.timezone);
  const members = ((await db.prepare(`SELECT * FROM members WHERE approved_at IS NOT NULL AND ended_at IS NULL AND declined_at IS NULL ORDER BY name`).all<MemberRow>()).results ?? [])
    .filter((m) => GOOD_STANDING.includes(memberStatus(m, now, s.membership.grace_months)));
  const left = w.places ? w.places - w.booked : null;
  const price = w.price_cents ?? s.workshops.default_price_cents;
  return render(c, 'Workshop', (
    <TabletShell homeHref="/desk/sales/leave" title="Workshop" right={right(c)}>
      <div class="tablet-center"><form method="post" action={`/desk/sales/workshop?w=${w.id}`} class="stack" style="width:min(640px,100%)">
        <div><span class="eyebrow" style="color:var(--olive)">{when(w)}</span><h1>{w.title}</h1>{left != null ? <p class={left <= 0 ? 'notice notice-warn' : 'muted'}>{left <= 0 ? 'This workshop is full. You can still take payment for someone already booked.' : `${left} place${left === 1 ? '' : 's'} left`}</p> : null}</div>
        <Flash msg={msg(c)} kind="warn" />
        <fieldset class="stack" style="border:0;padding:0;margin:0"><legend style="font-size:20px;font-weight:500;margin-bottom:8px">Who is it for?</legend>
          <div class="choices" style={`grid-template-columns:repeat(${unpaid.length ? 3 : 2},minmax(0,1fr))`}>
            {unpaid.length ? <label class="choice"><input type="radio" name="who" value="booked" required /><span>Already booked</span></label> : null}
            <label class="choice"><input type="radio" name="who" value="member" required /><span>A member</span></label>
            <label class="choice"><input type="radio" name="who" value="public" required /><span>Not a member</span></label>
          </div>
        </fieldset>
        {unpaid.length ? <label class="field show-if-who-booked">Booked, not yet paid<select name="booking"><option value="">Choose their name</option>{unpaid.map((b: any) => <option value={b.id}>{b.name}{b.guardian ? ` (with ${b.guardian})` : ''}</option>)}</select></label> : null}
        <label class="field show-if-who-member">Member<select name="member"><option value="">Choose the member</option>{members.map((m) => <option value={m.id}>{m.name} ({m.member_no})</option>)}</select></label>
        <div class="stack show-if-who-public">
          <label class="field">Name<input name="name" autocomplete="off" /></label>
          <label class="field">Phone or email<input name="contact" autocomplete="off" /></label>
        </div>
        {w.children ? <label class="field show-if-who-new">Parent or guardian (children's workshop)<input name="guardian" autocomplete="off" /></label> : null}
        <MoneyInput name="price" label="Price" value={(price / 100).toFixed(2)} required />
        <button class="btn btn-primary btn-big">Add to sale</button>
        <a class="btn-link center" href={ws.length > 1 ? '/desk/sales/workshop' : '/desk/sales'}>{ws.length > 1 ? 'Choose a different workshop' : 'Back to the sale'}</a>
      </form></div>
    </TabletShell>
  ));
});
sales.post('/workshop', async (c) => {
  const db = c.env.DB;
  const s = c.get('settings');
  const f = await form(c);
  const wid = Number(c.req.query('w'));
  const back = (m: string) => c.redirect(withMsg(`/desk/sales/workshop?w=${wid}`, m));
  const w = await db.prepare(`SELECT w.*, (SELECT COUNT(*) FROM workshop_bookings b WHERE b.workshop_id = w.id) AS booked FROM workshops w WHERE cancelled_at IS NULL AND id = ?`).bind(wid).first<any>();
  if (!w) return c.redirect('/desk/sales/workshop');
  const price = toCents(f.price);
  if (price == null || price < 0) return back('Check the price.');
  const d = await loadDraft(c);
  // Places already in this sale count too
  const inSale = d.lines.filter((l) => l.kind === 'workshop' && l.workshopId === wid && !l.bookingId).length;
  const full = w.places && w.booked + inSale >= w.places;
  let line: Line;
  if (f.who === 'booked') {
    const b = await db.prepare('SELECT * FROM workshop_bookings WHERE id = ? AND workshop_id = ? AND paid = 0').bind(Number(f.booking), wid).first<any>();
    if (!b) return back('Choose the person who booked.');
    if (d.lines.some((l) => l.bookingId === b.id)) return back(`${b.name} is already in this sale.`);
    line = { key: newKey(), itemId: null, kind: 'workshop', workshopId: wid, bookingId: b.id, description: `Workshop: ${w.title} (${b.name})`, priceCents: price, qty: 1 };
  } else if (f.who === 'member') {
    if (full) return back('This workshop is full.');
    const m = await getMember(db, Number(f.member));
    if (!m) return back('Choose the member.');
    line = { key: newKey(), itemId: null, kind: 'workshop', workshopId: wid, attendee: { name: m.name, contact: m.phone ?? m.email ?? undefined, memberId: m.id, guardian: f.guardian || undefined }, description: `Workshop: ${w.title} (${m.name}, member)`, priceCents: price, qty: 1 };
  } else {
    if (full) return back('This workshop is full.');
    if (!f.name) return back('Type their name.');
    line = { key: newKey(), itemId: null, kind: 'workshop', workshopId: wid, attendee: { name: f.name, contact: f.contact || undefined, guardian: f.guardian || undefined }, description: `Workshop: ${w.title} (${f.name})`, priceCents: price, qty: 1 };
  }
  d.lines.push(line);
  await saveDraft(c, d);
  return c.redirect('/desk/sales');
});

// Sell a gift voucher
sales.get('/voucher-sell', (c) => render(c, 'Sell a gift voucher', (
  <TabletShell homeHref="/desk/sales/leave" title="Sell a gift voucher" right={right(c)}>
    <div class="tablet-center"><form method="post" class="stack" style="width:min(560px,100%)">
      <h1>Voucher value</h1>
      <div class="choices" style="grid-template-columns:repeat(4,minmax(0,1fr))">
        {[2500, 5000, 10000].map((v) => <label class="choice"><input type="radio" name="preset" value={String(v / 100)} required /><span>{money(v)}</span></label>)}
        <label class="choice"><input type="radio" name="preset" value="other" id="preset-other" required /><span>Other</span></label>
      </div>
      <Flash msg={msg(c)} kind="warn" />
      <div class="show-if-other stack"><MoneyInput name="amount" label="Other value" /></div>
      {raw(`<script>document.getElementById('preset-other').addEventListener('change',function(){var i=document.querySelector('input[name=amount]');if(i)setTimeout(function(){i.focus()},0)});</script>`)}
      <p class="small muted">The voucher number is given when the sale is paid. It is valid for {c.get('settings').money.voucher_months} months.</p>
      <button class="btn btn-primary btn-big">Add to sale</button>
      <a class="btn-link center" href="/desk/sales">Cancel</a>
    </form></div>
  </TabletShell>
)));
sales.post('/voucher-sell', async (c) => {
  const f = await form(c);
  const cents = toCents(f.preset === 'other' ? f.amount : f.preset);
  if (!cents || cents <= 0) return c.redirect(withMsg('/desk/sales/voucher-sell', f.preset === 'other' ? 'Type the voucher value, e.g. 30.00' : 'Choose a voucher value.'));
  const d = await loadDraft(c);
  d.lines.push({ key: newKey(), itemId: null, kind: 'voucher', description: `Gift voucher ${money(cents)}`, priceCents: cents, qty: 1 });
  await saveDraft(c, d);
  return c.redirect('/desk/sales');
});

// Membership: join or renew at the desk
sales.get('/membership', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const now = today(s.gallery.timezone);
  const q = (c.req.query('q') ?? '').trim();
  const found = q ? (await db.prepare(`SELECT * FROM members WHERE (name LIKE ? OR member_no LIKE ? OR email LIKE ?) AND ended_at IS NULL AND declined_at IS NULL ORDER BY name LIMIT 12`).bind(`%${q}%`, `%${q}%`, `%${q}%`).all<MemberRow>()).results ?? [] : [];
  return render(c, 'Membership', (
    <TabletShell homeHref="/desk/sales/leave" title="Membership" right={right(c)}>
      <div class="tablet-body">
        <main class="tablet-main">
          <h1>Renew a membership</h1>
          <Flash msg={msg(c)} kind="warn" />
          <form method="get" class="row"><label class="field grow">Name or member number<input name="q" value={q} autocomplete="off" autocorrect="off" spellcheck={false} data-bwignore="true" data-1p-ignore data-lpignore="true" /></label><button class="btn btn-primary" style="align-self:end">Find</button></form>
          {q && !found.length ? <p class="muted">Nobody found. Check the spelling, or join them as a new member.</p> : null}
          {found.map((m) => {
            const st = memberStatus(m, now, s.membership.grace_months);
            const qt = quote(s, m, now);
            return (
              <form method="post" action={`/desk/sales/membership/${m.id}`} class="card row">
                <span class="grow"><b>{m.name}</b> <small class="muted">{m.member_no}</small><br /><small>{STATUS_LABEL[st]}{m.paid_until ? ` · paid until ${prettyDate(m.paid_until)}` : ''}</small></span>
                {m.honorary ? <small>Honorary life member, nothing to pay</small> : <button class="btn btn-olive">{money(qt.amount)} to {prettyDate(qt.to)}</button>}
              </form>
            );
          })}
        </main>
        <aside class="tablet-aside">
          <h2 style="font-weight:600">New member</h2>
          <form method="post" action="/desk/sales/membership/new" class="stack">
            <label class="field">Name<input name="name" required autocomplete="off" data-bwignore="true" data-1p-ignore data-lpignore="true" /></label>
            <label class="field">Email<input type="email" name="email" autocomplete="off" data-bwignore="true" data-1p-ignore data-lpignore="true" /></label>
            <label class="field">Phone<input name="phone" inputmode="tel" autocomplete="off" data-bwignore="true" data-1p-ignore data-lpignore="true" /></label>
            <label class="field">Town<input name="town" required autocomplete="off" data-bwignore="true" data-1p-ignore data-lpignore="true" /></label>
            <label class="field">Type<select name="type">{s.membership.types.map((t) => <option value={t.id}>{t.name}</option>)}</select></label>
            <p class="small">{s.membership.join_note}</p>
            <button class="btn btn-primary btn-big">Add to sale</button>
          </form>
        </aside>
      </div>
    </TabletShell>
  ));
});

async function addMembershipLine(c: C, m: MemberRow): Promise<string | null> {
  const s = c.get('settings');
  if (m.honorary) return `${m.name} is an Honorary Life Member, so there's nothing to pay.`;
  const d = await loadDraft(c);
  if (d.lines.some((l) => l.memberId === m.id)) return `${m.name}'s membership is already in this sale.`;
  const q = quote(s, m, today(s.gallery.timezone));
  d.lines.push({ key: newKey(), itemId: null, kind: 'membership', memberId: m.id, description: `Membership ${m.member_no} ${m.name} (to ${prettyDate(q.to)})`, priceCents: q.amount, qty: 1 });
  await saveDraft(c, d);
  return null;
}

sales.post('/membership/new', async (c) => {
  const f = await form(c);
  if (!f.name || !f.town) return c.redirect(withMsg('/desk/sales/membership', 'Please give a name and town.'));
  const m = await createMember(c, f, null, 'at the gallery desk');
  const err = await addMembershipLine(c, m);
  return c.redirect(err ? withMsg('/desk/sales', err) : withMsg('/desk/sales', `${m.name} added as ${m.member_no}. The committee approves new members at its next meeting.`));
});

sales.post('/membership/:id', async (c) => {
  const m = await getMember(c.env.DB, Number(c.req.param('id')));
  if (!m || m.ended_at || m.declined_at) return c.redirect('/desk/sales/membership');
  const err = await addMembershipLine(c, m);
  return c.redirect(err ? withMsg('/desk/sales/membership', err) : '/desk/sales');
});

// Pay with a voucher
sales.get('/voucher', (c) => render(c, 'Gift voucher', (
  <TabletShell homeHref="/desk/sales/leave" title="Pay with a gift voucher" right={right(c)}>
    <div class="tablet-center"><form method="post" class="stack" style="width:min(560px,100%)">
      <h1>Voucher number</h1>
      <Flash msg={msg(c)} kind="warn" />
      <label class="field">Number on the voucher<input name="code" required autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck={false} placeholder={`${c.get('settings').item_numbers.voucher_prefix}0001`} /></label>
      <button class="btn btn-primary btn-big">Check voucher</button>
      <a class="btn-link center" href="/desk/sales">Cancel</a>
    </form></div>
  </TabletShell>
)));
sales.post('/voucher', async (c) => {
  const f = await form(c);
  const s = c.get('settings');
  const code = (f.code ?? '').toUpperCase().trim();
  const v = await c.env.DB.prepare('SELECT * FROM vouchers WHERE code = ?').bind(code).first<any>();
  if (!v) return c.redirect(withMsg('/desk/sales/voucher', 'That voucher number was not found.'));
  if (v.expires_on && v.expires_on < today(s.gallery.timezone)) return c.redirect(withMsg('/desk/sales/voucher', `That voucher expired on ${v.expires_on}. Ask the committee if you want to honour it.`));
  if (v.balance_cents <= 0) return c.redirect(withMsg('/desk/sales/voucher', 'That voucher has already been used.'));
  const d = await loadDraft(c);
  if (d.lines.some((l) => l.kind === 'voucher')) return c.redirect(withMsg('/desk/sales/voucher', 'A voucher can’t be used to buy another voucher.'));
  d.voucher = { code, cents: Math.min(v.balance_cents, draftTotal(d)) };
  await saveDraft(c, d);
  if (amountDue(d) === 0) return c.redirect('/desk/sales/voucher-finish');
  return c.redirect(withMsg('/desk/sales', `Voucher covers ${money(d.voucher.cents)}. Take the rest by cash or EFTPOS.`));
});
sales.get('/voucher-finish', async (c) => {
  const d = await loadDraft(c);
  if (!d.voucher || amountDue(d) !== 0) return c.redirect('/desk/sales');
  return render(c, 'Gift voucher', (
    <TabletShell homeHref="/desk/sales/leave" title="Pay with a gift voucher" right={right(c)}>
      <div class="tablet-center"><form method="post" action="/desk/sales/complete" class="stack" style="width:min(560px,100%)">
        <input type="hidden" name="method" value="voucher" />
        <h1>The voucher covers the whole sale</h1>
        <p>Voucher {d.voucher.code}: {money(d.voucher.cents)} will be used. Write "used" on the voucher and keep it in the tin.</p>
        <button class="btn btn-primary btn-big">Finish sale</button>
        <a class="btn-link center" href="/desk/sales">Back</a>
      </form></div>
    </TabletShell>
  ));
});

// Cash
sales.get('/cash', async (c) => {
  const d = await loadDraft(c);
  const due = amountDue(d);
  if (!d.lines.length) return c.redirect('/desk/sales');
  const given = toCents(c.req.query('given'));
  if (given != null && c.req.query('sure') !== '1' && unusualCash(due, given)) {
    return render(c, 'Cash', (
      <TabletShell homeHref="/desk/sales/leave" title="Cash" right={right(c)}>
        <div class="tablet-center"><div class="stack" style="width:min(560px,100%)">
          <h1 class="center">Did they give you {money(given)}?</h1>
          <div class="panel center"><span>To pay</span><div class="big-number">{money(due)}</div></div>
          <a class="btn btn-primary btn-big" href="/desk/sales/cash">No, type it again</a>
          <a class="btn btn-big" href={`/desk/sales/cash?given=${(given / 100).toFixed(2)}&sure=1`}>Yes, they gave {money(given)}</a>
        </div></div>
      </TabletShell>
    ));
  }
  if (given != null && given >= due) {
    return render(c, 'Cash', (
      <TabletShell homeHref="/desk/sales/leave" title="Cash" right={right(c)}>
        <div class="tablet-center"><form method="post" action="/desk/sales/complete" class="stack" style="width:min(560px,100%)">
          <input type="hidden" name="method" value="cash" /><input type="hidden" name="given" value={(given / 100).toFixed(2)} />
          {given === due ? <>
            <div class="panel center"><span>Exact amount</span><div style="font-size:64px;font-weight:600;line-height:1.1">No change</div><span class="muted">They gave {money(given)}</span></div>
            <p class="center">Put {money(given)} in the tin.</p>
            <button class="btn btn-primary btn-big">Done, money in the tin</button>
          </> : <>
            <div class="panel center"><span>Give change</span><div style="font-size:72px;font-weight:600;line-height:1.1">{money(given - due)}</div><span class="muted">They gave {money(given)} for {money(due)}</span></div>
            <p class="center">Put the {money(given)} in the tin and take out {money(given - due)} change.</p>
            <button class="btn btn-primary btn-big">Done, change given</button>
          </>}
          <a class="btn-link center" href="/desk/sales/cash">Wrong amount? Go back</a>
        </form></div>
      </TabletShell>
    ));
  }
  return render(c, 'Cash', (
    <TabletShell homeHref="/desk/sales/leave" title="Cash" right={right(c)}>
      <div class="tablet-center"><div class="stack" style="width:min(640px,100%)">
        <div class="panel center"><span>To pay</span><div style="font-size:64px;font-weight:600;line-height:1.1">{money(due)}</div></div>
        <h2>How much did they give you?</h2>
        {given != null ? <div class="notice notice-warn">That's less than {money(due)}.</div> : null}
        <div class="tender-row">
          {likelyTendered(due).map((v) => <a class="btn btn-big" href={`/desk/sales/cash?given=${(v / 100).toFixed(2)}`}>{v === due ? <span><small style="display:block">Exact money</small>{money(v)}</span> : money(v)}</a>)}
        </div>
        <form method="get" class="row other-given"><span class="grow"><MoneyInput name="given" label="Other amount" required /></span><button class="btn btn-primary" style="align-self:end">Next</button></form>
        <a class="btn-link center" href="/desk/sales">Back to the sale</a>
      </div></div>
    </TabletShell>
  ));
});

// EFTPOS — gated: the volunteer must confirm the terminal said APPROVED before the sale is recorded.
sales.get('/eftpos', async (c) => {
  const d = await loadDraft(c);
  const due = amountDue(d);
  if (!d.lines.length) return c.redirect('/desk/sales');
  const step = c.req.query('step') ?? '1';
  return render(c, 'EFTPOS', (
    <TabletShell homeHref="/desk/sales/leave" title="EFTPOS" right={right(c)}>
      <div class="tablet-center"><div class="stack" style="width:min(600px,100%)">
        <span class="eyebrow">Step {step} of 2</span>
        {step === '1' ? <>
          <h1>Type this amount into the card machine</h1>
          <div class="panel center"><div style="font-size:72px;font-weight:600;line-height:1.1">{money(due)}</div></div>
          <p>Hand the machine to the customer to tap their card.</p>
          <a class="btn btn-primary btn-big" href="/desk/sales/eftpos?step=2">Next</a>
          <a class="btn-link center" href="/desk/sales">Back to the sale</a>
        </> : <>
          <h1>Did the machine say APPROVED?</h1>
          <form method="post" action="/desk/sales/complete" class="stack">
            <input type="hidden" name="method" value="eftpos" />
            <button class="btn btn-primary btn-big">Yes, approved</button>
          </form>
          <a class="btn btn-big" href={withMsg('/desk/sales', 'Card declined. Nothing was recorded. Try again or take cash.')}>No, declined or cancelled</a>
        </>}
      </div></div>
    </TabletShell>
  ));
});

// Record the sale
sales.post('/complete', async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const db = c.env.DB;
  const device = c.get('device')!;
  // Sales are recorded by the shift: everyone on shift, not one person.
  const team = c.get('onShift').map((p) => p.name).join(', ') || null;
  const d = await loadDraft(c);
  if (!d.lines.length) return c.redirect('/desk/sales');
  const total = draftTotal(d);
  const due = amountDue(d);
  const payMethod = f.method === 'cash' ? 'cash' : f.method === 'eftpos' ? 'eftpos' : 'voucher';
  if (payMethod === 'voucher' && due !== 0) return c.redirect('/desk/sales');
  const given = payMethod === 'cash' ? toCents(f.given) : null;
  if (payMethod === 'cash' && (given == null || given < due)) return c.redirect('/desk/sales/cash');
  const method = d.voucher && payMethod !== 'voucher' ? 'mixed' : payMethod;

  // Re-check stock and status (another sale may have taken it)
  for (const l of d.lines) {
    if (!l.itemId) continue;
    const it = await db.prepare('SELECT status, qty, code FROM items WHERE id = ?').bind(l.itemId).first<any>();
    if (!it || it.status !== 'in_gallery' || (it.qty != null && it.qty < l.qty)) return c.redirect(withMsg('/desk/sales', `${l.description} is no longer available. Remove it and try again.`));
  }
  if (d.voucher) {
    const ok = await db.prepare('UPDATE vouchers SET balance_cents = balance_cents - ? WHERE code = ? AND balance_cents >= ?').bind(d.voucher.cents, d.voucher.code, d.voucher.cents).run();
    if (!ok.meta.changes) return c.redirect(withMsg('/desk/sales', 'The voucher balance changed. Please check it again.'));
  }

  const date = today(s.gallery.timezone);
  const r = await db.prepare('INSERT INTO sales (date, total_cents, method, cash_received_cents, change_cents, voucher_code, voucher_cents, eftpos_cents, person_id, on_shift, device_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)')
    .bind(date, total, method, given, given != null ? given - due : null, d.voucher?.code ?? null, d.voucher?.cents ?? 0, payMethod === 'eftpos' ? due : 0, team, device.id).run();
  const saleId = Number(r.meta.last_row_id);
  const newVouchers: string[] = [];
  for (const l of d.lines) {
    await db.prepare('INSERT INTO sale_lines (sale_id, item_id, description, price_cents, qty, red_dot, buyer_name, buyer_contact, collect_after, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(saleId, l.itemId, l.description, l.priceCents, l.qty, l.redDot ? 1 : 0, l.buyerName ?? null, l.buyerContact ?? null, l.collectAfter ?? null, l.kind).run();
    if (l.kind === 'workshop' && l.workshopId) {
      if (l.bookingId) await db.prepare('UPDATE workshop_bookings SET paid = 1, sale_id = ? WHERE id = ?').bind(saleId, l.bookingId).run();
      else if (l.attendee) {
        const contact = l.attendee.contact ?? null;
        const email = contact && contact.includes('@') ? contact : null;
        await db.prepare('INSERT INTO workshop_bookings (workshop_id, name, guardian, phone, email, member_id, paid, sale_id) VALUES (?, ?, ?, ?, ?, ?, 1, ?)')
          .bind(l.workshopId, l.attendee.name, l.attendee.guardian ?? null, email ? null : contact, email, l.attendee.memberId ?? null, saleId).run();
      }
    }
    if (l.kind === 'artwork' && l.itemId) await db.prepare('UPDATE items SET status = ? WHERE id = ?').bind(l.redDot ? 'reserved' : 'sold', l.itemId).run();
    if (l.kind === 'shop' && l.itemId) await db.prepare('UPDATE items SET qty = CASE WHEN qty IS NULL THEN NULL ELSE qty - ? END WHERE id = ?').bind(l.qty, l.itemId).run();
    if (l.kind === 'membership' && l.memberId) {
      const method = payMethod === 'voucher' ? 'voucher' : payMethod;
      const r = await recordPayment(db, s, l.memberId, { amount: l.priceCents, method, paidOn: date, saleId, by: null });
      const m = await getMember(db, l.memberId);
      if (m?.email) await sendTemplate(c.env, s, m.email, 'membership_paid', { name: m.name.split(' ')[0], amount: money(l.priceCents), member_no: m.member_no, until: prettyDate(r.to, true) });
    }
    if (l.kind === 'voucher') {
      for (let i = 0; i < l.qty; i++) {
        const code = await nextNumber(db, s, 'voucher');
        const expires = addDays(date, Math.round(s.money.voucher_months * 30.44));
        await db.prepare('INSERT INTO vouchers (code, value_cents, balance_cents, sold_sale_id, expires_on) VALUES (?, ?, ?, ?, ?)').bind(code, l.priceCents, l.priceCents, saleId, expires).run();
        newVouchers.push(code);
      }
    }
  }
  if (payMethod === 'cash') await addCash(db, { kind: 'sale', amount: due, ref: `sale ${saleId}`, personId: null, deviceId: device.id });
  await audit(db, { personId: null, deviceId: device.id, action: 'sale.create', entity: 'sale', entityId: saleId, after: { total, method, lines: d.lines.length, onShift: team } });
  await saveDraft(c, { lines: [], voucher: null });
  const redDots = d.lines.filter((l) => l.redDot).length;
  // Something still to do (red dot, voucher number, or a receipt that must be offered): one more screen.
  // Always one more step: would they like a receipt? (plus a red dot or voucher reminder if needed)
  return c.redirect(`/desk/sales/receipt/${saleId}`);
});

// ---------- Receipt (and any last job after a sale) ----------
async function saleForReceipt(c: C, id: number) {
  const db = c.env.DB;
  const sale = await db.prepare(`SELECT * FROM sales WHERE id = ? AND status = 'ok'`).bind(id).first<any>();
  if (!sale) return null;
  const lines = (await db.prepare('SELECT description, price_cents, qty, kind, red_dot FROM sale_lines WHERE sale_id = ? ORDER BY id').bind(id).all<any>()).results ?? [];
  const vouchers = (await db.prepare('SELECT code FROM vouchers WHERE sold_sale_id = ? ORDER BY code').bind(id).all<{ code: string }>()).results ?? [];
  return { sale, lines, vouchers };
}

sales.get('/receipt/:id', async (c) => {
  const s = c.get('settings');
  const x = await saleForReceipt(c, Number(c.req.param('id')));
  if (!x) return c.redirect('/desk');
  const { sale, lines, vouchers } = x;
  const r = receiptSettings(s);
  const must = sale.total_cents >= r.must_give_from_cents;
  const redDots = lines.filter((l: any) => l.red_dot).length;
  const text = receiptText(s, sale, lines);
  return render(c, 'Receipt', (
    <TabletShell title="Sale saved" right={right(c)}>
      <div class="tablet-center"><form method="post" class="stack" style="width:min(640px,100%)">
        <h1 class="sr-only">Sale saved</h1>
        {redDots ? <div class="notice notice-info">Put a red dot sticker on the label{redDots > 1 ? 's' : ''}. The artwork stays on the wall until the buyer collects it. It's listed under Collections.</div> : null}
        {vouchers.length ? <div class="notice notice-ok">Write this number on the voucher card: <b style="font-size:24px">{vouchers.map((v) => v.code).join(', ')}</b></div> : null}
        <Flash msg={msg(c)} kind="warn" />
        <fieldset class="stack" style="border:0;padding:0;margin:0">
          <legend style="font-size:24px;font-weight:600;margin-bottom:6px">Would they like a receipt?</legend>
          {must ? <p style="margin-bottom:8px">Sales of {money(r.must_give_from_cents)} or more must be offered one.</p> : null}
          <div class="choices" style="grid-template-columns:repeat(2,minmax(0,1fr))">
            <label class="choice"><input type="radio" name="how" value="email" /><span>Yes, by email</span></label>
            <label class="choice"><input type="radio" name="how" value="paper" /><span>Yes, on paper</span></label>
          </div>
        </fieldset>
        <label class="field show-if-how-email">Their email address<input type="email" name="email" autocomplete="off" inputmode="email" /></label>
        <p class="small muted show-if-how-email">Only used to send this receipt.</p>
        <div class="show-if-how-paper stack">
          <p>Write this in the receipt book. Give them the top copy and leave the carbon copy in the book.</p>
          <pre class="receipt-preview">{text.rows.join('\n')}</pre>
        </div>
        <button class="btn btn-primary btn-big show-if-how-chosen">{'Done'}</button>
        <button class="btn btn-big hide-if-how-chosen" name="how" value="none" formnovalidate>No receipt</button>
      </form></div>
    </TabletShell>
  ));
});

sales.post('/receipt/:id', async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const id = Number(c.req.param('id'));
  const x = await saleForReceipt(c, id);
  if (!x) return c.redirect('/desk');
  const how = f.how === 'email' ? 'email' : f.how === 'paper' ? 'paper' : 'none';
  if (how === 'none' && f.how !== 'none') return c.redirect(`/desk/sales/receipt/${id}`);
  if (how === 'email') {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email ?? '')) return c.redirect(withMsg(`/desk/sales/receipt/${id}`, 'Check the email address.'));
    const t = receiptText(s, x.sale, x.lines);
    await sendEmail(c.env, s, f.email, t.title, t.rows.join('\n'));
  }
  await c.env.DB.prepare('UPDATE sales SET receipt = ? WHERE id = ?').bind(how, id).run();
  return c.redirect('/desk');
});
