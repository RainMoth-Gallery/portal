-- What each sale line was (artwork, shop, voucher, membership, workshop, donation, custom) so reports can separate donations and workshops.
ALTER TABLE sale_lines ADD COLUMN kind TEXT;
-- Workshop places paid for at the desk: link to the sale and, for members, to the member record.
ALTER TABLE workshop_bookings ADD COLUMN member_id INTEGER;
ALTER TABLE workshop_bookings ADD COLUMN email TEXT;
ALTER TABLE workshop_bookings ADD COLUMN sale_id INTEGER;
