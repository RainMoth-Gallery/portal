/** @jsxImportSource hono/jsx */
// Public sign-up page for each workshop: portal.rainmoth.org/workshops/<id>.
// The committee copies the link into the newsletter or the website. No sign-in needed.
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../env';
import { render, form, msg } from '../lib/page';
import { PhoneShell, Flash } from '../views/ui';
import { sendTemplate } from '../lib/email';
import { money } from '../lib/money';
import { prettyDate, prettyTime, today } from '../lib/time';
import { audit } from '../lib/audit';

export const workshopsPublic = new Hono<AppEnv>();

type Workshop = {
  id: number; title: string; date: string; start_time: string | null; end_time: string | null; places: number | null;
  price_cents: number | null; children: number; description: string | null; signup_open: number; booked: number;
};

export function workshopWhen(w: { date: string; start_time: string | null; end_time: string | null }): string {
  const t = w.start_time ? `, ${prettyTime(w.start_time)}${w.end_time ? ` to ${prettyTime(w.end_time)}` : ''}` : '';
  return `${prettyDate(w.date, true)}${t}`;
}

async function load(c: Context<AppEnv>, id: number): Promise<Workshop | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  return c.env.DB.prepare('SELECT w.*, (SELECT COUNT(*) FROM workshop_bookings b WHERE b.workshop_id = w.id) AS booked FROM workshops w WHERE w.id = ?').bind(id).first<Workshop>();
}

/** Why sign-up is closed, or null if it is open. */
function closedReason(c: Context<AppEnv>, w: Workshop): string | null {
  const s = c.get('settings');
  const contact = s.gallery.phone ? `call ${s.gallery.phone} or email ${s.gallery.email}` : `email ${s.gallery.email}`;
  if (w.date < today(s.gallery.timezone)) return 'This workshop has already been held.';
  if (!w.signup_open) return `Registrations for this workshop are closed. To ask about a place, please ${contact}.`;
  if (w.places != null && w.places > 0 && w.booked >= w.places) return `This workshop is full. To go on the waiting list, please ${contact}.`;
  return null;
}

const notFound = (c: Context<AppEnv>) =>
  render(c, 'Workshop not found', (
    <PhoneShell label="Workshops">
      <h1>Workshop not found</h1>
      <p>This link may be out of date. See what's on at <a href={c.get('settings').gallery.website}>{c.get('settings').gallery.website.replace(/^https?:\/\//, '')}</a>.</p>
    </PhoneShell>
  ), 404);

workshopsPublic.get('/thanks', (c) =>
  render(c, 'Thank you', (
    <PhoneShell label="Workshops">
      <div class="stack-lg center" style="padding-top:40px">
        <div class="done-icon" aria-hidden="true">✓</div>
        <h1>You're registered</h1>
        <p>We've emailed you the details. To register someone else, go back and fill in the form again.</p>
        <a class="btn" href={c.get('settings').gallery.website}>Back to the gallery website</a>
      </div>
    </PhoneShell>
  )),
);

workshopsPublic.get('/:id', async (c) => {
  const s = c.get('settings');
  const w = await load(c, Number(c.req.param('id')));
  if (!w) return notFound(c);
  const closed = closedReason(c, w);
  const left = w.places ? Math.max(0, w.places - w.booked) : null;
  return render(c, w.title, (
    <PhoneShell label="Workshops" footer={<>{s.gallery.name} · {s.gallery.organisation}</>}>
      <span class="eyebrow">{workshopWhen(w)}</span>
      <h1>{w.title}</h1>
      <p class="muted">{w.price_cents ? money(w.price_cents) : 'Free'}{left != null && !closed ? ` · ${left} place${left === 1 ? '' : 's'} left` : ''}</p>
      {w.description ? w.description.split(/\n{2,}/).map((para) => <p>{para}</p>) : null}
      {w.children ? <p class="notice">This is a children's workshop. A parent or guardian must stay for the whole workshop.</p> : null}
      <Flash msg={msg(c)} kind="warn" />
      {closed ? <p class="notice notice-warn">{closed}</p> : (
        <form method="post" action={`/workshops/${w.id}`} class="stack">
          <h2>Register</h2>
          <label class="field">{w.children ? "Child's name" : 'Your name'}<input name="name" required autocomplete={w.children ? 'off' : 'name'} maxlength={100} /></label>
          {w.children ? <>
            <label class="field">Child's age<input name="age" inputmode="numeric" required maxlength={10} autocomplete="off" /></label>
            <label class="field">Parent or guardian's name<input name="guardian" required autocomplete="name" maxlength={100} /></label>
          </> : null}
          <label class="field">Email<input type="email" name="email" required autocomplete="email" maxlength={200} /></label>
          <label class="field">Phone<input name="phone" inputmode="tel" required autocomplete="tel" maxlength={30} /></label>
          <label class="field">Anything we should know? (optional)<textarea name="notes" rows={3} maxlength={1000} placeholder="For example access needs" /></label>
          <label class="check"><input type="checkbox" name="photo_consent" value="1" />{w.children ? 'Photos of my child at the workshop may be used on the gallery website and social media' : 'Photos of me at the workshop may be used on the gallery website and social media'}</label>
          <label class="check"><input type="checkbox" name="friends" value="1" />{s.privacy.mailing_list_note}</label>
          <div aria-hidden="true" style="position:absolute;left:-5000px"><label>Leave empty<input name="website_url_confirm" tabindex={-1} autocomplete="off" /></label></div>
          <p class="small muted">Registering more than one person? Fill in the form once for each person.</p>
          <button class="btn btn-primary btn-big">Register</button>
        </form>
      )}
    </PhoneShell>
  ));
});

workshopsPublic.post('/:id', async (c) => {
  const s = c.get('settings');
  const db = c.env.DB;
  const id = Number(c.req.param('id'));
  const f = await form(c);
  if (f.website_url_confirm) return c.redirect('/workshops/thanks'); // spam trap
  const w = await load(c, id);
  if (!w) return notFound(c);
  const back = (m: string) => c.redirect(`/workshops/${w.id}?msg=${encodeURIComponent(m)}`);
  const closed = closedReason(c, w);
  if (closed) return back(closed);
  const cut = (k: string, n: number) => (f[k] ?? '').slice(0, n);
  const name = cut('name', 100);
  const email = cut('email', 200).toLowerCase();
  const phone = cut('phone', 30);
  const guardian = w.children ? cut('guardian', 100) : '';
  const age = w.children ? cut('age', 10) : '';
  if (!name || !phone || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || (w.children && (!guardian || !age))) {
    return back('Please fill in every field marked as needed, with a valid email address.');
  }
  // The same person sent twice (double tap or back button): don't book twice.
  const dup = await db.prepare('SELECT 1 FROM workshop_bookings WHERE workshop_id = ? AND email = ? AND name = ? COLLATE NOCASE').bind(w.id, email, name).first();
  if (dup) return c.redirect('/workshops/thanks');
  // Simple flood limit per email address.
  const recent = await db.prepare(`SELECT COUNT(*) AS n FROM workshop_bookings WHERE email = ? AND created_at > datetime('now', '-1 hour')`).bind(email).first<{ n: number }>();
  if ((recent?.n ?? 0) >= 6) return back('We have received several registrations from this email address. Please contact the gallery to add more.');

  const res = await db.prepare(`INSERT INTO workshop_bookings (workshop_id, name, guardian, age, phone, email, notes, photo_consent, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'website')`)
    .bind(w.id, name, guardian || null, age || null, phone, email, cut('notes', 1000) || null, f.photo_consent ? 1 : 0).run();
  await audit(db, { personId: null, action: 'workshop.register', entity: 'workshop_booking', entityId: res.meta.last_row_id, after: { workshop: w.id } });

  if (f.friends) {
    await db.prepare(`INSERT INTO mailing_list (first_name, email, consent_text, source) VALUES (?, ?, ?, 'workshop') ON CONFLICT(email) DO UPDATE SET unsubscribed_at = NULL, consent_text = excluded.consent_text`)
      .bind((guardian || name).split(' ')[0] || null, email, s.privacy.mailing_list_note).run();
  }

  const payment = w.price_cents ? `The cost is ${money(w.price_cents)}. ${s.workshops.payment_note}` : 'This workshop is free.';
  await sendTemplate(c.env, s, email, 'workshop_registered', {
    name: (guardian || name).split(' ')[0],
    who: guardian ? name : 'yourself',
    workshop: w.title,
    when: workshopWhen(w),
    payment,
  });
  return c.redirect('/workshops/thanks');
});
