-- One-off shifts: extra shifts on a single date (late night shopping, bus groups).
-- They sit alongside the weekly opening hours. Sign-ups use slot 'x<id>'.
CREATE TABLE IF NOT EXISTS extra_shifts (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL,
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  label TEXT NOT NULL,
  volunteers INTEGER NOT NULL DEFAULT 1,
  max INTEGER,
  note TEXT,
  public INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES people(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS extra_shifts_date ON extra_shifts (date);
