-- "Update the website": changes to rainmoth.org made in the portal.
CREATE TABLE IF NOT EXISTS website_changes (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'event',
  action TEXT NOT NULL,                      -- add | edit | remove
  status TEXT NOT NULL DEFAULT 'draft',      -- draft | waiting | publishing | published | declined | undone
  title TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',           -- the answers so far (JSON)
  rev INTEGER NOT NULL DEFAULT 1,            -- goes up on every edit, so nobody approves something they haven't seen
  path TEXT,                                 -- the website file
  before_text TEXT,                          -- the file before this change (null = new)
  after_text TEXT,                           -- the file after this change (null = removed)
  photo_key TEXT,                            -- new photo waiting in R2
  image_path TEXT,                           -- photo file this change added to the website
  note TEXT,                                 -- why it wasn't used
  created_by INTEGER REFERENCES people(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_by INTEGER REFERENCES people(id),
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS website_changes_status ON website_changes (status, updated_at);
-- Small facts about the connection: last hours sent, last problem, when the key runs out.
CREATE TABLE IF NOT EXISTS website_state (key TEXT PRIMARY KEY, value TEXT);
