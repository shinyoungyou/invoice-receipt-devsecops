-- Schema v2: studio staff accounts, their login sessions, and the client's
-- email address for sending the payment link.
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(email) BETWEEN 3 AND 254),
  display_name TEXT NOT NULL CHECK (length(trim(display_name)) > 0),
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

-- Only a SHA-256 hash of each session token is stored, so a copy of the
-- database cannot be used to sign in as anyone.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
) STRICT;
CREATE INDEX sessions_user_id_idx ON sessions(user_id);

-- Nullable so invoices created before v2 stay valid; new invoices require it.
ALTER TABLE invoices ADD COLUMN customer_email TEXT
  CHECK (customer_email IS NULL OR length(customer_email) BETWEEN 3 AND 254);
ALTER TABLE invoices ADD COLUMN payment_link_sent_at TEXT;
