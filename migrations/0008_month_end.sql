-- Month-end checklist: which steps are done for each month, and by whom.
CREATE TABLE month_end (
  month TEXT NOT NULL,                 -- YYYY-MM
  step TEXT NOT NULL,
  done_by INTEGER REFERENCES people(id),
  done_at TEXT NOT NULL DEFAULT (datetime('now')),
  note TEXT,
  PRIMARY KEY (month, step)
);
