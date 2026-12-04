-- Several volunteers on one shift: join, leave, hand over and close.
ALTER TABLE shift_logs ADD COLUMN joined_as TEXT NOT NULL DEFAULT 'open';  -- open (did the opening checklist) | join | handover
ALTER TABLE shift_logs ADD COLUMN end_kind TEXT;                           -- leave | handover | close | ended_by_closer
ALTER TABLE shift_logs ADD COLUMN ended_by INTEGER;                        -- who ended it, when it wasn't the person themselves
-- Sales are recorded "by the shift": the names of everyone on shift at the time.
ALTER TABLE sales ADD COLUMN on_shift TEXT;
