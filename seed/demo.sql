-- Demo data for local testing and the committee demo (DEMO_MODE=true).
-- Never load this into the live database.

INSERT INTO people (id, name, email, phone, roles, inducted) VALUES
 (1, 'Tony Demo', 'tony@example.com', '0400 000 001', '["committee","treasurer","president","roster_coordinator","child_safe_officer","volunteer","artist"]', 1),
 (2, 'Margaret Hill', 'margaret@example.com', '0400 000 002', '["volunteer","secretary","committee"]', 1),
 (3, 'Joan Barker', 'joan@example.com', '0400 000 003', '["volunteer"]', 1),
 (4, 'Peter Nguyen', 'peter@example.com', '0400 000 004', '["volunteer"]', 1),
 (5, 'Sue Williams', 'sue@example.com', '0400 000 005', '["volunteer"]', 0),
 (6, 'Kath Morris', 'kath@example.com', NULL, '["artist"]', 0),
 (7, 'Dave Kowalski', 'dave@example.com', NULL, '["artist","volunteer"]', 1);

-- The demo tablet (its real key is unknown, so it only works through demo mode)
INSERT INTO devices (id, name, key_hash, registered_by) VALUES (1, 'Front desk tablet (demo)', 'demo-not-a-real-key', 1);


-- Roster: some shifts filled, some open
INSERT INTO shift_signups (date, slot, person_id, source) VALUES
 (date('now'), 'am', 3, 'self'), (date('now'), 'pm', 4, 'self'),
 (date('now', '+1 day'), 'am', 2, 'self'),
 (date('now', '+2 day'), 'am', 3, 'self'), (date('now', '+2 day'), 'pm', 7, 'self'),
 (date('now', '+4 day'), 'pm', 4, 'self'),
 (date('now', '+7 day'), 'am', 2, 'self'), (date('now', '+8 day'), 'pm', 3, 'self');
INSERT INTO regular_shifts (person_id, weekday, slot, every_weeks, anchor_date) VALUES (4, 6, 'am', 1, date('now', 'weekday 6'));

INSERT INTO messages (audience, body, author_id, created_at) VALUES
 ('shift', 'Kath is collecting her unsold paintings on Saturday morning — they are in the back room.', 4, datetime('now', '-20 hours')),
 ('shift', 'We are low on 20c coins for change.', 3, datetime('now', '-3 hours')),
 ('committee', 'The front door lock is sticking again.', 3, datetime('now', '-2 days'));

INSERT INTO guides (title, category, must_read, body_text, body_html) VALUES
 ('How do I open the gallery?', 'Opening & closing', 1, 'Start my shift on the tablet walks you through it.', '<p>Tap <b>Start my shift</b> on the tablet and follow each step.</p><ol><li>Read the notes from the last shift</li><li>Turn off the alarm</li><li>Lights and music on</li><li>Count the float</li><li>Open the doors</li></ol>'),
 ('What to do in an emergency', 'Emergencies', 1, '', '<h2>Fire or someone badly hurt</h2><p>Call <b>000</b> first. Then phone the roster coordinator.</p><ul><li>First aid kit: under the front desk</li><li>Fire extinguisher: by the back door</li><li>Meeting point: footpath out the front</li></ul>'),
 ('How do I sell an artwork?', 'Sales & money', 0, '', '<p>Tap <b>Sales</b>, type the item number from the back of the label (like RM-0001), then choose Cash or EFTPOS.</p><p>If the buyer will collect later, tap <b>Buyer collects later?</b> and put a red dot on the label.</p>'),
 ('Where can visitors stay?', 'Visitor info', 0, '', '<p>Brochures for local accommodation are in the rack by the door. The caravan park and motel are both on the main street.</p>');

INSERT INTO dropoffs (id, artist_id, created_by) VALUES (1, 6, 1), (2, 7, 1);
INSERT INTO items (code, kind, title, artist_id, medium, price_cents, commission_pct, qty, status, quick_tile, dropoff_id) VALUES
 ('RM-0001', 'artwork', 'River Gums at Dusk', 6, 'Oil on canvas', 85000, 25, NULL, 'in_gallery', 0, 1),
 ('RM-0002', 'artwork', 'Cliffs at Waikerie', 6, 'Watercolour', 42000, 25, NULL, 'in_gallery', 0, 1),
 ('RM-0003', 'artwork', 'Pelican Study', 7, 'Linocut', 18000, 25, NULL, 'in_gallery', 0, 2),
 ('RM-0004', 'shop', 'Greeting card', NULL, NULL, 600, 0, 40, 'in_gallery', 1, NULL),
 ('RM-0005', 'shop', 'Postcard', NULL, NULL, 300, 0, 60, 'in_gallery', 1, NULL),
 ('RM-0006', 'shop', 'Handmade ceramic mug', 7, 'Stoneware', 3500, 30, 8, 'in_gallery', 1, 2),
 ('RM-0007', 'shop', 'Tea towel', NULL, NULL, 2000, 0, 12, 'in_gallery', 1, NULL);
INSERT INTO settings (key, value) VALUES ('item_numbers', '{"prefix":"RM-","digits":4,"next":8,"voucher_prefix":"GV-","voucher_next":2}');
INSERT INTO vouchers (code, value_cents, balance_cents, expires_on) VALUES ('GV-0001', 5000, 5000, date('now', '+11 months'));

-- A little history so the committee pages have something to show
INSERT INTO visitor_entries (date, people_count, origin, reason, source) VALUES
 (date('now'), 2, 'Interstate', 'Gallery', 'tablet'), (date('now'), 1, 'Waikerie', 'Shop', 'tablet'),
 (date('now', '-1 day'), 4, 'Rest of SA', 'Visitor info', 'tablet'), (date('now', '-1 day'), 2, 'Overseas', 'Gallery', 'tablet'),
 (date('now', '-3 day'), 3, 'Riverland', 'Gallery', 'tablet'), (date('now', '-8 day'), 5, 'Interstate', 'Workshop', 'paper');

INSERT INTO sales (id, date, at, total_cents, method, eftpos_cents, person_id, device_id) VALUES (1, date('now', '-2 day'), datetime('now', '-2 days'), 18000, 'eftpos', 18000, 3, 1);
INSERT INTO sale_lines (sale_id, item_id, description, price_cents, qty, red_dot, buyer_name, buyer_contact, collect_after) VALUES (1, 3, 'RM-0003 Pelican Study', 18000, 1, 1, 'Helen Carter', '0400 111 222', date('now', '+10 day'));
UPDATE items SET status = 'reserved' WHERE code = 'RM-0003';

INSERT INTO reports (kind, description, location, status, reported_by) VALUES ('repair', 'Front door lock sticks', 'Front door', 'open', 3);
INSERT INTO calls (title, summary, closes_on) VALUES ('Summer Members Show', 'Open to all members. Up to 3 works each.', date('now', '+30 day')), ('Ongoing: local artists for the shop', 'Small works and crafts for the gallery shop.', NULL);
INSERT INTO applications (call_id, name, email, town, medium, works_count, price_range, statement) VALUES (1, 'Rosa Lee', 'rosa@example.com', 'Barmera', 'Acrylic', '3', '$200–$600', 'I paint the river at first light.');
INSERT INTO workshops (title, date, start_time, end_time, places, price_cents, children) VALUES ('Watercolour for beginners', date('now', '+3 day'), '10:00', '12:00', 10, 3000, 0), ('Kids clay day', date('now', '+10 day'), '13:00', '15:00', 8, 1500, 1);
INSERT INTO workshop_bookings (workshop_id, name, phone, paid) VALUES (1, 'Anne Smith', '0400 333 444', 1), (1, 'Bill Jones', NULL, 0);
INSERT INTO keys_register (label, opens, holder_id, issued_on, signed, status) VALUES ('K-01', 'Front door', 1, date('now', '-200 day'), 1, 'issued'), ('K-02', 'Front door', 2, date('now', '-90 day'), 1, 'issued'), ('K-03', 'Back door and store room', NULL, NULL, 0, 'safe');
INSERT INTO wwcc (person_id, check_number, verified_on, reverify_by, verified_by) VALUES (1, '1234567', date('now', '-300 day'), date('now', '+40 day'), 1);
INSERT INTO induction_steps (person_id, step) VALUES (5, 'details');

-- Membership (demo)
INSERT INTO members (member_no, name, email, phone, town, type, person_id, approved_at, meeting_date, nominated_by, seconded_by, paid_until, honorary) VALUES
 ('M-0001', 'Tony Demo', 'tony@example.com', '0400 000 001', 'Waikerie', 'ordinary', 1, '2024-02-10', '2024-02-10', 'Margaret Hill', 'Joan Barker', date('now', 'start of year', '+1 year', '-1 day'), 0),
 ('M-0002', 'Margaret Hill', 'margaret@example.com', NULL, 'Waikerie', 'ordinary', 2, '2015-03-01', '2015-03-01', NULL, NULL, NULL, 1),
 ('M-0003', 'Joan Barker', 'joan@example.com', NULL, 'Ramco', 'concession', 3, '2020-05-01', '2020-05-01', 'Margaret Hill', 'Tony Demo', date('now', 'start of year', '-1 day'), 0),
 ('M-0004', 'Dave Kowalski', 'dave@example.com', NULL, 'Waikerie', 'ordinary', 7, '2023-01-15', '2023-01-15', 'Tony Demo', 'Joan Barker', date('now', 'start of year', '+1 year', '-1 day'), 0),
 ('M-0005', 'Rosa Lee', 'rosa@example.com', NULL, 'Barmera', 'ordinary', NULL, NULL, NULL, NULL, NULL, NULL, 0);
INSERT INTO settings (key, value) VALUES ('membership', '{"member_no_next":6}') ON CONFLICT(key) DO UPDATE SET value = json_set(value, '$.member_no_next', 6);
