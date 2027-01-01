# Rain Moth Gallery — Volunteer Portal

The volunteer portal for Rain Moth Gallery (Waikerie Community Arts Centre Inc.).
It runs at **portal.rainmoth.org** (one sign-in for volunteers, artists and the committee) as its own
Cloudflare Worker, separate from the
public website (rainmoth.org, Astro + Pages CMS).

- **Phones** (every volunteer): roster, my shifts, swaps, messages, guides.
- **Front desk tablet** (registered by the committee): start/end shift, visitors, sales, collections,
  problems, petty cash, workshops, mailing list. Drop-off, fixing a sale and banking need a committee
  or treasurer PIN.
- **Committee** (any device once signed in), one menu item per job:
  - **To do**: everything waiting for someone, each with the button that deals with it, plus the roster and messages.
  - **Roster**: month calendar (a year back and a year ahead; regular shifts past the sign-up weeks are shown as expected, not booked) or a list of everything coming up; change or remove anything, bookings, close today, Add to calendar (closed days, extra volunteers, extra opening hours, notes, full events with bookings), website.
  - **People**: everyone in one list (logins and members), one page per person, members, Friends of the Rain Moth
    (the newsletter list), phone list, gallery tablets.
  - **Artists and stock**: stock, artist applications, shop items.
  - **Money**: cash tin, artist payments, takings differences, gift vouchers.
  - **Records**: maintenance and incidents, VIO and AGM reports, registers, register of members, change history.
  - **Settings**: set-once things, in groups.
  - A search box finds people, member numbers and item numbers.
- **Artists**: their own work, statements and payment details.
- **The public**: workshop sign-up at `/workshops/<id>` (no sign-in, paid at the gallery), linked from
  rainmoth.org's "Book a place". The confirmation email has a cancel link.
- **Website feed**: rainmoth.org reads hours, closures and open calls; the application form posts here.

Everything the committee might want to change — hours, shifts, closures, item numbers, checklists,
visitor categories, email wording, alert recipients, roles and permissions, guides, the Drive
folder — is a **setting in the portal**, not code.

## How it's built

One small codebase, deliberately boring so it's easy to look after:

| Part | What it is |
| --- | --- |
| [Hono](https://hono.dev) | Web framework. Pages are rendered on the server (`.tsx` files) — no front-end build. |
| Cloudflare Workers | Hosting. Free tier is plenty for a gallery. |
| Cloudflare D1 | The database (SQLite). **The master copy of all data.** |
| Cloudflare R2 | Photos, receipts and application images. |
| Google Sheets | A read-only copy of the data for the committee, refreshed every 15 minutes. |
| Resend | Sends email from volunteers@rainmoth.org. |

```
src/index.tsx          app entry, routes, scheduled jobs hook
src/routes/            phone.tsx, desk.tsx, sales.tsx, committee.tsx, settings.tsx, artist.tsx, public.tsx, auth.tsx
src/lib/               settings, roster rules, money, item numbers, email, Google, auth, jobs
src/views/ui.tsx       shared page pieces
migrations/            database tables
seed/demo.sql          demo data (local only)
public/styles.css      all styling
```

## Run it on your computer

Needs Node 20+.

```bash
npm install
cp .dev.vars.example .dev.vars        # then fill in SESSION_SECRET and BANK_ENC_KEY (see below)
npm run db:migrate:local
npm run db:seed:local                 # demo people, roster, items
npm run dev                           # http://localhost:8787
```

With `DEMO_MODE=true` in `.dev.vars` you don't need to sign in: you're the demo committee member,
the browser acts as the front desk tablet, PIN screens accept any 4 digits, and each page shows a
small note saying who will really be able to see it.

Emails aren't sent locally unless `RESEND_API_KEY` is set — they're printed in the terminal.

To try the scheduled jobs: `npx wrangler dev --test-scheduled`, then open
`http://localhost:8787/__scheduled`.

Checks: `npm run typecheck` and `npm test`.

## Going live (one-off setup)

### 1. Cloudflare

```bash
npx wrangler login
npx wrangler d1 create rainmoth-portal            # paste the database_id into wrangler.jsonc
npx wrangler r2 bucket create rainmoth-portal-uploads
npm run db:migrate:remote
```

In `wrangler.jsonc` set `BASE_URL` to `https://portal.rainmoth.org` and keep `DEMO_MODE` as `"false"`.

Secrets:

```bash
# Make two random values (works on Windows, Mac and Linux):
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"      # for SESSION_SECRET
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # for BANK_ENC_KEY — keep a copy somewhere safe

npx wrangler secret put SESSION_SECRET     # paste the value when asked
npx wrangler secret put BANK_ENC_KEY
npx wrangler secret put RESEND_API_KEY
```

Deploy with `npm run deploy`. The custom domain `portal.rainmoth.org` is in `wrangler.jsonc`,
so the deploy connects it.

### 2. Email from volunteers@rainmoth.org

1. Create a free [Resend](https://resend.com) account, add the domain `rainmoth.org`, and add the
   DNS records it shows (SPF, DKIM) in Cloudflare DNS.
2. Add a DMARC record: `_dmarc.rainmoth.org` TXT `v=DMARC1; p=none; rua=mailto:volunteers@rainmoth.org`
   (tighten to `p=quarantine` after a few weeks of clean reports).
3. Create an API key with "sending access" for rainmoth.org and save it as `RESEND_API_KEY`.
4. So replies reach a person: Cloudflare › Email › Email Routing › route `volunteers@rainmoth.org`
   to the coordinator's inbox.

### 3. Google Drive and Sheets (optional but recommended)

1. In Google Cloud Console create a project, enable **Google Drive API** and **Google Sheets API**,
   set up the OAuth consent screen (External), and create an OAuth client (type "Web application")
   with `https://developers.google.com/oauthplayground` as an authorised redirect URI.
   **Set the consent screen's publishing status to "In production"** before getting the token —
   while it is "Testing", Google's refresh tokens stop working after 7 days.
2. Use the [OAuth Playground](https://developers.google.com/oauthplayground) with your own client
   ID/secret and the scope `https://www.googleapis.com/auth/drive` to get a refresh token for the
   Google account that will own the files.
3. Save `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `GOOGLE_REFRESH_TOKEN` as secrets.
4. In Google Drive make **one folder** for the portal. In the portal go to
   **Committee › Settings › Google Drive and Sheets** and paste the folder's link.

The portal only ever works inside that folder. It creates `Data/Rain Moth Portal data` (the Sheets
copy) and reads guide Docs from `Guides/`. To move to the gallery's own Google account later,
connect that account's refresh token and paste the new folder link — nothing in the code changes.

### 4. First people and the tablet

1. Add the first committee member directly (once):
   ```bash
   npx wrangler d1 execute rainmoth-portal --remote --command \
     "INSERT INTO people (name, email, roles, inducted) VALUES ('Your Name', 'you@example.com', '[\"committee\",\"volunteer\"]', 1)"
   ```
2. Sign in at portal.rainmoth.org with that email. Add everyone else under **Committee › People › Add someone**
   (a welcome email with a sign-in link goes to each). Set each committee member's 4-digit PIN on their page.
3. Tablet: **Committee › People › Tablets › Set up a new tablet** gives a 6-digit code. On the tablet open
   `portal.rainmoth.org/desk/setup` and enter it. If the tablet is lost, revoke it on the same page.

### 5. Website (rainmoth.org)

- Hours and closures: `GET https://portal.rainmoth.org/api/public/hours`
- Open calls: `GET https://portal.rainmoth.org/api/public/calls`
- Application form: `POST https://portal.rainmoth.org/api/public/apply` (multipart form; fields
  `call_id, name, email, phone, town, website, medium, works_count, price_range, statement, images`
  (up to 6), plus an empty hidden `website_url_confirm` as a spam trap). Add a Cloudflare Turnstile
  widget and the `TURNSTILE_SECRET` secret to switch on the spam check.

Only the origins listed in **Settings › Website feed** can read the feed from a browser.

## Safety notes

- Sign-in is by emailed link (no passwords). Sessions last 90 days; removing someone signs them out everywhere.
- The front desk screens only work on a registered tablet. Phones are refused.
- PINs are hashed; 5 wrong tries locks that PIN for 15 minutes.
- Artist bank details are encrypted with `BANK_ENC_KEY`; only the last 4 digits are ever shown.
- Every change is recorded in **Settings › Change history**.
- Old visitor tallies, incidents, declined applications and children's workshop contact details are
  cleared on the schedule set in **Settings › Privacy**.
- The alarm code is never stored in the portal.

## Not built yet

- Barcode scanner and label printer (on hold). Item numbers are typed for now.
- Offline mode. If the internet drops, use the paper backup sheets and enter them later
  (Visitors › Enter a paper tally).

## Website changes (rainmoth.org)
The committee adds events with Roster > Add to calendar, and changes or removes them by opening them on the calendar or list. "Website changes" on those views (`/website`) lists the last 30 days, with Undo, and anything not finished. The portal saves the website's own files to GitHub in one commit, and the website rebuilds itself. Settings > Website turns on sending opening hours and closures (`src/data/portal-hours.json` in the website project).
Signs in as a GitHub App owned by the RainMoth-Gallery organisation (Contents read and write, installed on the website project only). Secrets: `GITHUB_APP_ID`, and `GITHUB_APP_KEY` (the whole .pem file; it does not expire). The website's history is public, so commit messages never carry volunteers' names.

## Design

Follow [DESIGN.md](DESIGN.md) for every screen.
