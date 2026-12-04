-- Membership of the Waikerie Community Arts Centre (constitution rules 6–10).
-- A member does not need a portal login: public supporters are members too.

CREATE TABLE members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_no TEXT NOT NULL UNIQUE,          -- from settings (e.g. M-0001); also the bank transfer reference
  name TEXT NOT NULL,
  email TEXT COLLATE NOCASE,
  phone TEXT,
  address TEXT,
  town TEXT,
  type TEXT NOT NULL,                      -- membership type id from settings
  person_id INTEGER REFERENCES people(id), -- linked portal login (volunteer, committee, artist), if any
  applied_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- Rule 6.5: nominated, seconded and voted on at an ordinary committee meeting
  approved_at TEXT,
  meeting_date TEXT,
  nominated_by TEXT,
  seconded_by TEXT,
  declined_at TEXT,
  paid_until TEXT,                         -- last day covered by subscriptions (YYYY-MM-DD)
  honorary INTEGER NOT NULL DEFAULT 0,     -- Rule 6.4: Honorary Life Member, exempt from fees (9.2)
  reinstate_pending INTEGER NOT NULL DEFAULT 0, -- paid after lapsing (9.3): waiting for committee to reinstate
  ended_at TEXT,                           -- resigned (7) or terminated (8)
  end_kind TEXT,                           -- resigned | terminated
  end_reason TEXT,
  notes TEXT
);
CREATE INDEX members_person ON members(person_id);
CREATE INDEX members_email ON members(email);

CREATE TABLE membership_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL REFERENCES members(id),
  amount_cents INTEGER NOT NULL,
  method TEXT NOT NULL,                    -- cash | eftpos | bank | waived
  period_from TEXT NOT NULL,
  period_to TEXT NOT NULL,
  prev_paid_until TEXT,                    -- so a refunded desk sale can be undone exactly
  paid_on TEXT NOT NULL,
  reference TEXT,
  sale_id INTEGER,
  recorded_by INTEGER,
  reversed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX mpay_member ON membership_payments(member_id);

-- Rule 10.2: particulars of membership decisions, kept with the register
CREATE TABLE member_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL REFERENCES members(id),
  kind TEXT NOT NULL,                      -- applied | approved | declined | paid | resigned | terminated | reinstated | honorary | lapsed | updated | reversed
  note TEXT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  by_person INTEGER
);
CREATE INDEX mevents_member ON member_events(member_id);
