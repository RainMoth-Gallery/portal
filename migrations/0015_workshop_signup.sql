-- People can book themselves into a workshop. `signup` is the same on every place booked in one go:
-- it marks the booking as made online, and is the secret in the cancel link.
ALTER TABLE workshop_bookings ADD COLUMN signup TEXT;
