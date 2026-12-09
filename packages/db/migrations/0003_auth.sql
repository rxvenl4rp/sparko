-- Stage 2: authentication infrastructure.
-- Adds sessions and single-use tokens, an email_verified timestamp, and a
-- dedicated least-privilege role (mathsai_auth) for the small set of operations
-- that legitimately need cross-user access (look up a user by email at login,
-- create an account, manage sessions and tokens). The student request role
-- (mathsai_app) is given no access to these tables at all.

-- Users gain an email-verified marker. password_hash already exists (Stage 1).
ALTER TABLE users ADD COLUMN email_verified_at timestamptz;

CREATE TYPE token_kind AS ENUM ('EMAIL_VERIFICATION', 'PASSWORD_RESET', 'PARENTAL_CONSENT');

-- Server-side sessions. The cookie carries a random token; we store only its
-- SHA-256 hash, so a database leak does not reveal usable session tokens.
CREATE TABLE sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash   text NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

-- Single-use, expiring tokens for email verification, password reset and
-- parental consent. Only the hash is stored. `sent_to` is the address the token
-- was emailed to (the user's email, or a parent's email for consent).
CREATE TABLE auth_tokens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind        token_kind NOT NULL,
  token_hash  text NOT NULL UNIQUE,
  sent_to     text NOT NULL,
  expires_at  timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_tokens_user_kind_idx ON auth_tokens (user_id, kind);

-- ---------------------------------------------------------------------------
-- Least-privilege auth role
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mathsai_auth') THEN
    CREATE ROLE mathsai_auth NOLOGIN;
  END IF;
END
$$;

-- The auth role can manage accounts, sessions and tokens. It does NOT get
-- blanket access to learning data: only what the sign-up/sign-in flows touch.
-- Users: column-restricted so the auth role can never change security-sensitive
-- identity fields. It can read all columns, create an account (role/status fall
-- back to their safe defaults STUDENT/PENDING because they are NOT grantable
-- here), and update only the fields the sign-up/sign-in flows need. It cannot
-- change `role` (no privilege escalation), `age_band` (no consent bypass),
-- `email` or `id`.
GRANT SELECT ON users TO mathsai_auth;
GRANT INSERT (email, password_hash, age_band, display_name, school_id) ON users TO mathsai_auth;
GRANT UPDATE (password_hash, email_verified_at, status, school_id, updated_at) ON users TO mathsai_auth;
GRANT SELECT, INSERT, UPDATE, DELETE ON sessions TO mathsai_auth;
GRANT SELECT, INSERT, UPDATE ON auth_tokens TO mathsai_auth;
GRANT SELECT, INSERT ON consent_records TO mathsai_auth;
GRANT SELECT, INSERT ON student_profiles TO mathsai_auth;
GRANT SELECT ON schools TO mathsai_auth;

-- New tables carry row-level security too. Only the auth role has a policy;
-- the student app role has neither grant nor policy, so it cannot touch them.
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE auth_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_tokens FORCE ROW LEVEL SECURITY;

CREATE POLICY auth_manage ON sessions TO mathsai_auth USING (true) WITH CHECK (true);
CREATE POLICY auth_manage ON auth_tokens TO mathsai_auth USING (true) WITH CHECK (true);

-- Role-specific policies that let the auth role operate across users for the
-- account tables. These are additive (permissive policies are OR-ed), so the
-- student policies from migration 0002 are unchanged: mathsai_app still sees
-- only its own rows. These extra policies apply ONLY to mathsai_auth.
CREATE POLICY auth_users ON users TO mathsai_auth USING (true) WITH CHECK (true);
CREATE POLICY auth_profiles ON student_profiles TO mathsai_auth USING (true) WITH CHECK (true);
CREATE POLICY auth_consent ON consent_records TO mathsai_auth USING (true) WITH CHECK (true);
