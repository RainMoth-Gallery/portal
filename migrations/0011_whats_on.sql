-- "What's on" notes: context for a day or a run of days (Christmas pageant in town, a workshop).
CREATE TABLE IF NOT EXISTS day_notes (
  id INTEGER PRIMARY KEY,
  date_from TEXT NOT NULL,
  date_to TEXT NOT NULL,
  text TEXT NOT NULL,
  created_by INTEGER REFERENCES people(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS day_notes_dates ON day_notes (date_to, date_from);
