-- Counters for rate limits (sign-in codes, tablet setup codes, public forms). Old rows are cleared nightly.
CREATE TABLE rate_hits (
  key TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX rate_hits_key_at ON rate_hits (key, at);

-- Only the chair (president), treasurer and secretary can change roles: add the new
-- "roles.edit" permission to those roles if the committee has already saved its own roles list.
UPDATE settings SET value = json_insert(value, '$.president[#]', 'roles.edit')
  WHERE key = 'roles' AND json_type(value, '$.president') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(settings.value, '$.president') WHERE json_each.value = 'roles.edit');
UPDATE settings SET value = json_insert(value, '$.treasurer[#]', 'roles.edit')
  WHERE key = 'roles' AND json_type(value, '$.treasurer') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(settings.value, '$.treasurer') WHERE json_each.value = 'roles.edit');
UPDATE settings SET value = json_insert(value, '$.secretary[#]', 'roles.edit')
  WHERE key = 'roles' AND json_type(value, '$.secretary') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(settings.value, '$.secretary') WHERE json_each.value = 'roles.edit');
