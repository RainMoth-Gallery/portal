-- Wrong PIN attempts are counted per tablet, so one person's mistakes can't lock the whole committee out.
ALTER TABLE devices ADD COLUMN pin_fails INTEGER NOT NULL DEFAULT 0;
ALTER TABLE devices ADD COLUMN pin_locked_until TEXT;
