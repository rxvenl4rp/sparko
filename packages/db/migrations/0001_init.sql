-- Maths AI — initial schema
-- Assignment-based model. Every student-owned row carries owner_id so that
-- access can always be scoped to one student (see 0002 for row-level security).
-- Data minimisation: we store an age band, not a date of birth, and no home
-- address or phone number.


-- ---------------------------------------------------------------------------
-- Enumerated types
-- ---------------------------------------------------------------------------
CREATE TYPE user_role        AS ENUM ('STUDENT', 'ADULT_LEARNER', 'ADMIN');
CREATE TYPE age_band         AS ENUM ('UNDER_13', 'AGE_13_17', 'ADULT');
CREATE TYPE account_status   AS ENUM ('ACTIVE', 'SUSPENDED', 'PENDING');
CREATE TYPE assignment_status AS ENUM ('PENDING', 'PROCESSING', 'PARTIAL', 'COMPLETED', 'FAILED');
CREATE TYPE question_status  AS ENUM ('PENDING', 'PROCESSING', 'SOLVED', 'FAILED');
CREATE TYPE job_state        AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED');
CREATE TYPE solution_step_kind AS ENUM ('HINT', 'STEP', 'FINAL');
CREATE TYPE consent_type     AS ENUM ('PARENTAL');
CREATE TYPE connector_link_status AS ENUM ('LINKED', 'DISABLED', 'ERROR');

-- ---------------------------------------------------------------------------
-- Schools (no student PII)
-- ---------------------------------------------------------------------------
CREATE TABLE schools (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  urn        text UNIQUE,                       -- optional GIAS Unique Reference Number
  name       text NOT NULL,
  postcode   text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX schools_name_idx ON schools (name);

-- ---------------------------------------------------------------------------
-- Connector registry (defense in depth: Sparx seeded disabled)
-- ---------------------------------------------------------------------------
CREATE TABLE connectors (
  key         text PRIMARY KEY,                 -- 'manual', 'sparx', ...
  label       text NOT NULL,
  enabled     boolean NOT NULL DEFAULT false,
  dev_only    boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Users: the minimum needed to run an account
-- ---------------------------------------------------------------------------
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  password_hash text,                           -- filled in Stage 2; null until then
  role          user_role NOT NULL DEFAULT 'STUDENT',
  age_band      age_band NOT NULL,
  display_name  text NOT NULL,
  school_id     uuid REFERENCES schools (id) ON DELETE SET NULL,
  status        account_status NOT NULL DEFAULT 'PENDING',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
-- Email is unique case-insensitively, enforced with a lower() expression index.
CREATE UNIQUE INDEX users_email_lower_key ON users (lower(email));
CREATE INDEX users_school_idx ON users (school_id);

-- Student learning profile (kept minimal and separate from the account row)
CREATE TABLE student_profiles (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  year_group smallint,                          -- optional, e.g. 7..13
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT year_group_range CHECK (year_group IS NULL OR year_group BETWEEN 1 AND 15)
);

-- Parental consent, recorded only where legally required (under-13s)
CREATE TABLE consent_records (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  type       consent_type NOT NULL,
  method     text NOT NULL,                     -- how consent was obtained
  granted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX consent_user_idx ON consent_records (user_id);

-- Link between a user and an external learning platform.
-- Stores only an opaque reference and status — never passwords, tokens or cookies.
CREATE TABLE connector_links (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  connector_key text NOT NULL REFERENCES connectors (key),
  external_ref  text,                           -- opaque id from the platform; no secrets
  status        connector_link_status NOT NULL DEFAULT 'LINKED',
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, connector_key)
);
CREATE INDEX connector_links_user_idx ON connector_links (user_id);

-- ---------------------------------------------------------------------------
-- Assignments and questions (owner_id scopes every row to one student)
-- ---------------------------------------------------------------------------
CREATE TABLE assignments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  connector_key text NOT NULL REFERENCES connectors (key),
  external_id   text,                           -- id within the source platform, if any
  title         text NOT NULL,
  subject       text,
  due_at        timestamptz,
  status        assignment_status NOT NULL DEFAULT 'PENDING',
  question_count integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, connector_key, external_id)
);
CREATE INDEX assignments_owner_idx ON assignments (owner_id);
CREATE INDEX assignments_owner_status_idx ON assignments (owner_id, status);

CREATE TABLE questions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL REFERENCES assignments (id) ON DELETE CASCADE,
  owner_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  position      integer NOT NULL,
  prompt        text NOT NULL,
  status        question_status NOT NULL DEFAULT 'PENDING',
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (assignment_id, position)
);
CREATE INDEX questions_owner_idx ON questions (owner_id);
CREATE INDEX questions_assignment_idx ON questions (assignment_id);

-- One solution per question. Final answer here; the step-by-step working and
-- the hint-first reveal live in solution_steps.
CREATE TABLE solutions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id  uuid NOT NULL UNIQUE REFERENCES questions (id) ON DELETE CASCADE,
  owner_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  provider_key text NOT NULL,                   -- which AI provider produced it
  final_answer text NOT NULL,
  verified     boolean NOT NULL DEFAULT false,  -- checked by a CAS (Stage 6)
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX solutions_owner_idx ON solutions (owner_id);

CREATE TABLE solution_steps (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  solution_id uuid NOT NULL REFERENCES solutions (id) ON DELETE CASCADE,
  owner_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  position    integer NOT NULL,
  kind        solution_step_kind NOT NULL,      -- HINT first, then STEP(s), then FINAL
  content     text NOT NULL,
  UNIQUE (solution_id, position)
);
CREATE INDEX solution_steps_owner_idx ON solution_steps (owner_id);

-- ---------------------------------------------------------------------------
-- Processing jobs (status/progress; idempotency for the Stage 5 queue)
-- ---------------------------------------------------------------------------
CREATE TABLE processing_jobs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id     uuid NOT NULL REFERENCES questions (id) ON DELETE CASCADE,
  owner_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  state           job_state NOT NULL DEFAULT 'QUEUED',
  attempts        integer NOT NULL DEFAULT 0,
  last_error      text,
  idempotency_key text NOT NULL UNIQUE,         -- stops a question being processed twice
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX processing_jobs_owner_idx ON processing_jobs (owner_id);
CREATE INDEX processing_jobs_question_idx ON processing_jobs (question_id);

-- ---------------------------------------------------------------------------
-- Bookwork history: Maths AI's own record of a student's answers/working,
-- grouped by a bookwork code. NOT harvested from any external platform.
-- ---------------------------------------------------------------------------
CREATE TABLE bookwork_entries (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  assignment_id  uuid REFERENCES assignments (id) ON DELETE SET NULL,
  code           text NOT NULL,                 -- the bookwork code it belongs to
  question_label text NOT NULL,
  answer         text NOT NULL,
  saved_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, code, question_label)
);
CREATE INDEX bookwork_owner_code_idx ON bookwork_entries (owner_id, code);

-- ---------------------------------------------------------------------------
-- Audit log (no IP addresses; minimal by design)
-- ---------------------------------------------------------------------------
CREATE TABLE audit_logs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id    uuid REFERENCES users (id) ON DELETE SET NULL,
  action      text NOT NULL,
  entity_type text NOT NULL,
  entity_id   uuid,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_actor_idx ON audit_logs (actor_id);

-- Seed the connector registry. Manual entry is a dev-only testing tool;
-- Sparx is present but disabled until written permission is recorded.
INSERT INTO connectors (key, label, enabled, dev_only) VALUES
  ('manual', 'Manual entry (development only)', true,  true),
  ('sparx',  'Sparx Maths',                     false, false);

