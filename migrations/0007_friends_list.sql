-- Friends of the Rain Moth (the newsletter list): record where each person signed up.
ALTER TABLE mailing_list ADD COLUMN source TEXT;
UPDATE mailing_list SET source = 'tablet' WHERE source IS NULL;
