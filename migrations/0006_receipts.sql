-- How the customer was given a receipt: email | paper | none (NULL = not asked yet)
ALTER TABLE sales ADD COLUMN receipt TEXT;
