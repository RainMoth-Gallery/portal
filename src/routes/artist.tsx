/** @jsxImportSource hono/jsx */
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../env';
import { rememberArea } from './phone';
import { render, form, msg, withMsg } from '../lib/page';
import { PhoneShell, Flash, Pill } from '../views/ui';
import { requireSignIn, requirePerm } from '../lib/auth';
import { money, toCents, artistShare } from '../lib/money';
import { prettyDate, prettyStamp } from '../lib/time';
import { encryptJson } from '../lib/crypto';
import { audit } from '../lib/audit';
import { sendEmail, recipientsFor } from '../lib/email';
import { commissionFor } from '../lib/membership';

export const artist = new Hono<AppEnv>();
artist.use('*', requireSignIn, requirePerm('artist.self'));

type C = Context<AppEnv>;
const me = (c: C) => c.get('person')!;
const STATUS: Record<string, [string, 'olive' | 'red' | 'mustard' | 'grey' | 'cream']> = {
  in_gallery: ['In the gallery', 'olive'], reserved: ['Sold, awaiting collection', 'red'], sold: ['Sold', 'red'], returned: ['Returned to you', 'grey'], returning: ['Ready for you to collect', 'mustard'], expected: ['Expected: bring it in', 'mustard'],
};

artist.get('/', async (c) => {
  const db = c.env.DB;
  rememberArea(c, 'artist');
  const items = (await db.prepare(`SELECT * FROM items WHERE artist_id = ? ORDER BY CASE status WHEN 'expected' THEN 0 WHEN 'in_gallery' THEN 1 WHEN 'reserved' THEN 2 ELSE 3 END, created_at DESC`).bind(me(c).id).all<any>()).results ?? [];
  const bank = await db.prepare('SELECT last4, verified_at FROM artist_bank WHERE person_id = ?').bind(me(c).id).first<any>();
  const owed = (await db.prepare(`SELECT COALESCE(SUM(ROUND(l.price_cents * l.qty * (100 - COALESCE(i.commission_pct,0)) / 100.0)), 0) AS n FROM sale_lines l JOIN sales s ON s.id = l.sale_id JOIN items i ON i.id = l.item_id
     WHERE i.artist_id = ? AND s.status = 'ok' AND NOT EXISTS (SELECT 1 FROM payouts p, json_each(p.sale_line_ids) j WHERE j.value = l.id)`).bind(me(c).id).first<{ n: number }>())?.n ?? 0;
  const rate = await commissionFor(db, c.get('settings'), me(c).id);
  const st = c.get('settings');
  return render(c, 'My artwork', (
    <PhoneShell label="Artists" area="artist">
      <div class="row" style="justify-content:space-between">
        <h1>My artwork</h1>
        <form method="post" action="/sign-out"><button class="btn btn-sm">Sign out</button></form>
      </div>
      <Flash msg={msg(c)} />
      <div class="grid2">
        <div class="stat"><small>Waiting to be paid</small><div class="big-number" style="font-size:1.75rem">{money(Math.round(owed))}</div></div>
        <div class="stat"><small>In the gallery</small><div class="big-number" style="font-size:1.75rem">{items.filter((i: any) => i.status === 'in_gallery').length}</div></div>
      </div>
      {!bank ? <a class="notice notice-warn" href="/artist/payment">Add your bank details so we can pay you →</a> : null}
      <a class={`notice ${rate.member ? 'notice-ok' : 'notice-info'}`} href="/membership">{rate.member ? `You're a member, so gallery commission on new work is ${st.money.default_commission_pct}%.` : `Members pay ${st.money.default_commission_pct}% commission instead of ${st.money.non_member_commission_pct}%. Join or renew →`}</a>
      {items.map((i: any) => (
        <div class="card stack" style="gap:4px">
          <div class="row" style="justify-content:space-between"><b>{i.title}</b><span>{money(i.price_cents)}</span></div>
          <small class="muted">{i.status === 'expected' ? 'Number given at drop-off' : i.code}{i.medium ? ` · ${i.medium}` : ''}</small>
          <div><Pill color={STATUS[i.status]?.[1] ?? 'cream'}>{STATUS[i.status]?.[0] ?? i.status}</Pill></div>
          {i.status === 'in_gallery' || i.status === 'reserved' || i.status === 'sold' ? <small>You receive {money(artistShare(i.price_cents ?? 0, i.commission_pct ?? 0))} after {i.commission_pct ?? 0}% commission</small> : null}
        </div>
      ))}
      <div class="grid2"><a class="btn" href="/artist/statements">Statements</a><a class="btn" href="/artist/pre-register">Tell us what you're bringing</a></div>
      <div class="grid2"><a class="btn" href="/artist/payment">Payment details</a><a class="btn" href="/artist/profile">My details</a></div>
      <div class="grid2"><a class="btn" href="/membership">Membership</a><a class="btn" href="/settings">My email settings</a></div>
      <a class="btn" href="/home-screen">Put Rain Moth on my home screen</a>
    </PhoneShell>
  ));
});

artist.get('/statements', async (c) => {
  const db = c.env.DB;
  const tz = c.get('settings').gallery.timezone;
  const sold = (await db.prepare(`SELECT l.id, l.description, l.price_cents, l.qty, i.commission_pct, s.date,
      (SELECT p.paid_at FROM payouts p, json_each(p.sale_line_ids) j WHERE j.value = l.id LIMIT 1) AS paid_at
     FROM sale_lines l JOIN sales s ON s.id = l.sale_id JOIN items i ON i.id = l.item_id WHERE i.artist_id = ? AND s.status = 'ok' ORDER BY s.date DESC`).bind(me(c).id).all<any>()).results ?? [];
  const payouts = (await db.prepare('SELECT * FROM payouts WHERE artist_id = ? ORDER BY paid_at DESC').bind(me(c).id).all<any>()).results ?? [];
  return render(c, 'Statements', (
    <PhoneShell label="Artists" back="/artist">
      <h1>Statements</h1>
      <h2>Sold</h2>
      {sold.length === 0 ? <p class="muted">Nothing sold yet.</p> : sold.map((x: any) => (
        <div class="card"><div class="row" style="justify-content:space-between"><b>{x.description}</b><span>{money(artistShare(x.price_cents * x.qty, x.commission_pct ?? 0))}</span></div>
          <small class="muted">Sold {prettyDate(x.date)} for {money(x.price_cents * x.qty)} · {x.paid_at ? `paid ${prettyStamp(x.paid_at, tz)}` : 'not paid yet'}</small></div>
      ))}
      <h2>Payments</h2>
      {payouts.length === 0 ? <p class="muted">No payments yet.</p> : payouts.map((p: any) => <div class="row card" style="justify-content:space-between"><span>{prettyStamp(p.paid_at, tz)}</span><b>{money(p.amount_cents)}</b></div>)}
    </PhoneShell>
  ));
});

artist.get('/payment', async (c) => {
  const bank = await c.env.DB.prepare('SELECT account_name, last4, abn, verified_at, changed_at FROM artist_bank WHERE person_id = ?').bind(me(c).id).first<any>();
  return render(c, 'Payment details', (
    <PhoneShell label="Artists" back="/artist">
      <h1>Payment details</h1>
      <Flash msg={msg(c)} kind="warn" />
      {bank ? (
        <div class="panel stack">
          <span>{bank.account_name}</span>
          <b>Account ending ••{bank.last4}</b>
          {bank.abn ? <small>ABN {bank.abn}</small> : <small>No ABN. We may need you to fill in a “statement by a supplier” form.</small>}
          <small>{bank.verified_at ? 'Checked by the treasurer' : 'Waiting for the treasurer to check'}</small>
        </div>
      ) : null}
      <p class="small muted">For your security, full account numbers are never shown again, not even to you. If you change them, the treasurer is told and checks with you before the next payment.</p>
      <form method="post" class="stack">
        <label class="field">Account name<input name="account_name" required autocomplete="off" autocorrect="off" /></label>
        <label class="field">BSB<input name="bsb" inputmode="numeric" pattern="\d{3}-?\d{3}" required autocomplete="off" placeholder="000-000" /></label>
        <label class="field">Account number<input name="account" inputmode="numeric" pattern="\d{5,10}" required autocomplete="off" /></label>
        <label class="field">ABN (optional)<input name="abn" inputmode="numeric" autocomplete="off" /></label>
        <button class="btn btn-primary btn-big">{bank ? 'Replace bank details' : 'Save bank details'}</button>
      </form>
    </PhoneShell>
  ));
});

artist.post('/payment', async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const bsb = f.bsb.replace(/\D/g, '');
  const account = f.account.replace(/\D/g, '');
  if (bsb.length !== 6 || account.length < 5 || account.length > 10) return c.redirect(withMsg('/artist/payment', 'Please check the BSB (6 digits) and account number.'));
  if (!c.env.BANK_ENC_KEY) return c.redirect(withMsg('/artist/payment', 'Bank details can’t be saved yet because the portal isn’t fully set up. Please tell the treasurer.'));
  const enc = await encryptJson(c.env.BANK_ENC_KEY, { bsb, account });
  await c.env.DB.prepare(`INSERT INTO artist_bank (person_id, account_name, enc_details, last4, abn, changed_at, verified_at, verified_by) VALUES (?, ?, ?, ?, ?, datetime('now'), NULL, NULL)
    ON CONFLICT(person_id) DO UPDATE SET account_name = excluded.account_name, enc_details = excluded.enc_details, last4 = excluded.last4, abn = excluded.abn, changed_at = excluded.changed_at, verified_at = NULL, verified_by = NULL`)
    .bind(me(c).id, f.account_name, enc, account.slice(-4), f.abn.replace(/\D/g, '') || null).run();
  await audit(c.env.DB, { personId: me(c).id, action: 'bank.change', entity: 'artist', entityId: me(c).id });
  await sendEmail(c.env, s, await recipientsFor(c.env.DB, ['treasurer']), `Bank details changed: ${me(c).name}`, `${me(c).name} has changed their bank details (account ending ${account.slice(-4)}). Please confirm with them by phone before the next payment, then mark them checked in the portal.`);
  if (me(c).email) await sendEmail(c.env, s, me(c).email!, 'Your bank details were changed', `Hi ${me(c).name},\n\nYour bank details for Rain Moth Gallery were just changed (account ending ${account.slice(-4)}). If this wasn't you, please contact the gallery straight away.`);
  return c.redirect(withMsg('/artist', 'Bank details saved. The treasurer will check them with you.'));
});

artist.get('/profile', (c) => {
  const p = me(c);
  return render(c, 'My details', (
    <PhoneShell label="Artists" back="/artist">
      <h1>My details</h1>
      <Flash msg={msg(c)} />
      <form method="post" class="stack">
        <label class="field">Name<input name="name" value={p.name} required /></label>
        <label class="field">Phone<input name="phone" value={p.phone ?? ''} inputmode="tel" /></label>
        <p class="small muted">To change your email address, ask the gallery.</p>
        <button class="btn btn-primary btn-big">Save</button>
      </form>
    </PhoneShell>
  ));
});
artist.post('/profile', async (c) => {
  const f = await form(c);
  if (!f.name) return c.redirect('/artist/profile');
  await c.env.DB.prepare('UPDATE people SET name = ?, phone = ? WHERE id = ?').bind(f.name, f.phone || null, me(c).id).run();
  return c.redirect(withMsg('/artist/profile', 'Saved.'));
});

artist.get('/pre-register', async (c) => {
  const s = c.get('settings');
  const rate = await commissionFor(c.env.DB, s, me(c).id);
  const expected = (await c.env.DB.prepare(`SELECT id, title, price_cents FROM items WHERE artist_id = ? AND status = 'expected' ORDER BY id`).bind(me(c).id).all<any>()).results ?? [];
  return render(c, "What you're bringing", (
    <PhoneShell label="Artists" back="/artist">
      <h1>Tell us what you're bringing</h1>
      <p class="muted">List each piece before drop-off. It makes drop-off much quicker: the committee just checks each one and gives it a number.</p>
      <Flash msg={msg(c)} />
      {expected.map((i: any) => (
        <div class="row card"><span class="grow"><b>{i.title}</b><br /><small>{money(i.price_cents)}</small></span><form method="post" action={`/artist/pre-register/${i.id}/delete`}><button class="btn btn-sm btn-danger" data-confirm={`Remove ${i.title}?`} data-confirm-text="It comes off your list of what you're bringing." data-confirm-yes="Yes, remove it">Remove</button></form></div>
      ))}
      <form method="post" class="stack">
        <label class="field">Title<input name="title" required /></label>
        <label class="field">Medium<input name="medium" placeholder="e.g. Oil on canvas" /></label>
        <label class="field">Sale price<input name="price" inputmode="decimal" required /></label>
        <label class="field">Size and framing<input name="notes" /></label>
        <p class="small muted">Gallery commission is {rate.pct}%{rate.member ? ' (member rate)' : `. Members pay ${s.money.default_commission_pct}%`}. It's set when the work is dropped off.</p>
        <button class="btn btn-primary btn-big">Add this piece</button>
      </form>
    </PhoneShell>
  ));
});
artist.post('/pre-register', async (c) => {
  const s = c.get('settings');
  const f = await form(c);
  const price = toCents(f.price);
  if (!f.title || price == null) return c.redirect(withMsg('/artist/pre-register', 'Please give a title and price.'));
  await c.env.DB.prepare(`INSERT INTO items (code, kind, title, artist_id, medium, price_cents, commission_pct, notes, status) VALUES (?, 'artwork', ?, ?, ?, ?, ?, ?, 'expected')`)
    .bind(`PRE-${crypto.randomUUID()}`, f.title, me(c).id, f.medium || null, price, s.money.default_commission_pct, f.notes || null).run();
  return c.redirect(withMsg('/artist/pre-register', 'Added.'));
});
artist.post('/pre-register/:id/delete', async (c) => {
  await c.env.DB.prepare(`DELETE FROM items WHERE id = ? AND artist_id = ? AND status = 'expected'`).bind(Number(c.req.param('id')), me(c).id).run();
  return c.redirect(withMsg('/artist/pre-register', 'Removed.'));
});
