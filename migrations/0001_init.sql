-- Rain Moth Volunteer Portal — initial schema
-- All business rules live in `settings`; nothing about the gallery is hard-coded.

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,              -- JSON
  updated_by INTEGER,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  person_id INTEGER,
  device_id INTEGER,
  action TEXT NOT NULL,             -- e.g. settings.update, sale.void
  entity TEXT,
  entity_id TEXT,
  before TEXT,                      -- JSON
  after TEXT                        -- JSON
);
CREATE INDEX audit_at ON audit_log(at);

-- People: volunteers, committee, treasurer, artists. Roles are names; permissions come from settings.roles.
CREATE TABLE people (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT UNIQUE COLLATE NOCASE,
  phone TEXT,
  roles TEXT NOT NULL DEFAULT '["volunteer"]',   -- JSON array
  active INTEGER NOT NULL DEFAULT 1,
  inducted INTEGER NOT NULL DEFAULT 0,           -- signed off for solo shifts
  emergency_contact TEXT,
  pin_hash TEXT,                                  -- committee / treasurer PIN (PBKDF2)
  pin_fails INTEGER NOT NULL DEFAULT 0,
  pin_locked_until TEXT,
  tips_hidden TEXT NOT NULL DEFAULT '[]',         -- onboarding tips dismissed forever
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT
);

CREATE TABLE login_tokens (
  token_hash TEXT PRIMARY KEY,
  person_id INTEGER NOT NULL REFERENCES people(id),
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                 -- random, stored hashed in cookie? (we store sha256 of cookie value)
  person_id INTEGER NOT NULL REFERENCES people(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  elevated_until TEXT                  -- e.g. after an emailed code for bank details
);

-- Registered front-desk tablets
CREATE TABLE devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  registered_by INTEGER REFERENCES people(id),
  registered_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT,
  revoked_at TEXT,
  current_person_id INTEGER REFERENCES people(id),   -- who tapped their name
  current_since TEXT
);
CREATE TABLE device_setup_codes (
  code_hash TEXT PRIMARY KEY,
  created_by INTEGER REFERENCES people(id),
  expires_at TEXT NOT NULL,
  used_at TEXT
);

-- Roster
CREATE TABLE closures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date_from TEXT NOT NULL,             -- YYYY-MM-DD (gallery local)
  date_to TEXT NOT NULL,
  reason TEXT NOT NULL,
  show_banner INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE shift_signups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,                  -- YYYY-MM-DD
  slot TEXT NOT NULL,                  -- shift id from settings (e.g. "am")
  person_id INTEGER NOT NULL REFERENCES people(id),
  source TEXT NOT NULL DEFAULT 'self', -- self | regular | swap | coordinator
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(date, slot, person_id)
);
CREATE INDEX signups_date ON shift_signups(date);

CREATE TABLE regular_shifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL REFERENCES people(id),
  weekday INTEGER NOT NULL,            -- 0=Sun
  slot TEXT NOT NULL,
  every_weeks INTEGER NOT NULL DEFAULT 1,
  anchor_date TEXT NOT NULL,           -- first occurrence
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE time_away (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL REFERENCES people(id),
  date_from TEXT NOT NULL,
  date_to TEXT NOT NULL,
  note TEXT
);

CREATE TABLE swap_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  signup_id INTEGER NOT NULL REFERENCES shift_signups(id),
  requested_by INTEGER NOT NULL REFERENCES people(id),
  status TEXT NOT NULL DEFAULT 'open', -- open | taken | cancelled
  taken_by INTEGER REFERENCES people(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A shift as actually worked (start / end of shift on the tablet)
CREATE TABLE shift_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  slot TEXT,
  person_id INTEGER NOT NULL REFERENCES people(id),
  device_id INTEGER REFERENCES devices(id),
  started_at TEXT,
  ended_at TEXT,
  float_counted_cents INTEGER,
  cash_counted_cents INTEGER,
  cash_expected_cents INTEGER,
  eftpos_slip_cents INTEGER,
  eftpos_expected_cents INTEGER,
  diff_note TEXT,
  checklist_open TEXT,                 -- JSON of steps completed
  checklist_close TEXT,
  marked_safe_by INTEGER
);
CREATE INDEX shiftlogs_date ON shift_logs(date);

CREATE TABLE alerts_sent (
  key TEXT PRIMARY KEY,                -- e.g. notopened:2026-12-03:am
  sent_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Visitors (categories are copied as text so renames never rewrite history)
CREATE TABLE visitor_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  date TEXT NOT NULL,
  people_count INTEGER NOT NULL,
  origin TEXT NOT NULL,
  reason TEXT NOT NULL,
  enquiry TEXT,
  device_id INTEGER,
  person_id INTEGER,
  source TEXT NOT NULL DEFAULT 'tablet'  -- tablet | paper
);
CREATE INDEX visitors_date ON visitor_entries(date);

-- Messages: shift notes + committee
CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  audience TEXT NOT NULL,              -- shift | committee | volunteers (from committee)
  body TEXT NOT NULL,
  author_id INTEGER NOT NULL REFERENCES people(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  edited_at TEXT,
  done_at TEXT,
  done_by INTEGER,
  deleted_at TEXT
);
CREATE TABLE message_reads (
  message_id INTEGER NOT NULL,
  person_id INTEGER NOT NULL,
  read_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (message_id, person_id)
);

-- Knowledge base (guides are Google Docs; this indexes them)
CREATE TABLE guides (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  doc_id TEXT,                         -- Google Doc id (looked up inside the Drive folder)
  body_html TEXT,                      -- sanitised HTML shown to volunteers
  body_text TEXT,                      -- committee-written source (when not using a Google Doc)
  must_read INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  changes_note TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE guide_reads (
  guide_id INTEGER NOT NULL,
  person_id INTEGER NOT NULL,
  version INTEGER NOT NULL,
  read_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (guide_id, person_id)
);

-- Induction progress
CREATE TABLE induction_steps (
  person_id INTEGER NOT NULL,
  step TEXT NOT NULL,
  done_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (person_id, step)
);

-- Stock: artworks (one-off) and shop stock (quantity)
CREATE TABLE items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,           -- generated from settings.item_numbers
  kind TEXT NOT NULL,                  -- artwork | shop
  title TEXT NOT NULL,
  artist_id INTEGER REFERENCES people(id),
  medium TEXT,
  price_cents INTEGER,
  commission_pct REAL,
  qty INTEGER,                         -- shop stock; NULL = not tracked
  status TEXT NOT NULL DEFAULT 'in_gallery', -- in_gallery | sold | reserved | returned
  notes TEXT,
  photo_key TEXT,
  quick_tile INTEGER NOT NULL DEFAULT 0, -- show as a quick-tap tile on Sales
  dropoff_id INTEGER,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE dropoffs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  artist_id INTEGER REFERENCES people(id),
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  receipt_sent_at TEXT
);

CREATE TABLE sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  date TEXT NOT NULL,
  total_cents INTEGER NOT NULL,
  method TEXT NOT NULL,                -- cash | eftpos | voucher | mixed
  cash_received_cents INTEGER,
  change_cents INTEGER,
  voucher_code TEXT,
  voucher_cents INTEGER NOT NULL DEFAULT 0,
  eftpos_cents INTEGER NOT NULL DEFAULT 0,
  person_id INTEGER,
  device_id INTEGER,
  status TEXT NOT NULL DEFAULT 'ok',   -- ok | voided | refunded | corrected
  fixed_by INTEGER,
  fix_reason TEXT,
  fixed_at TEXT
);
CREATE INDEX sales_date ON sales(date);
CREATE TABLE sale_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id INTEGER NOT NULL REFERENCES sales(id),
  item_id INTEGER REFERENCES items(id),
  description TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  qty INTEGER NOT NULL DEFAULT 1,
  red_dot INTEGER NOT NULL DEFAULT 0,
  buyer_name TEXT,
  buyer_contact TEXT,
  collect_after TEXT,
  collected_at TEXT,
  collected_by_name TEXT
);

-- Every change to the cash tin
CREATE TABLE cash_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  kind TEXT NOT NULL,                  -- sale | refund | petty | banking | float_adjust
  amount_cents INTEGER NOT NULL,       -- + into tin, - out of tin
  ref TEXT,
  note TEXT,
  receipt_key TEXT,
  person_id INTEGER,
  device_id INTEGER
);

CREATE TABLE vouchers (
  code TEXT PRIMARY KEY,
  value_cents INTEGER NOT NULL,
  balance_cents INTEGER NOT NULL,
  sold_sale_id INTEGER,
  expires_on TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE artist_returns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  artist_id INTEGER NOT NULL,
  item_ids TEXT NOT NULL,              -- JSON
  reason TEXT,
  returned_at TEXT,
  collected_by_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE payouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  artist_id INTEGER NOT NULL,
  amount_cents INTEGER NOT NULL,
  sale_line_ids TEXT NOT NULL,         -- JSON
  paid_at TEXT,
  paid_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Artist payment details (treasurer only). Stored encrypted (AES-GCM) with a Worker secret.
CREATE TABLE artist_bank (
  person_id INTEGER PRIMARY KEY,
  account_name TEXT,
  enc_details TEXT,                    -- encrypted JSON {bsb, account}
  last4 TEXT,
  abn TEXT,
  verified_at TEXT,
  verified_by INTEGER,
  changed_at TEXT
);

-- Problems: repairs, hazards, incidents
CREATE TABLE reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,                  -- repair | hazard | incident
  description TEXT NOT NULL,
  location TEXT,
  involved TEXT,
  happened_at TEXT,
  first_aid INTEGER,
  photo_key TEXT,
  status TEXT NOT NULL DEFAULT 'open', -- open | booked | fixed | closed
  status_note TEXT,
  reported_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Workshops
CREATE TABLE workshops (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  date TEXT NOT NULL,
  start_time TEXT,
  end_time TEXT,
  places INTEGER,
  price_cents INTEGER,
  children INTEGER NOT NULL DEFAULT 0,
  tutor_id INTEGER
);
CREATE TABLE workshop_bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workshop_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  guardian TEXT,
  phone TEXT,
  notes TEXT,
  photo_consent INTEGER,
  paid INTEGER NOT NULL DEFAULT 0,
  attended INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE mailing_list (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  first_name TEXT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  postcode TEXT,
  consent_text TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  unsubscribed_at TEXT
);

-- Calls for entries + applications (from rainmoth.org)
CREATE TABLE calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  summary TEXT,
  closes_on TEXT,                      -- NULL = always open
  live INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE applications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  call_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  town TEXT,
  website TEXT,
  medium TEXT,
  works_count TEXT,
  price_range TEXT,
  statement TEXT,
  image_keys TEXT,                     -- JSON
  status TEXT NOT NULL DEFAULT 'new',  -- new | shortlisted | accepted | declined
  committee_notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Registers
CREATE TABLE wwcc (
  person_id INTEGER PRIMARY KEY,
  check_number TEXT,
  role_note TEXT,
  verified_on TEXT,
  verified_by INTEGER,
  reverify_by TEXT
);
CREATE TABLE child_safety_concerns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  body TEXT NOT NULL,
  recorded_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE keys_register (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL UNIQUE,          -- K-01
  opens TEXT NOT NULL,
  holder_id INTEGER,
  issued_on TEXT,
  signed INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'safe'  -- safe | issued | lost
);

-- Sheets mirror bookkeeping
CREATE TABLE mirror_state (
  table_name TEXT PRIMARY KEY,
  last_synced_at TEXT
);

-- Sale being built on a tablet (one per device)
CREATE TABLE sale_drafts (
  device_id INTEGER PRIMARY KEY,
  lines TEXT NOT NULL DEFAULT '[]',    -- JSON [{itemId, description, priceCents, redDot, buyerName, buyerContact, collectAfter}]
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A regular shift the volunteer dropped on one particular date (so it isn't re-added)
CREATE TABLE regular_skips (
  regular_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  PRIMARY KEY (regular_id, date)
);
