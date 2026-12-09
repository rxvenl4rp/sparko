-- Row-Level Security: a database-level guarantee that one student can never
-- read or write another student's rows, even if the application layer has a bug.
--
-- The application runs as the non-privileged role `mathsai_app` and, at the start
-- of each request/transaction, sets:
--     SET LOCAL app.current_user_id = '<the authenticated user id>';
-- Every policy below compares owner_id (or id, for users) to that setting.
-- If the setting is missing, current_setting(..., true) returns NULL and no rows
-- match, so an unscoped connection sees nothing.
--
-- FORCE ROW LEVEL SECURITY makes the policies apply even to the table owner, so
-- the app role cannot bypass them. A separate superuser/migration role (not used
-- for request handling) is what runs migrations and admin tasks.


-- Application role used for all request handling. NOLOGIN here; the deployment
-- grants LOGIN and a password out of band (never stored in the repo).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mathsai_app') THEN
    CREATE ROLE mathsai_app NOLOGIN;
  END IF;
END
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  users, student_profiles, consent_records, connector_links,
  assignments, questions, solutions, solution_steps,
  processing_jobs, bookwork_entries
TO mathsai_app;
-- Audit log is append-only for the app role: it may write entries but never
-- read, change or delete them. Reading audit history is an admin/privileged task.
GRANT INSERT ON audit_logs TO mathsai_app;
-- Reference data the app reads but does not own.
GRANT SELECT ON schools, connectors TO mathsai_app;

-- Helper: the current user id from the session setting (NULL if unset).
CREATE OR REPLACE FUNCTION app_current_user_id() RETURNS uuid
  LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.current_user_id', true), '')::uuid $$;

-- Enable + force RLS on every student-owned table.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'users','student_profiles','consent_records','connector_links',
    'assignments','questions','solutions','solution_steps',
    'processing_jobs','bookwork_entries','audit_logs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', t);
  END LOOP;
END
$$;

-- users: a user sees only their own row.
CREATE POLICY users_self ON users
  USING (id = app_current_user_id())
  WITH CHECK (id = app_current_user_id());

-- Every owned table: owner_id must equal the current user.
CREATE POLICY owner_rw ON student_profiles
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());
CREATE POLICY owner_rw ON consent_records
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());
CREATE POLICY owner_rw ON connector_links
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());
CREATE POLICY owner_rw ON assignments
  USING (owner_id = app_current_user_id()) WITH CHECK (owner_id = app_current_user_id());
CREATE POLICY owner_rw ON questions
  USING (owner_id = app_current_user_id()) WITH CHECK (owner_id = app_current_user_id());
CREATE POLICY owner_rw ON solutions
  USING (owner_id = app_current_user_id()) WITH CHECK (owner_id = app_current_user_id());
CREATE POLICY owner_rw ON solution_steps
  USING (owner_id = app_current_user_id()) WITH CHECK (owner_id = app_current_user_id());
CREATE POLICY owner_rw ON processing_jobs
  USING (owner_id = app_current_user_id()) WITH CHECK (owner_id = app_current_user_id());
CREATE POLICY owner_rw ON bookwork_entries
  USING (owner_id = app_current_user_id()) WITH CHECK (owner_id = app_current_user_id());

-- audit_logs: append-only for the app role. An INSERT policy lets a student's
-- context write an entry attributed to themselves; there is no SELECT/UPDATE/
-- DELETE policy, so the app role cannot read or alter the log (and the grants
-- above don't allow it either). Admins read the log via a privileged role.
CREATE POLICY audit_append ON audit_logs
  FOR INSERT WITH CHECK (actor_id = app_current_user_id());

