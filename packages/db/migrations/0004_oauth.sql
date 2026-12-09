-- Stage 3: Google and Discord sign-in (OAuth) for Maths AI accounts.
-- Adds external identity links and a short-lived OAuth flow table. Only the
-- mathsai_auth role may touch these; the student app role (mathsai_app) cannot.
-- No OAuth access/refresh tokens are ever stored; identities are matched by the
-- provider's stable subject id, never by email.

CREATE TYPE oauth_provider AS ENUM ('google', 'discord');
CREATE TYPE oauth_flow_purpose AS ENUM ('login', 'link');

-- A verified link between a Maths AI user and a provider identity.
-- subject = the provider's stable id (Google `sub`, Discord user id).
-- email_at_link is kept only for reference; it is never written back to users.email.
CREATE TABLE auth_identities (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  provider      oauth_provider NOT NULL,
  subject       text NOT NULL,
  email_at_link text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, subject)
);
CREATE INDEX auth_identities_user_idx ON auth_identities (user_id);

-- Short-lived OAuth flow state, entirely server-side.
--  handle:          opaque id carried inside the OAuth `state` parameter (so each
--                   browser tab round-trips its own handle; no shared cookie).
--  browser_binding: SHA-256 hash of the per-browser cookie secret (raw never stored).
--  user_id:         set only for 'link' flows, binding the link to that account.
--  purpose:         'login' or 'link'.
--  state/nonce/code_verifier: CSRF/PKCE material; we compare state ourselves too.
--  return_to:       same-origin path to return to (validated before use).
CREATE TABLE auth_oauth_flows (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  handle          text NOT NULL UNIQUE,
  browser_binding text NOT NULL,
  user_id         uuid REFERENCES users (id) ON DELETE CASCADE,
  purpose         oauth_flow_purpose NOT NULL,
  provider        oauth_provider NOT NULL,
  state           text NOT NULL,
  nonce           text,
  code_verifier   text NOT NULL,
  return_to       text,
  expires_at      timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_oauth_flows_browser_idx ON auth_oauth_flows (browser_binding);
CREATE INDEX auth_oauth_flows_expires_idx ON auth_oauth_flows (expires_at);

-- Grants: the auth role manages both tables. It may read/insert/delete identities
-- and manage flows. No learning-data access is added.
GRANT SELECT, INSERT, DELETE ON auth_identities TO mathsai_auth;
GRANT SELECT, INSERT, DELETE ON auth_oauth_flows TO mathsai_auth;

-- Row-level security: enabled and forced; a single policy scoped to mathsai_auth.
-- mathsai_app gets no grant and no policy, so students cannot read either table.
ALTER TABLE auth_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_identities FORCE ROW LEVEL SECURITY;
ALTER TABLE auth_oauth_flows ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_oauth_flows FORCE ROW LEVEL SECURITY;

CREATE POLICY auth_manage ON auth_identities TO mathsai_auth USING (true) WITH CHECK (true);
CREATE POLICY auth_manage ON auth_oauth_flows TO mathsai_auth USING (true) WITH CHECK (true);
