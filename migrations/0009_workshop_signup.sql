-- Public sign-up page for each workshop (portal.rainmoth.org/workshops/<id>) and a CSV export of the list.
ALTER TABLE workshops ADD COLUMN description TEXT;
ALTER TABLE workshops ADD COLUMN signup_open INTEGER NOT NULL DEFAULT 1;
-- Where each booking came from: 'website' (public sign-up page), 'committee', 'desk' or 'walkin'.
ALTER TABLE workshop_bookings ADD COLUMN source TEXT;
-- Child's age, for children's workshops.
ALTER TABLE workshop_bookings ADD COLUMN age TEXT;
