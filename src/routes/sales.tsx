/** @jsxImportSource hono/jsx */
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../env';
import { render, form, msg, withMsg } from '../lib/page';
import { TabletShell, Flash, Done, MoneyInput, Pill } from '../views/ui';
import { requireDevice } from '../lib/auth';
import { toCents, money, likelyTendered } from '../lib/money';
import { addCash } from '../lib/cash';
import { audit } from '../lib/audit';
import { nextNumber } from '../lib/numbers';
import { today, addDays } from '../lib/time';
import { tipHidden } from './auth';
import { Tip } from '../views/ui';

export const sales = new Hono<AppEnv>();
sales.use('*', requireDevice);

type C = Context<AppEnv>;

export type Line = {
  key: string;
  itemId: number | null;
  kind: 'artwork' | 'shop' | 'voucher' | 'custom';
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
  return Array.isArray(v) ? { lines: v, voucher: null } : { lines: v.lines ?? [], voucher: v.voucher ?? null };
}
async function saveDraft(c: C, d: Draft) {
  await c.env.DB.prepare(`INSERT INTO sale_drafts (device_id, lines, updated_at) VALUES (?, ?, datetime('now'))
    ON CONFLICT(device_id) DO UPDATE SET lines = excluded.lines, updated_at = excluded.updated_at`).bind(c.get('device')!.id, JSON.stringify(d)).run();
}

const right = (c: C) => {
  const p = c.get('deskPerson');
  return p ? <>On shift: <b style="font-weight:600">{p.name.split(' ')[0]}</b></> : <>Nobody signed in</>;
};

// ---------- Sales screen ----------
sales.get('/', async (c) => {
  const db = c.env.DB;
  const d = await loadDraft(c);
  const tiles = (await db.prepare(`SELECT id, code, title, price_cents, kind, qty FROM items WHERE quick_tile = 1 AND status = 'in_gallery' AND (qty IS NULL OR qty > 0) ORDER BY title LIMIT 12`).all<any>()).results ?? [];
  const total = draftTotal(d);
  const due = amountDue(d);
  const editing = c.req.query('line');
  return render(c, 'Sales', (
    <TabletShell title="Sales" right={right(c)}>
      <div class="tablet-body">
        <main class="tablet-main">
          <form method="post" action="/desk/sales/code" class="row">
            <label class="field grow">Item number<input name="code" placeholder="e.g. RM-0042" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck={false} inputmode="text" /></label>
            <button class="btn btn-primary" style="align-self:end">Add</button>
          </form>
          <Flash msg={msg(c)} kind="warn" />
          <span class="eyebrow" style="color:var(--olive)">Quick items</span>
          <div class="grid3">
            {tiles.map((t: any) => (
              <form method="post" action="/desk/sales/add"><input type="hidden" name="item" value={t.id} />
                <button class="big-tile outline-red" style="width:100%;min-height:96px;cursor:pointer;text-align:left"><b>{t.title}</b><small>{money(t.price_cents)}{t.qty != null ? ` · ${t.qty} left` : ''}</small></button>
              </form>
            ))}
            <a class="big-tile" href="/desk/sales/other" style="min-height:96px"><b>Other amount</b><small>Workshop, donation, anything else</small></a>
            <a class="big-tile mustard" href="/desk/sales/voucher-sell" style="min-height:96px"><b>Sell a gift voucher</b><small>Choose the value</small></a>
          </div>
          <Tip id="sales-start" title="Type the number on the label" text="Every artwork has an item number on the back, like RM-0042. Type it in and tap Add. Small shop items have quick buttons." hidden={tipHidden(c, 'sales-start')} back="/desk/sales" />
        </main>
        <aside class="tablet-aside">
          <h2 style="font-weight:600">This sale</h2>
          {d.lines.length === 0 ? <p class="muted">Nothing added yet.</p> : null}
          {d.lines.map((l) => (
            <div class="card stack" style="padding:10px 12px">
              <div class="row" style="justify-content:space-between">
                <span class="grow"><b>{l.description}</b>{l.qty > 1 ? <> × {l.qty}</> : null}{l.redDot ? <> <Pill color="red">● Red dot</Pill></> : null}</span>
                <b>{money(l.priceCents * l.qty)}</b>
              </div>
              <div class="row" style="gap:6px">
                {l.kind === 'shop' ? <>
                  <form method="post" action={`/desk/sales/qty/${l.key}`}><input type="hidden" name="d" value="-1" /><button class="btn btn-sm" aria-label="One fewer">−</button></form>
                  <form method="post" action={`/desk/sales/qty/${l.key}`}><input type="hidden" name="d" value="1" /><button class="btn btn-sm" aria-label="One more">+</button></form>
                </> : null}
                {l.kind === 'artwork' ? <a class="btn btn-sm" href={`/desk/sales?line=${l.key}`}>{l.redDot ? 'Edit red dot' : 'Buyer collects later?'}</a> : null}
                <form method="post" action={`/desk/sales/remove/${l.key}`}><button class="btn btn-sm btn-danger">Remove</button></form>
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
          {d.voucher ? <div class="row" style="justify-content:space-between"><span>Voucher {d.voucher.code}</span><b>−{money(d.voucher.cents)}</b></div> : null}
          <div class="grow" />
          <div class="row" style="justify-content:space-between;font-size:24px"><span>{d.voucher ? 'Still to pay' : 'Total'}</span><b>{money(due)}</b></div>
          {d.lines.length ? <>
            <div class="grid2">
              <a class="btn btn-primary btn-big" href="/desk/sales/cash">Cash</a>
              <a class="btn btn-olive btn-big" href="/desk/sales/eftpos">EFTPOS</a>
            </div>
            {!d.voucher ? <a class="btn" href="/desk/sales/voucher">Pay with a gift voucher</a> : null}
            <form method="post" action="/desk/sales/clear"><button class="btn-link">Start again</button></form>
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
  if (item.status !== 'in_gallery') return `${item.code} is already ${item.status === 'reserved' ? 'reserved (red dot)' : item.status}.`;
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
  }
  return c.redirect('/desk/sales');
});

sales.post('/remove/:key', async (c) => {
  const d = await loadDraft(c);
  d.lines = d.lines.filter((x) => x.key !== c.req.param('key'));
  if (!d.lines.length) d.voucher = null;
  await saveDraft(c, d);
  return c.redirect('/desk/sales');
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
  return c.redirect('/desk/sales');
});

// Other amount
sales.get('/other', (c) => render(c, 'Other amount', (
  <TabletShell title="Other amount" right={right(c)}>
    <div class="tablet-center"><form method="post" class="stack" style="width:min(560px,100%)">
      <h1>What is it for?</h1>
      <label class="field">Description<input name="description" required placeholder="e.g. Watercolour workshop, donation" /></label>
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

// Sell a gift voucher
sales.get('/voucher-sell', (c) => render(c, 'Sell a gift voucher', (
  <TabletShell title="Sell a gift voucher" right={right(c)}>
    <div class="tablet-center"><form method="post" class="stack" style="width:min(560px,100%)">
      <h1>Voucher value</h1>
      <div class="choices" style="grid-template-columns:repeat(4,minmax(0,1fr))">
        {[2500, 5000, 10000].map((v) => <label class="choice"><input type="radio" name="preset" value={String(v / 100)} /><span>{money(v)}</span></label>)}
        <label class="choice"><input type="radio" name="preset" value="" checked /><span>Other</span></label>
      </div>
      <MoneyInput name="amount" label="Other value" />
      <p class="small muted">The voucher number is given when the sale is paid. It is valid for {c.get('settings').money.voucher_months} months.</p>
      <button class="btn btn-primary btn-big">Add to sale</button>
      <a class="btn-link center" href="/desk/sales">Cancel</a>
    </form></div>
  </TabletShell>
)));
sales.post('/voucher-sell', async (c) => {
  const f = await form(c);
  const cents = toCents(f.preset || f.amount);
  if (!cents || cents <= 0) return c.redirect('/desk/sales/voucher-sell');
  const d = await loadDraft(c);
  d.lines.push({ key: newKey(), itemId: null, kind: 'voucher', description: `Gift voucher ${money(cents)}`, priceCents: cents, qty: 1 });
  await saveDraft(c, d);
  return c.redirect('/desk/sales');
});

// Pay with a voucher
sales.get('/voucher', (c) => render(c, 'Gift voucher', (
  <TabletShell title="Pay with a gift voucher" right={right(c)}>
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
    <TabletShell title="Pay with a gift voucher" right={right(c)}>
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
  if (given != null && given >= due) {
    return render(c, 'Cash', (
      <TabletShell title="Cash" right={right(c)}>
        <div class="tablet-center"><form method="post" action="/desk/sales/complete" class="stack" style="width:min(560px,100%)">
          <input type="hidden" name="method" value="cash" /><input type="hidden" name="given" value={(given / 100).toFixed(2)} />
          <div class="panel center"><span>Give change</span><div style="font-size:72px;font-weight:600;line-height:1.1">{money(given - due)}</div><small class="muted">They gave {money(given)} for {money(due)}</small></div>
          <p class="center">Put {money(given)} in the tin, then give the change.</p>
          <button class="btn btn-primary btn-big">Done — change given</button>
          <a class="btn-link center" href="/desk/sales/cash">Wrong amount? Go back</a>
        </form></div>
      </TabletShell>
    ));
  }
  return render(c, 'Cash', (
    <TabletShell title="Cash" right={right(c)}>
      <div class="tablet-center"><div class="stack" style="width:min(640px,100%)">
        <div class="panel center"><span>To pay</span><div style="font-size:64px;font-weight:600;line-height:1.1">{money(due)}</div></div>
        <h2>How much did they give you?</h2>
        {given != null ? <div class="notice notice-warn">That's less than {money(due)}.</div> : null}
        <div class="grid3">
          {likelyTendered(due).map((v) => <a class="btn btn-big" href={`/desk/sales/cash?given=${(v / 100).toFixed(2)}`}>{money(v)}</a>)}
        </div>
        <form method="get" class="row"><span class="grow"><MoneyInput name="given" label="Other amount" /></span><button class="btn btn-primary" style="align-self:end">Next</button></form>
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
    <TabletShell title="EFTPOS" right={right(c)}>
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
          <a class="btn btn-big" href={withMsg('/desk/sales', 'Card declined — nothing was recorded. Try again or take cash.')}>No — declined or cancelled</a>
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
  const person = c.get('deskPerson');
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
    if (!it || it.status !== 'in_gallery' || (it.qty != null && it.qty < l.qty)) return c.redirect(withMsg('/desk/sales', `${l.description} is no longer available — remove it and try again.`));
  }
  if (d.voucher) {
    const ok = await db.prepare('UPDATE vouchers SET balance_cents = balance_cents - ? WHERE code = ? AND balance_cents >= ?').bind(d.voucher.cents, d.voucher.code, d.voucher.cents).run();
    if (!ok.meta.changes) return c.redirect(withMsg('/desk/sales', 'The voucher balance changed — please check it again.'));
  }

  const date = today(s.gallery.timezone);
  const r = await db.prepare('INSERT INTO sales (date, total_cents, method, cash_received_cents, change_cents, voucher_code, voucher_cents, eftpos_cents, person_id, device_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(date, total, method, given, given != null ? given - due : null, d.voucher?.code ?? null, d.voucher?.cents ?? 0, payMethod === 'eftpos' ? due : 0, person?.id ?? null, device.id).run();
  const saleId = Number(r.meta.last_row_id);
  const newVouchers: string[] = [];
  for (const l of d.lines) {
    await db.prepare('INSERT INTO sale_lines (sale_id, item_id, description, price_cents, qty, red_dot, buyer_name, buyer_contact, collect_after) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(saleId, l.itemId, l.description, l.priceCents, l.qty, l.redDot ? 1 : 0, l.buyerName ?? null, l.buyerContact ?? null, l.collectAfter ?? null).run();
    if (l.kind === 'artwork' && l.itemId) await db.prepare('UPDATE items SET status = ? WHERE id = ?').bind(l.redDot ? 'reserved' : 'sold', l.itemId).run();
    if (l.kind === 'shop' && l.itemId) await db.prepare('UPDATE items SET qty = CASE WHEN qty IS NULL THEN NULL ELSE qty - ? END WHERE id = ?').bind(l.qty, l.itemId).run();
    if (l.kind === 'voucher') {
      for (let i = 0; i < l.qty; i++) {
        const code = await nextNumber(db, s, 'voucher');
        const expires = addDays(date, Math.round(s.money.voucher_months * 30.44));
        await db.prepare('INSERT INTO vouchers (code, value_cents, balance_cents, sold_sale_id, expires_on) VALUES (?, ?, ?, ?, ?)').bind(code, l.priceCents, l.priceCents, saleId, expires).run();
        newVouchers.push(code);
      }
    }
  }
  if (payMethod === 'cash') await addCash(db, { kind: 'sale', amount: due, ref: `sale ${saleId}`, personId: person?.id, deviceId: device.id });
  await audit(db, { personId: person?.id, deviceId: device.id, action: 'sale.create', entity: 'sale', entityId: saleId, after: { total, method, lines: d.lines.length } });
  await saveDraft(c, { lines: [], voucher: null });
  const redDots = d.lines.filter((l) => l.redDot).length;
  return render(c, 'Sale saved', (
    <TabletShell title="Sales" right={right(c)}>
      <Done title="Sale saved" text={payMethod === 'cash' && given != null ? `Change given: ${money(given - due)}` : 'Thank you!'}>
        {redDots ? <div class="notice notice-info">Put a red dot sticker on the label{redDots > 1 ? 's' : ''}. The artwork stays on the wall until the buyer collects it — it's listed under Collections.</div> : null}
        {newVouchers.length ? <div class="notice notice-ok">Write this number on the voucher card: <b style="font-size:24px">{newVouchers.join(', ')}</b></div> : null}
        <a class="btn btn-primary btn-big" href="/desk/sales">New sale</a>
        <a class="btn btn-big" href="/desk">Desk home</a>
      </Done>
    </TabletShell>
  ));
});
