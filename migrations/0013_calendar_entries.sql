-- One thing added with "Add to calendar" that makes several records (a full event: website page,
-- bookings, volunteer shift). This row links them so they can be shown, changed and removed together.
CREATE TABLE IF NOT EXISTS calendar_entries (
  id INTEGER PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,                -- from the check page, so saving twice makes one entry
  title TEXT NOT NULL,
  date TEXT NOT NULL,
  start TEXT NOT NULL,
  "end" TEXT NOT NULL,
  type TEXT NOT NULL,
  change_id INTEGER,                         -- website_changes: the latest change to the event page
  workshop_id INTEGER,                       -- bookings
  shift_id INTEGER,                          -- extra_shifts: volunteers
  created_by INTEGER REFERENCES people(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
