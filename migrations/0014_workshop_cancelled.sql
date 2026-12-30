-- A removed workshop is kept, so its bookings and the money taken for them aren't lost.
ALTER TABLE workshops ADD COLUMN cancelled_at TEXT;
