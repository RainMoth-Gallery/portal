-- Sign-in codes: the sign-in email carries a 6-digit code as well as the link.
ALTER TABLE login_tokens ADD COLUMN code_hash TEXT;
ALTER TABLE login_tokens ADD COLUMN tries INTEGER NOT NULL DEFAULT 0;

-- Which optional emails a person has turned off, e.g. {"reminder":false}. Missing = on.
ALTER TABLE people ADD COLUMN email_prefs TEXT NOT NULL DEFAULT '{}';
