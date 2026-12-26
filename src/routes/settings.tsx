/** @jsxImportSource hono/jsx */
import { Hono, type Context } from 'hono';
import type { Child } from 'hono/jsx';
import type { AppEnv } from '../env';
import { render, msg, withMsg } from '../lib/page';
import { CommitteeShell, Flash, Pill, type CommitteeSection } from '../views/ui';
import { requireSignIn, requirePerm, can, canEditRoles } from '../lib/auth';
import { saveSetting } from '../lib/settings';
import { DEFAULTS, shiftMax, type Settings, type ShiftDef } from '../lib/defaults';
import { toCents, money } from '../lib/money';
import { formatCode, nextNumber } from '../lib/numbers';
import { prettyDate, prettyTime, prettyStamp, today } from '../lib/time';
import { audit } from '../lib/audit';
import { googleConfigured, mirrorToSheets, listGuideDocs, folderIdFrom, driveRoot } from '../lib/google';
import { textToHtml } from '../lib/sanitize';
import { sendTemplate, sendEmail, recipientsFor } from '../lib/email';
import { safeUploadType } from '../lib/uploads';
import { checkConnection, websiteConnected, WebsiteError } from '../lib/github';
import { getState, setState, hoursForWebsite, syncHours, type ClosureRow } from '../lib/website';

export const settingsRoutes = new Hono<AppEnv>();
settingsRoutes.use('*', requireSignIn, requirePerm('committee.view'));

type C = Context<AppEnv>;
type Body = Record<string, string | File | (string | File)[]>;

const SECTIONS: [string, string][] = [
  ['gallery', 'Gallery details'], ['hours', 'Opening hours and shifts'], ['closures', 'Closures'], ['roster', 'Roster rules'],
  ['money', 'Money'], ['receipts', 'Receipts'], ['membership', 'Membership'], ['item_numbers', 'Item numbers'], ['shop', 'Shop items'], ['visitors', 'Visitor categories'],
  ['checklists', 'Opening and closing checklists'], ['guides', 'Guides'], ['induction', 'Induction steps'], ['workshops', 'Workshops'],
  ['emails', 'Email wording'], ['alerts', 'Who gets alerts'], ['roles', 'Roles and permissions'], ['privacy', 'Privacy and keeping data'],
  ['google', 'Google Drive and Sheets'], ['website', 'Website'], ['history', 'Change history'],
];
/** The Settings menu, in groups. Day-to-day pages (shop items, workshops, change history) live under other menu items instead. */
const GROUPS: [string, string[]][] = [
  ['Gallery', ['gallery', 'hours', 'roster', 'visitors']],
  ['Money and membership', ['money', 'receipts', 'membership', 'item_numbers']],
  ['Shift routines', ['checklists', 'induction', 'guides']],
  ['People and access', ['roles', 'alerts', 'privacy', 'emails']],
  ['Connections', ['google', 'website']],
];
/** Settings pages shown under another menu item, with that item's tabs. */
const ELSEWHERE: Record<string, { active: CommitteeSection; tab: string }> = {
  shop: { active: 'Artists and stock', tab: 'Shop items' },
  workshops: { active: 'Roster', tab: 'Workshops' },
  history: { active: 'Records', tab: 'Change history' },
};

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ALL_PERMS: [string, string][] = [
  ['roster.self', 'Pick up and swap own shifts'], ['messages', 'Messages'], ['guides', 'Read guides'],
  ['committee.view', 'See committee pages'], ['committee.edit', 'Edit committee items'], ['roster.manage', 'Manage the roster and closures'],
  ['people.manage', 'Add and remove people, tablets'], ['stock.manage', 'Artist drop-off (tablet PIN)'], ['sales.fix', 'Fix a sale (tablet PIN)'],
  ['applications', 'Artist applications'], ['registers', 'Registers (WWCC, keys)'], ['settings.edit', 'Change settings'],
  ['reports.manage', 'Update maintenance status'], ['incidents.view', 'Read incident reports'], ['child_safety.view', 'Read child safety concerns'],
  ['money.view', 'See money'], ['money.edit', 'Money settings, payouts, adjustments'], ['banking', 'Take cash for banking (tablet PIN)'],
  ['bank.details', 'Verify artist bank details'], ['website.edit', 'Send website changes for approval'], ['website.publish', 'Put website changes live and approve them'], ['artist.self', 'Artist portal'],
  ['roles.edit', 'Change roles and permissions'],
];

const str = (b: Body, k: string) => (typeof b[k] === 'string' ? (b[k] as string).trim() : '');
const num = (b: Body, k: string, d: number) => {
  const n = Number(str(b, k));
  return Number.isFinite(n) && str(b, k) !== '' ? n : d;
};
const lines = (b: Body, k: string) => str(b, k).split('\n').map((x) => x.trim()).filter(Boolean);
const list = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean);

function sectionPerm(section: string): string {
  return section === 'money' || section === 'receipts' ? 'money.edit' : section === 'roles' ? 'roles.edit' : section === 'closures' ? 'roster.manage' : 'settings.edit';
}

const Shell = ({ c, section, title, intro, children, save = true }: { c: C; section: string; title: string; intro?: string; children?: Child; save?: boolean }) => {
  const editable = section === 'roles' ? !!c.get('rolesEditable') : can(c, sectionPerm(section));
  const body = (
    <>
      {intro ? <p class="muted">{intro}</p> : null}
      <Flash msg={msg(c)} />
      {!editable ? <div class="notice notice-info">You can see this but not change it.</div> : null}
      {save ? (
        <form method="post" enctype="multipart/form-data" class="stack">
          <fieldset disabled={!editable} style="border:0;padding:0;margin:0" class="stack">{children}</fieldset>
          {editable ? <div><button class="btn btn-primary">Save changes</button></div> : null}
        </form>
      ) : children}
    </>
  );
  const away = ELSEWHERE[section];
  if (away) return <CommitteeShell active={away.active} tab={away.tab}><h1>{title}</h1>{body}</CommitteeShell>;
  const name = (k: string) => SECTIONS.find(([x]) => x === k)?.[1] ?? k;
  return (
    <CommitteeShell active="Settings">
      <h1>Settings</h1>
      <div class="cols" style="align-items:flex-start">
        <nav class="settings-nav" aria-label="Settings sections" style="flex:0 1 260px">
          {GROUPS.map(([g, keys]) => (
            <>
              <p class="group">{g}</p>
              {keys.map((k) => ((k === 'money' && !can(c, 'money.view')) || (k === 'roles' && k !== section && !c.get('rolesEditable')) ? null : <a href={`/committee/settings/${k}`} aria-current={k === section ? 'page' : undefined}>{name(k)}</a>))}
            </>
          ))}
        </nav>
        <section class="box" style="flex:1 1 640px">
          <h2>{title}</h2>
          {body}
        </section>
      </div>
    </CommitteeShell>
  );
};

const F = ({ label, name, value, type = 'text', hint, ...rest }: { label: string; name: string; value?: string | number | null; type?: string; hint?: string; [k: string]: unknown }) => (
  <label class="field">{label}<input type={type} name={name} value={value == null ? '' : String(value)} {...rest} />{hint ? <span class="hint">{hint}</span> : null}</label>
);
const TA = ({ label, name, value, hint, rows = 5 }: { label: string; name: string; value: string; hint?: string; rows?: number }) => (
  <label class="field">{label}<textarea name={name} rows={rows}>{value}</textarea>{hint ? <span class="hint">{hint}</span> : null}</label>
);
const CB = ({ label, name, checked }: { label: string; name: string; checked: boolean }) => (
  <label class="check"><input type="checkbox" name={name} value="1" checked={checked} />{label}</label>
);

const AddDetails = ({ title, children }: { title: string; children?: Child }) => <details><summary>{title}</summary><div class="stack" style="margin-top:12px">{children}</div></details>;

settingsRoutes.get('/', (c) => c.redirect('/committee/settings/gallery'));

settingsRoutes.get('/:section', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const section = c.req.param('section');
  c.set('rolesEditable', await canEditRoles(c)); // also decides whether the menu shows Roles and permissions
  const tz = s.gallery.timezone;
  switch (section) {
    case 'gallery':
      return render(c, 'Settings', (
        <Shell c={c} section={section} title="Gallery details" intro="Shown in emails, on the tablet and in the website feed.">
          <div class="grid2">
            <F label="Gallery name" name="name" value={s.gallery.name} required />
            <F label="Organisation" name="organisation" value={s.gallery.organisation} />
            <F label="Address" name="address" value={s.gallery.address} />
            <F label="Phone" name="phone" value={s.gallery.phone} />
            <F label="Volunteer email" name="email" type="email" value={s.gallery.email} />
            <F label="Website" name="website" value={s.gallery.website} />
            <F label="Roster coordinator phone (shown to volunteers)" name="coordinator_phone" value={s.gallery.coordinator_phone} />
            <F label="Time zone" name="timezone" value={s.gallery.timezone} hint="e.g. Australia/Adelaide" />
          </div>
        </Shell>
      ));
    case 'hours':
      return render(c, 'Settings', (
        <Shell c={c} section={section} title="Opening hours and shifts" intro="The roster, the tablet and the website all use these hours. Press a day to change it, then Save changes at the bottom.">
          {s.hours.map((d, di) => {
            const rows: (ShiftDef | null)[] = [...d.shifts, null, null].slice(0, Math.max(d.shifts.length + 1, 2));
            return (
              <details class="card day-row">
                <summary><span><b>{DAY_NAMES[di]}</b> {d.open && d.shifts.length ? d.shifts.map((x) => `${prettyTime(x.start)} to ${prettyTime(x.end)}`).join(', ') : 'Closed'}</span><span class="change">Change</span></summary>
                <div class="stack">
                <label class="check"><input type="checkbox" name={`d${di}_open`} value="1" checked={d.open} /><b>{DAY_NAMES[di]}</b> open</label>
                <p class="hint">Volunteers needed is how many make the shift covered. Most allowed lets extra people join, such as a couple sharing. Clear a row to remove that shift.</p>
                <div class="scroll-x"><table class="data"><thead><tr><th>Shift name</th><th>Starts</th><th>Ends</th><th>Volunteers needed</th><th>Most allowed</th></tr></thead><tbody>
                  {rows.map((sh, si) => (
                    <tr>
                      <td><input type="hidden" name={`d${di}_s${si}_id`} value={sh?.id ?? ''} /><input name={`d${di}_s${si}_label`} value={sh?.label ?? ''} placeholder="e.g. 10–1" aria-label="Shift name" /></td>
                      <td><input type="time" name={`d${di}_s${si}_start`} value={sh?.start ?? ''} aria-label="Starts" /></td>
                      <td><input type="time" name={`d${di}_s${si}_end`} value={sh?.end ?? ''} aria-label="Ends" /></td>
                      <td><input type="number" min={1} max={6} name={`d${di}_s${si}_vols`} value={String(sh?.volunteers ?? 1)} aria-label="Volunteers needed" style="max-width:90px" /></td>
                      <td><input type="number" min={1} max={6} name={`d${di}_s${si}_max`} value={String(sh ? shiftMax(sh) : 1)} aria-label="Most allowed" style="max-width:90px" /></td>
                    </tr>
                  ))}
                </tbody></table></div>
                </div>
              </details>
            );
          })}
        </Shell>
      ));
    case 'closures':
      return c.redirect('/committee/roster/closures');
    case 'roster':
      return render(c, 'Settings', (
        <Shell c={c} section={section} title="Roster rules">
          <div class="grid2">
            <F label="Volunteers can sign up this many weeks ahead" name="signup_weeks_ahead" type="number" value={s.roster.signup_weeks_ahead} />
            <F label="Volunteers can drop a shift up to this many days before" name="drop_days_before" type="number" value={s.roster.drop_days_before} hint="After that they ask for a swap." />
            <F label="Monthly “empty shifts” email: day of month" name="monthly_email_day" type="number" value={s.roster.monthly_email_day} />
            <F label="Urgent email (day before an empty shift): hour" name="urgent_email_hour" type="number" value={s.roster.urgent_email_hour} hint="24-hour, e.g. 9 = 9am" />
            <F label="Reminder email (day before a booked shift): hour" name="reminder_email_hour" type="number" value={s.roster.reminder_email_hour} />
            <F label="Alert if nobody has started a shift after (minutes)" name="not_opened_minutes" type="number" value={s.roster.not_opened_minutes} />
            <F label="Alert if a volunteer hasn't ended their shift after closing (minutes)" name="lone_volunteer_minutes" type="number" value={s.roster.lone_volunteer_minutes} />
          </div>
          <CB label="New volunteers must be signed off before doing a shift on their own" name="require_induction_for_solo" checked={s.roster.require_induction_for_solo} />
        </Shell>
      ));
    case 'money':
      if (!can(c, 'money.view')) return c.redirect('/committee/settings');
      return render(c, 'Settings', (
        <Shell c={c} section={section} title="Money" intro="Only the treasurer can change these.">
          <div class="grid2">
            <F label="Cash float (left in the tin)" name="float" value={(s.money.float_cents / 100).toFixed(2)} inputmode="decimal" />
            <F label="Gallery commission % for artists who are members" name="default_commission_pct" type="number" value={s.money.default_commission_pct} />
            <F label="Gallery commission % for artists who are not members" name="non_member_commission_pct" type="number" value={s.money.non_member_commission_pct} />
            <F label="Petty cash limit without asking" name="petty" value={(s.money.petty_cash_limit_cents / 100).toFixed(2)} inputmode="decimal" />
            <F label="Email treasurer if the cash count is out by more than" name="diff" value={(s.money.cash_difference_flag_cents / 100).toFixed(2)} inputmode="decimal" />
            <F label="Gift vouchers last (months)" name="voucher_months" type="number" value={s.money.voucher_months} />
          </div>
          <p class="small muted">Changing the float here doesn't move cash. If the tin's starting amount changes, record an adjustment under Operations › Money.</p>
        </Shell>
      ));
    case 'receipts': {
      const r = { ...DEFAULTS.receipts, ...(s as any).receipts };
      return render(c, 'Settings', (
        <Shell c={c} section={section} title="Receipts" intro="What goes on the receipts the desk emails or writes out. Only the treasurer can change these.">
          <div class="grid2">
            <F label="ABN" name="abn" value={r.abn} hint="Must be on every receipt" />
            <F label="Receipt number starts with" name="prefix" value={r.prefix} />
            <F label="Must give a receipt from (dollars)" name="must_give_from" value={(r.must_give_from_cents / 100).toFixed(2)} inputmode="decimal" hint="Australian Consumer Law: $75" />
          </div>
          <CB label="The gallery is registered for GST (receipts over $82.50 become tax invoices showing GST)" name="gst_registered" checked={!!r.gst_registered} />
          <CB label="The gallery is a Deductible Gift Recipient (donations of money get a tax-deductible gift receipt)" name="dgr" checked={!!r.dgr} />
          <TA label="Line at the bottom of every receipt" name="footer" value={r.footer} rows={2} />
          <p class="small muted">Check the receipt wording with the gallery's accountant, especially before turning on GST or DGR.</p>
        </Shell>
      ));
    }
    case 'membership': {
      const ms = s.membership;
      const types = [...ms.types, { id: '', name: '', fee_cents: 0 }];
      const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
      return render(c, 'Settings', (
        <Shell c={c} section={section} title="Membership" intro="Fees are set by the members at the AGM (rule 9.1). The due date is set by the committee (rule 9.2).">
          <h3>Membership types and yearly fees</h3>
          <table class="data"><thead><tr><th>Type</th><th>Fee per year</th></tr></thead><tbody>
            {types.map((t, i) => (
              <tr><td><input type="hidden" name={`ty${i}_id`} value={t.id} /><input name={`ty${i}_name`} value={t.name} placeholder="e.g. Family" aria-label="Type name" /></td>
                <td><input name={`ty${i}_fee`} value={t.id ? (t.fee_cents / 100).toFixed(2) : ''} inputmode="decimal" style="max-width:120px" aria-label="Fee" /></td></tr>
            ))}
          </tbody></table>
          <p class="small muted">Clear a type's name to remove it. Honorary Life Members (rule 6.4) are marked on the member and pay nothing.</p>
          <h3>Membership year</h3>
          <div class="grid2">
            <label class="field">Subscriptions due on the 1st of<select name="year_start_month">{MONTHS.map((m, i) => <option value={i + 1} selected={ms.year_start_month === i + 1}>{m}</option>)}</select>
              <span class="hint">Changing this (e.g. to July) is automatic: at their next renewal, each member pays only the months needed to reach the new date.</span></label>
            <F label="Membership ends after this many months unpaid (rule 9.3)" name="grace_months" type="number" value={ms.grace_months} />
            <F label="Send a renewal reminder this many days before" name="reminder_days_before" type="number" value={ms.reminder_days_before} />
          </div>
          <CB label="New members pay the pro rata part of the year (rule 6.2)" name="pro_rata" checked={ms.pro_rata} />
          <CB label="Round part-year amounts to whole dollars" name="round_to_dollar" checked={ms.round_to_dollar} />
          <CB label="Volunteers whose membership has lapsed can't pick up new shifts" name="block_lapsed_volunteers" checked={ms.block_lapsed_volunteers} />
          <p class="small muted">Leave that last one off until everyone's membership has been entered.</p>
          <h3>Paying by bank transfer</h3>
          <div class="grid3"><F label="Account name" name="bank_name" value={ms.bank.account_name} readonly={!can(c, 'money.edit')} /><F label="BSB" name="bank_bsb" value={ms.bank.bsb} inputmode="numeric" readonly={!can(c, 'money.edit')} /><F label="Account number" name="bank_account" value={ms.bank.account} inputmode="numeric" readonly={!can(c, 'money.edit')} /></div>
          <p class="small muted">Shown to members with their member number as the reference. Leave blank to offer paying at the gallery only. {can(c, 'money.edit') ? 'The chair and treasurer get an email whenever this changes.' : 'Only the treasurer can change these.'}</p>
          <h3>Member numbers</h3>
          <div class="grid3"><F label="Prefix" name="no_prefix" value={ms.member_no_prefix} /><F label="Digits" name="no_digits" type="number" value={ms.member_no_digits} /><F label="Next number" name="no_next" type="number" value={ms.member_no_next} /></div>
          <TA label="Note shown on the join form" name="join_note" value={ms.join_note} rows={3} />
        </Shell>
      ));
    }
    case 'item_numbers': {
      const n = s.item_numbers;
      return render(c, 'Settings', (
        <Shell c={c} section={section} title="Item numbers" intro="Every artwork and shop item gets the next number. Write it on the back of the label.">
          <div class="grid3">
            <F label="Prefix" name="prefix" value={n.prefix} autocorrect="off" autocapitalize="characters" />
            <F label="Digits" name="digits" type="number" min={1} max={8} value={n.digits} />
            <F label="Next number" name="next" type="number" min={1} value={n.next} />
          </div>
          <p>Next item will be <b>{formatCode(n.prefix, n.digits, n.next)}</b></p>
          <div class="grid3">
            <F label="Gift voucher prefix" name="voucher_prefix" value={n.voucher_prefix} autocorrect="off" autocapitalize="characters" />
            <F label="Next voucher number" name="voucher_next" type="number" min={1} value={n.voucher_next} />
          </div>
          <p>Next voucher will be <b>{formatCode(n.voucher_prefix, n.digits, n.voucher_next)}</b></p>
        </Shell>
      ));
    }
    case 'shop': {
      const items = (await db.prepare(`SELECT * FROM items WHERE kind = 'shop' OR quick_tile = 1 ORDER BY quick_tile DESC, title`).all<any>()).results ?? [];
      return render(c, 'Settings', (
        <Shell c={c} section={section} title="Shop items" intro="Small items sold from the desk. Tick “Quick button” to show it as a button on the Sales screen. Leave quantity blank if you don't count stock.">
          <div class="scroll-x"><table class="data"><thead><tr><th>Number</th><th>Item</th><th>Price</th><th>In stock</th><th>Quick button</th><th>Hide</th></tr></thead><tbody>
            {items.map((i: any) => (
              <tr>
                <td>{i.code}</td>
                <td><input name={`i${i.id}_title`} value={i.title} aria-label="Item name" /></td>
                <td><input name={`i${i.id}_price`} value={i.price_cents != null ? (i.price_cents / 100).toFixed(2) : ''} inputmode="decimal" style="max-width:110px" aria-label="Price" /></td>
                <td><input name={`i${i.id}_qty`} value={i.qty ?? ''} inputmode="numeric" style="max-width:90px" aria-label="In stock" /></td>
                <td><input type="checkbox" name={`i${i.id}_tile`} value="1" checked={!!i.quick_tile} aria-label="Quick button" /></td>
                <td><input type="checkbox" name={`i${i.id}_hide`} value="1" checked={i.status !== 'in_gallery'} aria-label="Hide" /></td>
              </tr>
            ))}
          </tbody></table></div>
          <h3>Add a shop item</h3>
          <div class="grid3"><F label="Item" name="new_title" placeholder="e.g. Greeting card" /><F label="Price" name="new_price" inputmode="decimal" /><F label="In stock (optional)" name="new_qty" inputmode="numeric" /></div>
          <CB label="Show as a quick button" name="new_tile" checked />
        </Shell>
      ));
    }
    case 'visitors':
      return render(c, 'Settings', (
        <Shell c={c} section={section} title="Visitor categories" intro="One per line. These are the buttons on the tablet's Visitors screen and the columns in the VIO report. Renaming a category keeps old entries under the old name.">
          <div class="grid2">
            <TA label="Where are they from?" name="origins" value={s.visitors.origins.join('\n')} />
            <TA label="Why did they come in?" name="reasons" value={s.visitors.reasons.join('\n')} />
            <TA label="Group size buttons (a “More” button is added for bigger groups)" name="group_sizes" value={s.visitors.group_sizes.join('\n')} rows={6} />
            <TA label="Visitor information enquiries" name="enquiries" value={s.visitors.enquiries.join('\n')} />
          </div>
        </Shell>
      ));
    case 'checklists': {
      const steps = [...s.checklists.open, { title: '', text: '', photo: '', ask: '' }, { title: '', text: '', photo: '', ask: '' }];
      return render(c, 'Settings', (
        <Shell c={c} section={section} title="Opening and closing checklists" intro="Start my shift shows one step per screen. Leave a title blank to remove a step. Never put the alarm code here.">
          {steps.map((st, i) => (
            <div class="card stack">
              <b>Step {i + 1}</b>
              <div class="grid2"><F label="Title" name={`o${i}_title`} value={st.title} /><label class="field">Asks for<select name={`o${i}_ask`}><option value="">Nothing, just “Done”</option><option value="float" selected={st.ask === 'float'}>Float count</option></select></label></div>
              <TA label="What to do" name={`o${i}_text`} value={st.text} rows={2} />
              <div class="grid2">
                <F label="Photo link (optional)" name={`o${i}_photo`} value={st.photo} />
                <label class="field">…or upload a photo<input type="file" name={`o${i}_file`} accept="image/*" /></label>
              </div>
              {st.photo ? <img src={st.photo} alt="" style="max-width:200px;border-radius:8px" /> : null}
            </div>
          ))}
          <TA label="Lock-up ticks at the end of a shift (one per line)" name="close" value={s.checklists.close.join('\n')} />
        </Shell>
      ));
    }
    case 'guides': {
      const guides = (await db.prepare('SELECT id, title, category, doc_id, must_read, version, updated_at FROM guides ORDER BY category, title').all<any>()).results ?? [];
      const editId = c.req.query('edit');
      const g = editId ? await db.prepare('SELECT * FROM guides WHERE id = ?').bind(Number(editId)).first<any>() : null;
      let docs: { id: string; name: string }[] = [];
      try { docs = await listGuideDocs(c.env, s, s.guides.drive_subfolder); } catch { /* not connected */ }
      return render(c, 'Settings', (
        <Shell c={c} section={section} title="Guides" intro="The “How do I…?” pages. Write the text here, or link a Google Doc from the Guides folder so the committee can keep editing it in Docs." save={false}>
          <table class="data"><thead><tr><th>Guide</th><th>Category</th><th>Must read</th><th>Updated</th><th></th></tr></thead><tbody>
            {guides.map((x: any) => <tr><td><b>{x.title}</b>{x.doc_id ? <> <Pill color="cream">Google Doc</Pill></> : null}</td><td>{x.category}</td><td>{x.must_read ? 'Yes' : ''}</td><td>{prettyStamp(x.updated_at, tz)} (v{x.version})</td><td><a class="btn btn-sm" href={`/committee/settings/guides?edit=${x.id}`}>Edit</a></td></tr>)}
          </tbody></table>
          {can(c, 'settings.edit') ? (
            <form method="post" class="stack card">
              <h3>{g ? `Edit “${g.title}”` : 'Add a guide'}</h3>
              <input type="hidden" name="id" value={g?.id ?? ''} />
              <div class="grid2">
                <F label="Title" name="title" value={g?.title ?? ''} required placeholder="How do I…" />
                <label class="field">Category<select name="category">{s.guides.categories.map((k) => <option selected={g?.category === k}>{k}</option>)}</select></label>
              </div>
              <label class="field">Google Doc (optional)<select name="doc_id"><option value="">Write the text below instead</option>{docs.map((d) => <option value={d.id} selected={g?.doc_id === d.id}>{d.name}</option>)}{g?.doc_id && !docs.some((d) => d.id === g.doc_id) ? <option value={g.doc_id} selected>Linked Doc ({g.doc_id})</option> : null}</select>
                <span class="hint">{googleConfigured(c.env, s) ? `Docs in the “${s.guides.drive_subfolder}” folder of the portal's Drive folder.` : 'Google Drive is not connected yet. See Google Drive and Sheets.'}</span></label>
              <TA label="Text" name="body_text" value={g?.body_text ?? ''} rows={10} hint="Blank line = new paragraph. Start a line with “- ” for a bullet, “1. ” for a numbered step, “# ” for a heading." />
              <CB label="Must read: every volunteer has to confirm they've read it" name="must_read" checked={!!g?.must_read} />
              {g ? <><CB label="This is an important change. Ask everyone to read it again" name="reread" checked={false} /><F label="What's changed (shown at the top)" name="changes_note" value="" /></> : null}
              <div class="row"><button class="btn btn-primary">{g ? 'Save guide' : 'Add guide'}</button>{g ? <button class="btn btn-danger" name="delete" value="1" data-confirm={`Delete ${g.title}?`} data-confirm-text={'Volunteers will no longer see it.'} data-confirm-yes="Yes, delete it">Delete guide</button> : null}</div>
            </form>
          ) : null}
          <form method="post" action="/committee/settings/guides-config" class="stack card">
            <h3>Guide settings</h3>
            <fieldset disabled={!can(c, 'settings.edit')} style="border:0;padding:0" class="stack">
              <TA label="Categories (one per line)" name="categories" value={s.guides.categories.join('\n')} rows={5} />
              <div class="grid2"><F label="Google Drive subfolder for guide Docs" name="drive_subfolder" value={s.guides.drive_subfolder} /><F label="Remind about unread must-read guides every (days)" name="must_read_reminder_days" type="number" value={s.guides.must_read_reminder_days} /></div>
              <div><button class="btn">Save guide settings</button></div>
            </fieldset>
          </form>
        </Shell>
      ));
    }
    case 'induction': {
      const steps = [...s.induction.steps, { id: '', title: '', text: '' }];
      return render(c, 'Settings', (
        <Shell c={c} section={section} title="Induction steps" intro="What a new volunteer sees under Getting started. “details”, “wwcc”, “guides” and “signoff” are ticked automatically; others are ticked by the committee.">
          {steps.map((st, i) => (
            <div class="grid3 card"><F label="Short code" name={`s${i}_id`} value={st.id} autocorrect="off" /><F label="Title" name={`s${i}_title`} value={st.title} /><F label="Description" name={`s${i}_text`} value={st.text} /></div>
          ))}
        </Shell>
      ));
    }
    case 'workshops': {
      const ws = (await db.prepare(`SELECT w.*, (SELECT COUNT(*) FROM workshop_bookings b WHERE b.workshop_id = w.id) AS booked FROM workshops w WHERE date >= ? ORDER BY date`).bind(today(tz)).all<any>()).results ?? [];
      const sel = ws.find((w: any) => String(w.id) === c.req.query('id'));
      const bookings = sel ? (await db.prepare('SELECT * FROM workshop_bookings WHERE workshop_id = ? ORDER BY name').bind(sel.id).all<any>()).results ?? [] : [];
      return render(c, 'Settings', (
        <Shell c={c} section={section} title="Workshops" save={false}>
          <table class="data"><thead><tr><th>Date</th><th>Workshop</th><th>Booked</th><th></th></tr></thead><tbody>
            {ws.map((w: any) => <tr><td>{prettyDate(w.date, true)} {w.start_time ?? ''}</td><td>{w.title}{w.children ? <> <Pill color="mustard">Children</Pill></> : null}</td><td>{w.booked}{w.places ? ` / ${w.places}` : ''}</td><td><a class="btn btn-sm" href={`/committee/settings/workshops?id=${w.id}`}>Bookings</a></td></tr>)}
          </tbody></table>
          {sel ? (
            <div class="card stack">
              <h3>Bookings: {sel.title}</h3>
              {bookings.map((b: any) => <div class="row"><span class="grow">{b.name}{b.guardian ? ` (with ${b.guardian})` : ''} · {b.phone ?? ''} {b.paid ? '· paid' : ''}</span><form method="post" action={`/committee/settings/workshops/booking/${b.id}/delete`}><button class="btn btn-sm btn-danger">Remove</button></form></div>)}
              <form method="post" action={`/committee/settings/workshops/${sel.id}/booking`} class="grid3" style="align-items:end">
                <F label="Name" name="name" required /><F label="Parent or guardian (children)" name="guardian" /><F label="Phone" name="phone" inputmode="tel" />
                <CB label="Paid" name="paid" checked={false} /><CB label="Photo consent" name="photo_consent" checked={false} /><button class="btn">Add booking</button>
              </form>
            </div>
          ) : null}
          {can(c, 'settings.edit') ? (
            <form method="post" class="stack card">
              <h3>Add a workshop</h3>
              <div class="grid3">
                <F label="Title" name="title" required /><F label="Date" name="date" type="date" required /><F label="Places" name="places" type="number" value={s.workshops.default_places} />
                <F label="Starts" name="start_time" type="time" /><F label="Ends" name="end_time" type="time" /><F label="Price" name="price" inputmode="decimal" value={(s.workshops.default_price_cents / 100).toFixed(2)} />
              </div>
              <CB label="Children attending (parent or guardian must stay; WWCC needed)" name="children" checked={false} />
              <div><button class="btn btn-primary">Add workshop</button></div>
            </form>
          ) : null}
        </Shell>
      ));
    }
    case 'emails': {
      const keys = Object.keys(DEFAULTS.emails).filter((k) => typeof (DEFAULTS.emails as any)[k] === 'object');
      return render(c, 'Settings', (
        <Shell c={c} section={section} title="Email wording" intro="Words in {{double braces}} are filled in automatically. Keep them as they are.">
          <div class="grid3"><F label="From name" name="from_name" value={s.emails.from_name} /><F label="From address" name="from_address" type="email" value={s.emails.from_address} /><F label="Replies go to" name="reply_to" type="email" value={s.emails.reply_to} /></div>
          {keys.map((k) => {
            const t = (s.emails as any)[k] as { subject: string; body: string };
            const vars = [...new Set(((DEFAULTS.emails as any)[k].subject + (DEFAULTS.emails as any)[k].body).match(/\{\{\w+\}\}/g) ?? [])];
            return (
              <details class="card"><summary><b>{k.replace(/_/g, ' ')}</b>: {t.subject}</summary>
                <div class="stack" style="margin-top:12px"><F label="Subject" name={`${k}_subject`} value={t.subject} /><TA label="Message" name={`${k}_body`} value={t.body} rows={6} hint={`Available: ${vars.join(' ')}`} /></div>
              </details>
            );
          })}
        </Shell>
      ));
    }
    case 'alerts': {
      const labels: Record<string, string> = { not_opened: 'Gallery not opened on time', lone_volunteer: 'Volunteer hasn’t ended their shift', incidents: 'Incident reports', maintenance: 'Hazards and repairs', child_safety: 'Child safety concerns', banking: 'Cash for banking and takings differences', committee_messages: 'Messages to the committee', applications: 'New artist applications', website: 'Website changes waiting for an OK' };
      return render(c, 'Settings', (
        <Shell c={c} section={section} title="Who gets alerts" intro={`Role names or email addresses, separated by commas. Roles: ${Object.keys(s.roles).join(', ')}.`}>
          {Object.keys(DEFAULTS.alerts).map((k) => <F label={labels[k] ?? k} name={k} value={((s.alerts as any)[k] ?? []).join(', ')} />)}
        </Shell>
      ));
    }
    case 'roles': {
      const roles = Object.keys(s.roles);
      return render(c, 'Settings', (
        <Shell c={c} section={section} title="Roles and permissions" intro="People can have several roles. Give someone a role on their page under People. Add a role by typing its name in the last column. Only roles with “Change roles and permissions” (normally the chair, treasurer and secretary) can change this page or give anyone a role other than volunteer or artist.">
          <div class="scroll-x"><table class="data"><thead><tr><th>Permission</th>{roles.map((r) => <th>{r.replace(/_/g, ' ')}</th>)}<th><input name="new_role" placeholder="New role" style="min-width:120px" aria-label="New role name" /></th></tr></thead><tbody>
            {ALL_PERMS.map(([p, label]) => (
              <tr><td>{label}<br /><small class="muted">{p}</small></td>{roles.map((r) => <td><input type="checkbox" name={`${r}__${p}`} value="1" checked={s.roles[r].includes(p)} aria-label={`${r}: ${label}`} /></td>)}<td><input type="checkbox" name={`__new__${p}`} value="1" aria-label={`New role: ${label}`} /></td></tr>
            ))}
            <tr><td><b>Delete role</b></td>{roles.map((r) => <td>{['committee', 'volunteer', 'artist'].includes(r) ? '' : <input type="checkbox" name={`delete__${r}`} value="1" aria-label={`Delete ${r}`} />}</td>)}<td /></tr>
          </tbody></table></div>
        </Shell>
      ));
    }
    case 'privacy':
      return render(c, 'Settings', (
        <Shell c={c} section={section} title="Privacy and keeping data" intro="Old records are cleared automatically each night.">
          <div class="grid2">
            <F label="Keep visitor tallies (months)" name="visitors_months" type="number" value={s.privacy.visitors_months} />
            <F label="Keep incident reports (months)" name="incidents_months" type="number" value={s.privacy.incidents_months} />
            <F label="Keep declined applications (months)" name="applications_months" type="number" value={s.privacy.applications_months} />
            <F label="Keep children's workshop details (months)" name="keep_children_details_months" type="number" value={s.workshops.keep_children_details_months} />
          </div>
          <TA label="Friends of the Rain Moth (newsletter list) consent wording" name="mailing_list_note" value={s.privacy.mailing_list_note} rows={3} />
          <h2>Contacts list</h2>
          <p class="muted">Volunteers see the Contacts list on their phone and on the front desk tablet. The committee always sees everything.</p>
          <CB label="Show committee phone numbers and emails to volunteers" name="contacts_committee_details" checked={(s.privacy as any).contacts_committee_details !== false} />
          <CB label="Show members' phone numbers and emails to volunteers (only if members have agreed)" name="contacts_member_details" checked={(s.privacy as any).contacts_member_details === true} />
        </Shell>
      ));
    case 'google': {
      const last = await db.prepare(`SELECT last_synced_at FROM mirror_state WHERE table_name = 'all'`).first<{ last_synced_at: string }>();
      const root = driveRoot(c.env, s);
      return render(c, 'Settings', (
        <Shell c={c} section={section} title="Google Drive and Sheets" intro="The portal keeps everything in one Drive folder (never the top of Drive). It copies its data into a spreadsheet there every few minutes so the committee can read it in Sheets. The portal is always the master copy. Edits made in the spreadsheet are overwritten.">
          <F label="Drive folder link" name="drive_folder" value={s.google.drive_folder_id ? `https://drive.google.com/drive/folders/${s.google.drive_folder_id}` : ''} hint="Open the folder in Google Drive and paste its link here. The Google account connected below must be able to edit it." />
          <div class="panel stack">
            <div class="row" style="justify-content:space-between"><span>Google account connected</span><b>{c.env.GOOGLE_REFRESH_TOKEN ? 'Yes' : 'No. See the README to connect one'}</b></div>
            <div class="row" style="justify-content:space-between"><span>Folder in use</span><b>{root ? (root === s.google.drive_folder_id ? 'From this setting' : 'From server config') : 'None yet'}</b></div>
            <div class="row" style="justify-content:space-between"><span>Last copied to Sheets</span><b>{last ? prettyStamp(last.last_synced_at, tz) : 'Never'}</b></div>
          </div>
          {googleConfigured(c.env, s) ? <button class="btn" formaction="/committee/settings/google/mirror">Copy to Sheets now</button> : null}
        </Shell>
      ));
    }
    case 'website': {
      const w = s.website;
      let status: { ok: boolean; text: string };
      if (!websiteConnected(c.env)) status = { ok: false, text: 'Not connected yet. The portal needs a key to the website’s files (the GITHUB_TOKEN secret).' };
      else try {
        const r = await checkConnection(c.env, s);
        await setState(db, 'key_expires', r.expires);
        status = r.canSave ? { ok: true, text: `Connected.${r.expires ? ` The key runs out on ${prettyDate(r.expires, true)}.` : ''}` } : { ok: false, text: 'The key can read the website but not change it.' };
        await setState(db, 'key_error', r.canSave ? null : status.text);
      } catch (e) { status = { ok: false, text: e instanceof WebsiteError ? e.message : 'The connection could not be checked.' }; }
      const hoursError = await getState(db, 'hours_error');
      const closures = (await db.prepare('SELECT date_from, date_to, reason, show_banner FROM closures WHERE date_to >= ? ORDER BY date_from').bind(today(tz)).all<ClosureRow>()).results ?? [];
      const shown = hoursForWebsite(s, closures, today(tz));
      return render(c, 'Settings', (
        <Shell c={c} section={section} title="Website" intro="How the portal and rainmoth.org work together.">
          <h3>Connection</h3>
          <div class={`notice ${status.ok ? 'notice-info' : 'notice-warn'}`}>{status.text}</div>
          <h3>Opening hours and closures</h3>
          <CB label="Show the portal’s opening hours and closures on the website" name="hours_on" checked={w.hours_on} />
          {w.hours_on && hoursError ? <div class="notice notice-warn">The last update didn’t reach the website: {hoursError}</div> : null}
          <details open={!w.hours_on}><summary>{w.hours_on ? 'What the website shows' : 'What the website will show when this is on. Check it first.'}</summary>
            <dl class="facts" style="margin-top:12px">{shown.hours.map((h) => <><dt>{h.day}</dt><dd>{h.closed ? 'Closed' : `${prettyTime(h.open)} to ${prettyTime(h.close)}`}</dd></>)}</dl>
            {shown.closures.map((x) => <p>{x.message}</p>)}
            {shown.extraOpenings.map((x) => <p>Also open: {prettyDate(x.date, true)}, {prettyTime(x.from)} to {prettyTime(x.to)} ({x.name})</p>)}
            <p style="margin-top:8px"><a href="/committee/settings/hours">Change opening hours</a> · <a href="/committee/roster/closures">Closures</a></p>
          </details>
          <F label="Show the “closed” banner this many days before" name="banner_days" type="number" min="0" max="30" value={w.banner_days} />
          <AddDetails title="Advanced">
            <F label="Website’s GitHub project" name="repo" value={w.repo} />
            <F label="Branch" name="branch" value={w.branch} />
            <CB label="Share opening hours in the feed" name="show_hours" checked={s.public_feed.show_hours} />
            <CB label="Share closures in the feed" name="show_closures" checked={s.public_feed.show_closures} />
            <TA label="Websites allowed to read the feed (one per line)" name="allowed_origins" value={(s.public_feed.allowed_origins ?? []).join('\n')} rows={3} />
            <div class="panel stack small"><span>Hours and closures: <code>{c.env.BASE_URL}/api/public/hours</code></span><span>Open calls: <code>{c.env.BASE_URL}/api/public/calls</code></span><span>Application form posts to: <code>{c.env.BASE_URL}/api/public/apply</code></span></div>
          </AddDetails>
        </Shell>
      ));
    }
    case 'history': {
      const rows = (await db.prepare(`SELECT a.*, p.name FROM audit_log a LEFT JOIN people p ON p.id = a.person_id ORDER BY a.id DESC LIMIT 200`).all<any>()).results ?? [];
      return render(c, 'Settings', (
        <Shell c={c} section={section} title="Change history" intro="Every change made in the portal, newest first." save={false}>
          <div class="scroll-x"><table class="data"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Item</th></tr></thead><tbody>
            {rows.map((r: any) => <tr><td>{prettyStamp(r.at, tz)}</td><td>{r.name ?? (r.device_id ? 'Tablet' : 'System')}</td><td>{r.action}</td><td>{r.entity ?? ''} {r.entity_id ?? ''}</td></tr>)}
          </tbody></table></div>
        </Shell>
      ));
    }
  }
  return c.notFound();
});

// ---------- Saving ----------
settingsRoutes.post('/guides-config', requirePerm('settings.edit'), async (c) => {
  const s = c.get('settings');
  const b = (await c.req.parseBody()) as Body;
  await saveSetting(c.env.DB, 'guides', { ...s.guides, categories: lines(b, 'categories'), drive_subfolder: str(b, 'drive_subfolder') || 'Guides', must_read_reminder_days: num(b, 'must_read_reminder_days', 7) }, c.get('person')!.id);
  return c.redirect(withMsg('/committee/settings/guides', 'Saved.'));
});

settingsRoutes.post('/google/mirror', requirePerm('settings.edit'), async (c) => {
  try {
    const r = await mirrorToSheets(c.env, c.get('settings'));
    return c.redirect(withMsg('/committee/settings/google', r.ok ? 'Copied to Google Sheets.' : r.message));
  } catch (e) {
    return c.redirect(withMsg('/committee/settings/google', `Google said: ${(e as Error).message.slice(0, 160)}`));
  }
});

settingsRoutes.post('/workshops/:id/booking', requirePerm('committee.edit'), async (c) => {
  const b = (await c.req.parseBody()) as Body;
  await c.env.DB.prepare('INSERT INTO workshop_bookings (workshop_id, name, guardian, phone, paid, photo_consent) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(Number(c.req.param('id')), str(b, 'name'), str(b, 'guardian') || null, str(b, 'phone') || null, str(b, 'paid') ? 1 : 0, str(b, 'photo_consent') ? 1 : 0).run();
  return c.redirect(withMsg(`/committee/settings/workshops?id=${c.req.param('id')}`, 'Booking added.'));
});
settingsRoutes.post('/workshops/booking/:id/delete', requirePerm('committee.edit'), async (c) => {
  const r = await c.env.DB.prepare('SELECT workshop_id FROM workshop_bookings WHERE id = ?').bind(Number(c.req.param('id'))).first<{ workshop_id: number }>();
  await c.env.DB.prepare('DELETE FROM workshop_bookings WHERE id = ?').bind(Number(c.req.param('id'))).run();
  return c.redirect(withMsg(`/committee/settings/workshops?id=${r?.workshop_id ?? ''}`, 'Removed.'));
});

settingsRoutes.post('/:section', async (c) => {
  const section = c.req.param('section');
  if (!(section === 'roles' ? await canEditRoles(c) : can(c, sectionPerm(section)))) return c.redirect(withMsg(`/committee/settings/${section}`, section === 'roles' ? 'Only the chair, treasurer or secretary can change roles.' : 'You don’t have permission to change this.'));
  const s = c.get('settings');
  const db = c.env.DB;
  const pid = c.get('person')!.id;
  const b = (await c.req.parseBody()) as Body;
  const back = (m = 'Saved.') => c.redirect(withMsg(`/committee/settings/${section}`, m));

  switch (section) {
    case 'gallery':
      if (!str(b, 'name')) return back('Gallery name is needed.');
      try { new Intl.DateTimeFormat('en-AU', { timeZone: str(b, 'timezone') }); } catch { return back('That time zone isn’t recognised. Use e.g. Australia/Adelaide.'); }
      await saveSetting(db, 'gallery', { ...s.gallery, name: str(b, 'name'), organisation: str(b, 'organisation'), address: str(b, 'address'), phone: str(b, 'phone'), email: str(b, 'email'), website: str(b, 'website'), coordinator_phone: str(b, 'coordinator_phone'), timezone: str(b, 'timezone') || s.gallery.timezone }, pid);
      return back();
    case 'hours': {
      const hours = DAY_NAMES.map((_, di) => {
        const shifts: ShiftDef[] = [];
        for (let si = 0; si < 8; si++) {
          const label = str(b, `d${di}_s${si}_label`);
          const start = str(b, `d${di}_s${si}_start`);
          const end = str(b, `d${di}_s${si}_end`);
          if (!label || !start || !end) continue;
          const used = new Set(shifts.map((x) => x.id));
          let id = str(b, `d${di}_s${si}_id`) || (start < '12:00' ? 'am' : 'pm');
          while (used.has(id)) id = `${id}${si}`;
          const volunteers = Math.max(1, Math.min(6, num(b, `d${di}_s${si}_vols`, 1)));
          const max = Math.max(volunteers, Math.min(6, num(b, `d${di}_s${si}_max`, volunteers)));
          shifts.push({ id, label, start, end, volunteers, max });
        }
        shifts.sort((a, z) => a.start.localeCompare(z.start));
        return { open: !!str(b, `d${di}_open`) && shifts.length > 0, shifts };
      });
      if (hours.some((d) => d.shifts.some((x) => x.end <= x.start))) return back('A shift ends before it starts. Please check the times.');
      await saveSetting(db, 'hours', hours, pid);
      return back('Saved. The roster and website now use these hours.');
    }
    case 'roster':
      await saveSetting(db, 'roster', {
        signup_weeks_ahead: num(b, 'signup_weeks_ahead', 6), drop_days_before: num(b, 'drop_days_before', 3), monthly_email_day: Math.min(28, Math.max(1, num(b, 'monthly_email_day', 20))),
        urgent_email_hour: num(b, 'urgent_email_hour', 9), reminder_email_hour: num(b, 'reminder_email_hour', 9), not_opened_minutes: num(b, 'not_opened_minutes', 15),
        lone_volunteer_minutes: num(b, 'lone_volunteer_minutes', 30), require_induction_for_solo: !!str(b, 'require_induction_for_solo'),
      }, pid);
      return back();
    case 'money':
      await saveSetting(db, 'money', {
        ...s.money, float_cents: toCents(str(b, 'float')) ?? s.money.float_cents, default_commission_pct: num(b, 'default_commission_pct', 25), non_member_commission_pct: num(b, 'non_member_commission_pct', s.money.non_member_commission_pct),
        petty_cash_limit_cents: toCents(str(b, 'petty')) ?? s.money.petty_cash_limit_cents, cash_difference_flag_cents: toCents(str(b, 'diff')) ?? s.money.cash_difference_flag_cents,
        voucher_months: num(b, 'voucher_months', 12),
      }, pid);
      return back();
    case 'receipts': {
      const r = { ...DEFAULTS.receipts, ...(s as any).receipts };
      const abn = str(b, 'abn').replace(/\s+/g, '');
      if (abn && !/^\d{11}$/.test(abn)) return back('An ABN is 11 digits.');
      await saveSetting(db, 'receipts' as any, { ...r, abn: abn.replace(/(\d{2})(\d{3})(\d{3})(\d{3})/, '$1 $2 $3 $4'), prefix: str(b, 'prefix') || 'R-', must_give_from_cents: toCents(str(b, 'must_give_from')) ?? r.must_give_from_cents, gst_registered: b.gst_registered === '1', dgr: b.dgr === '1', footer: str(b, 'footer') }, pid);
      return back();
    }
    case 'membership': {
      const types: Settings['membership']['types'] = [];
      for (let i = 0; i < 20; i++) {
        if (!(`ty${i}_name` in b)) break;
        const name = str(b, `ty${i}_name`);
        if (!name) continue;
        const id = str(b, `ty${i}_id`) || name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `type${i}`;
        types.push({ id, name, fee_cents: toCents(str(b, `ty${i}_fee`)) ?? 0 });
      }
      if (!types.length) return back('Keep at least one membership type.');
      const removed = s.membership.types.filter((t) => !types.some((x) => x.id === t.id));
      for (const t of removed) {
        if (await db.prepare('SELECT 1 FROM members WHERE type = ? AND ended_at IS NULL').bind(t.id).first()) return back(`“${t.name}” still has members. Move them to another type first.`);
      }
      const ms = s.membership;
      const next = Math.max(1, num(b, 'no_next', ms.member_no_next));
      const prefix = str(b, 'no_prefix') || 'M-';
      const digits = Math.max(1, Math.min(8, num(b, 'no_digits', 4)));
      if (await db.prepare('SELECT 1 FROM members WHERE member_no = ?').bind(formatCode(prefix, digits, next)).first()) return back('That next member number is already used. Choose a higher number.');
      // The account members pay into: changing it could send their money to someone else, so only
      // the treasurer (money.edit) can, and the chair and treasurer are told every time it changes.
      const askedBank = { account_name: str(b, 'bank_name'), bsb: str(b, 'bank_bsb'), account: str(b, 'bank_account') };
      const bankChanged = 'bank_name' in b && (askedBank.account_name !== ms.bank.account_name || askedBank.bsb !== ms.bank.bsb || askedBank.account !== ms.bank.account);
      if (bankChanged && !can(c, 'money.edit')) return back('Not saved: only the treasurer can change the bank account members pay into.');
      const bank = bankChanged ? askedBank : ms.bank;
      await saveSetting(db, 'membership', {
        ...ms, types,
        year_start_month: Math.min(12, Math.max(1, num(b, 'year_start_month', 1))),
        grace_months: Math.max(0, num(b, 'grace_months', 3)),
        reminder_days_before: Math.max(0, num(b, 'reminder_days_before', 30)),
        pro_rata: !!str(b, 'pro_rata'), round_to_dollar: !!str(b, 'round_to_dollar'), block_lapsed_volunteers: !!str(b, 'block_lapsed_volunteers'),
        bank,
        member_no_prefix: prefix, member_no_digits: digits, member_no_next: next,
        join_note: str(b, 'join_note') || ms.join_note,
      }, pid);
      if (bankChanged) {
        const who = c.get('person')!.name;
        await audit(db, { personId: pid, action: 'membership.bank_change', before: ms.bank, after: bank });
        const show = (x: typeof bank) => [x.account_name, x.bsb && `BSB ${x.bsb}`, x.account && `account ${x.account}`].filter(Boolean).join(', ') || '(none)';
        await sendEmail(c.env, s, await recipientsFor(db, ['treasurer', 'president']), 'Membership bank account changed',
          `${who} changed the bank account shown to members for paying by bank transfer.\n\nWas: ${show(ms.bank)}\nNow: ${show(bank)}\n\nIf you didn't expect this, check it straight away: ${c.env.BASE_URL}/committee/settings/membership`);
      }
      return back();
    }
    case 'item_numbers': {
      const n = { prefix: str(b, 'prefix'), digits: Math.max(1, Math.min(8, num(b, 'digits', 4))), next: Math.max(1, num(b, 'next', 1)), voucher_prefix: str(b, 'voucher_prefix') || 'GV-', voucher_next: Math.max(1, num(b, 'voucher_next', 1)) };
      const clash = await db.prepare('SELECT code FROM items WHERE code = ?').bind(formatCode(n.prefix, n.digits, n.next)).first();
      const vclash = await db.prepare('SELECT code FROM vouchers WHERE code = ?').bind(formatCode(n.voucher_prefix, n.digits, n.voucher_next)).first();
      if (clash || vclash) return back('That next number is already in use. Choose a higher number.');
      await saveSetting(db, 'item_numbers', n, pid);
      return back();
    }
    case 'shop': {
      const items = (await db.prepare(`SELECT id FROM items WHERE kind = 'shop' OR quick_tile = 1`).all<{ id: number }>()).results ?? [];
      for (const { id } of items) {
        if (!str(b, `i${id}_title`)) continue;
        const qty = str(b, `i${id}_qty`);
        await db.prepare(`UPDATE items SET title = ?, price_cents = ?, qty = ?, quick_tile = ?, status = CASE WHEN ? = 1 THEN 'returned' WHEN status = 'returned' THEN 'in_gallery' ELSE status END WHERE id = ?`)
          .bind(str(b, `i${id}_title`), toCents(str(b, `i${id}_price`)), qty === '' ? null : Number(qty), str(b, `i${id}_tile`) ? 1 : 0, str(b, `i${id}_hide`) ? 1 : 0, id).run();
      }
      if (str(b, 'new_title')) {
        const code = await nextNumber(db, s, 'item');
        const qty = str(b, 'new_qty');
        await db.prepare(`INSERT INTO items (code, kind, title, price_cents, qty, quick_tile, created_by) VALUES (?, 'shop', ?, ?, ?, ?, ?)`)
          .bind(code, str(b, 'new_title'), toCents(str(b, 'new_price')), qty === '' ? null : Number(qty), str(b, 'new_tile') ? 1 : 0, pid).run();
      }
      await audit(db, { personId: pid, action: 'shop.update' });
      return back();
    }
    case 'visitors': {
      const sizes = lines(b, 'group_sizes').map(Number).filter((n) => n > 0);
      if (!lines(b, 'origins').length || !lines(b, 'reasons').length || !sizes.length) return back('Each list needs at least one entry.');
      await saveSetting(db, 'visitors', { origins: lines(b, 'origins'), reasons: lines(b, 'reasons'), group_sizes: sizes, enquiries: lines(b, 'enquiries') }, pid);
      return back();
    }
    case 'checklists': {
      const open: Settings['checklists']['open'] = [];
      for (let i = 0; i < 30; i++) {
        if (!(`o${i}_title` in b)) break;
        const title = str(b, `o${i}_title`);
        if (!title) continue;
        let photo = str(b, `o${i}_photo`);
        const file = b[`o${i}_file`];
        if (file instanceof File && file.size && c.env.UPLOADS) {
          const type = safeUploadType(file.type, 'image');
          if (file.size > 8 * 1024 * 1024 || !type) return back('Photos must be JPG, PNG or WebP images under 8 MB.');
          const key = `media/checklist-${crypto.randomUUID()}`;
          await c.env.UPLOADS.put(key, file.stream(), { httpMetadata: { contentType: type } });
          photo = `/${key}`;
        }
        open.push({ title, text: str(b, `o${i}_text`), photo, ask: str(b, `o${i}_ask`) === 'float' ? 'float' : '' });
      }
      if (!open.length) return back('The opening checklist needs at least one step.');
      await saveSetting(db, 'checklists', { open, close: lines(b, 'close') }, pid);
      return back();
    }
    case 'guides': {
      const id = Number(str(b, 'id')) || 0;
      if (str(b, 'delete') && id) {
        await db.prepare('DELETE FROM guides WHERE id = ?').bind(id).run();
        await db.prepare('DELETE FROM guide_reads WHERE guide_id = ?').bind(id).run();
        await audit(db, { personId: pid, action: 'guide.delete', entity: 'guide', entityId: id });
        return c.redirect(withMsg('/committee/settings/guides', 'Guide deleted.'));
      }
      const title = str(b, 'title');
      if (!title) return back('A title is needed.');
      const text = str(b, 'body_text');
      const html = text ? textToHtml(text) : null;
      const docId = str(b, 'doc_id') || null;
      const mustRead = str(b, 'must_read') ? 1 : 0;
      let notify = false;
      if (id) {
        const before = await db.prepare('SELECT must_read FROM guides WHERE id = ?').bind(id).first<{ must_read: number }>();
        const reread = !!str(b, 'reread');
        await db.prepare(`UPDATE guides SET title = ?, category = ?, doc_id = ?, body_text = ?, body_html = COALESCE(?, CASE WHEN ? IS NULL THEN NULL ELSE body_html END), must_read = ?, version = version + ?, changes_note = CASE WHEN ? THEN ? ELSE changes_note END, updated_at = datetime('now') WHERE id = ?`)
          .bind(title, str(b, 'category'), docId, text || null, html, docId, mustRead, reread ? 1 : 0, reread ? 1 : 0, str(b, 'changes_note') || null, id).run();
        notify = mustRead === 1 && (reread || !before?.must_read);
      } else {
        const r = await db.prepare(`INSERT INTO guides (title, category, doc_id, body_text, body_html, must_read) VALUES (?, ?, ?, ?, ?, ?)`).bind(title, str(b, 'category'), docId, text || null, html, mustRead).run();
        notify = mustRead === 1;
        await audit(db, { personId: pid, action: 'guide.create', entity: 'guide', entityId: r.meta.last_row_id });
      }
      if (notify) {
        const to = await recipientsFor(db, ['volunteer', 'committee']);
        await sendTemplate(c.env, s, to, 'must_read', { title, link: `${c.env.BASE_URL}/guides` }, { optional: 'must_read' });
      }
      return c.redirect(withMsg('/committee/settings/guides', notify ? 'Saved. Volunteers have been emailed to read it.' : 'Saved.'));
    }
    case 'induction': {
      const steps: Settings['induction']['steps'] = [];
      for (let i = 0; i < 20; i++) {
        if (!(`s${i}_title` in b)) break;
        const title = str(b, `s${i}_title`);
        if (!title) continue;
        steps.push({ id: str(b, `s${i}_id`) || title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 20), title, text: str(b, `s${i}_text`) });
      }
      await saveSetting(db, 'induction', { steps }, pid);
      return back();
    }
    case 'workshops':
      if (!str(b, 'title') || !str(b, 'date')) return back('Title and date are needed.');
      await db.prepare('INSERT INTO workshops (title, date, start_time, end_time, places, price_cents, children) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(str(b, 'title'), str(b, 'date'), str(b, 'start_time') || null, str(b, 'end_time') || null, num(b, 'places', s.workshops.default_places), toCents(str(b, 'price')), str(b, 'children') ? 1 : 0).run();
      return back('Workshop added.');
    case 'emails': {
      const e: any = { ...s.emails, from_name: str(b, 'from_name') || s.emails.from_name, from_address: str(b, 'from_address') || s.emails.from_address, reply_to: str(b, 'reply_to') || s.emails.reply_to };
      for (const k of Object.keys(DEFAULTS.emails)) {
        if (typeof (DEFAULTS.emails as any)[k] !== 'object') continue;
        const subject = str(b, `${k}_subject`);
        const body = typeof b[`${k}_body`] === 'string' ? (b[`${k}_body`] as string) : '';
        if (subject && body.trim()) e[k] = { subject, body };
      }
      await saveSetting(db, 'emails', e, pid);
      return back();
    }
    case 'alerts': {
      const a: any = {};
      for (const k of Object.keys(DEFAULTS.alerts)) a[k] = list(str(b, k));
      await saveSetting(db, 'alerts', a, pid);
      return back();
    }
    case 'roles': {
      const roles: Record<string, string[]> = {};
      for (const r of Object.keys(s.roles)) {
        if (str(b, `delete__${r}`)) continue;
        roles[r] = ALL_PERMS.map(([p]) => p).filter((p) => str(b, `${r}__${p}`));
      }
      const nr = str(b, 'new_role').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
      if (nr && !roles[nr]) roles[nr] = ALL_PERMS.map(([p]) => p).filter((p) => str(b, `__new__${p}`));
      // Safety: someone must still be able to manage people and settings.
      const anyWith = (perm: string) => Object.values(roles).some((ps) => ps.includes(perm));
      if (!anyWith('roles.edit')) return back('At least one role must keep “Change roles and permissions”.');
      if (!roles.committee || !anyWith('people.manage') || !anyWith('settings.edit') || !anyWith('committee.view')) return back('At least one role must keep “See committee pages”, “Add and remove people” and “Change settings”, so nobody gets locked out.');
      await saveSetting(db, 'roles', roles, pid);
      return back();
    }
    case 'privacy':
      await saveSetting(db, 'privacy', { visitors_months: num(b, 'visitors_months', 84), incidents_months: num(b, 'incidents_months', 84), applications_months: num(b, 'applications_months', 24), mailing_list_note: str(b, 'mailing_list_note') || s.privacy.mailing_list_note, contacts_committee_details: b.contacts_committee_details === '1', contacts_member_details: b.contacts_member_details === '1' }, pid);
      await saveSetting(db, 'workshops', { ...s.workshops, keep_children_details_months: num(b, 'keep_children_details_months', 6) }, pid);
      return back();
    case 'google': {
      const id = folderIdFrom(str(b, 'drive_folder'));
      if (id && !/^[A-Za-z0-9_-]{10,}$/.test(id)) return back('That doesn’t look like a Drive folder link.');
      if (id === 'root') return back('Please choose a folder, not the top of your Drive.');
      await saveSetting(db, 'google', { drive_folder_id: id }, pid);
      return back(id ? 'Saved. The portal will use this folder.' : 'Saved.');
    }
    case 'website':
      await saveSetting(db, 'public_feed', { show_hours: !!str(b, 'show_hours'), show_closures: !!str(b, 'show_closures'), allowed_origins: lines(b, 'allowed_origins') }, pid);
      {
        const repo = str(b, 'repo');
        const branch = str(b, 'branch') || 'main';
        if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^[\w./-]+$/.test(branch) || branch.includes('..')) return back('The GitHub project or branch name doesn’t look right. Nothing about the website was changed.');
        const next = { repo, branch, hours_on: !!str(b, 'hours_on'), banner_days: Math.min(30, Math.max(0, Math.round(num(b, 'banner_days', 3)))) };
        await saveSetting(db, 'website', next, pid);
        if (next.hours_on && !websiteConnected(c.env)) return back('Saved. The hours will go to the website once it is connected.');
        try {
          const sent = await syncHours(c.env, { ...s, website: next });
          return back(sent ? 'Saved. The website updates in a few minutes.' : 'Saved.');
        } catch (e) {
          return back(`Saved, but the website wasn’t updated: ${e instanceof WebsiteError ? e.message : 'please try again later.'}`);
        }
      }
  }
  return c.notFound();
});
