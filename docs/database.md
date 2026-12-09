# Database

PostgreSQL. Migrations are plain, version-controlled SQL in
`packages/db/migrations/`, applied in filename order. They are the source of truth
for the schema.

> **Why SQL migrations (not an ORM yet):** Prisma's migration/generate engine is
> downloaded from `binaries.prisma.sh`, which this build environment blocks, so
> Prisma can't run here. Hand-written SQL is exactly what a migrate tool would
> emit, works with any Postgres, and is tested against a real engine (PGlite)
> now. A typed client (Prisma or another) can be layered on the same database in
> a later stage, in an environment where its engine can be fetched.

## Tables

| Table              | Holds                                                                              | Owner column |
| ------------------ | ---------------------------------------------------------------------------------- | ------------ |
| `schools`          | School name, optional GIAS URN, postcode. No student data.                         | —            |
| `connectors`       | Registry of learning-platform connectors; `enabled`/`dev_only` flags.              | —            |
| `users`            | Account: email, password hash (Stage 2), role, **age band**, display name, school. | `id`         |
| `student_profiles` | Optional learning profile (year group). One per user.                              | `user_id`    |
| `consent_records`  | Parental consent, recorded only for under-13s.                                     | `user_id`    |
| `connector_links`  | Link to an external platform: opaque ref + status. **No credentials.**             | `user_id`    |
| `assignments`      | An assignment for one student, with processing `status`.                           | `owner_id`   |
| `questions`        | Individual questions within an assignment.                                         | `owner_id`   |
| `solutions`        | One AI solution per question: final answer + provider + verified flag.             | `owner_id`   |
| `solution_steps`   | Ordered working: `HINT` first, then `STEP`s, then `FINAL`.                         | `owner_id`   |
| `processing_jobs`  | Per-question job state/attempts; `idempotency_key` stops double-processing.        | `owner_id`   |
| `bookwork_entries` | Maths AI's own record of answers, grouped by bookwork code.                        | `owner_id`   |
| `audit_logs`       | Minimal action log. No IP addresses.                                               | `actor_id`   |

The assignment flow lives here: an assignment holds questions; each question gets
a processing job; a solved question gets a solution with step-by-step working;
status on `assignments` and `questions` drives the progress display.

## Data minimisation and secure defaults

- We store an **age band** (`UNDER_13` / `AGE_13_17` / `ADULT`), not a date of birth.
- No home address, phone number or profile photo.
- `connector_links` never stores passwords, tokens or cookies — only an opaque
  reference the platform gives us and a status.
- Accounts default to `PENDING` until verified; nothing is public.
- `audit_logs` records what happened, not where from (no IP).

## Student data isolation (row-level security)

Every student-owned table has an owner column and **Postgres row-level security**
enabled _and forced_. The app connects as the non-privileged role `mathsai_app`
and, per request, runs inside a transaction that sets the current user:

```sql
SET LOCAL app.current_user_id = '<authenticated user id>';
```

Policies compare the owner column to that value, so a student can only ever see
or change their own rows. With no value set, `current_setting(..., true)` is
`NULL` and **no rows match** — an unscoped connection sees nothing. `FORCE ROW
LEVEL SECURITY` means even the table owner is subject to the policies; only a
separate admin/migration role (used for migrations, never for request handling)
is exempt. The helpers are in `packages/db/src/rls.ts`.

`owner_id` is denormalised onto child tables (questions, solutions, steps, jobs,
bookwork) so each policy is a single indexed comparison rather than a join.

This is defence in depth: the application layer also scopes every query by user,
and RLS is the backstop if that layer ever has a bug.

### The trust boundary (important)

`app.current_user_id` is a **trusted input**. RLS enforces isolation _given a
correct value_; it does not decide what that value is. So:

- The value must be set **only by server-side middleware, from the authenticated
  session** (the signed session/JWT), never from anything the user can supply.
- RLS defends against application bugs such as a forgotten `WHERE owner_id = ...`.
  It does **not** defend against SQL injection: code that can run arbitrary SQL as
  `mathsai_app` could set the context to another id. So all queries must be
  parameterised — which is why `withUser()` in `rls.ts` sets the id via
  `set_config(..., $1, true)` rather than string interpolation, and why the
  helper validates the id is a UUID.
- `SET LOCAL` / `set_config(..., true)` scopes the value to the current
  transaction, so it cannot leak to the next request on a pooled connection.
  `withUser(client, userId, fn)` is the only intended entry point: it guarantees
  the work runs inside such a transaction.
- A malformed context value fails closed: the `::uuid` cast errors the query
  rather than returning another user's rows.

### Account creation

Because the `users` policy requires `id = app.current_user_id`, the app role
cannot insert a brand-new user (there is no context yet at sign-up). Registration
therefore runs through a privileged path (a dedicated role or a `SECURITY
DEFINER` function), designed in Stage 2 — not through the normal request role.

### Audit log

`audit_logs` is **append-only** for the app role: it is granted `INSERT` only,
and its single policy allows inserting an entry attributed to the current user.
There is no SELECT/UPDATE/DELETE grant or policy, so the app role can never read,
change or delete audit history; that is an admin/privileged task.

## Connectors and Sparx

The `connectors` registry is seeded with `manual` (enabled, dev-only) and `sparx`
(**disabled**). This is a second lock in addition to the `packages/shared` feature
flags: nothing enables the Sparx connector, and the schema stores no credentials,
cookies or submission data for any platform. Adding a future platform is a new
registry row plus a connector implementation (Stage 8) — no schema change needed.

## Setup

Local Postgres comes from `docker compose` (see the root README). Then:

```sh
# admin/owner connection — migrations create roles and policies.
# DATABASE_URL comes from your local .env (never commit real credentials).
export $(grep -E '^DATABASE_URL=' .env)
npm run --workspace @maths-ai/db migrate
```

The runner records each migration in `schema_migrations` and applies each in its
own transaction, so it is safe to re-run. In production the application should
connect as `mathsai_app` (granted LOGIN and a password by the deployment), not as
the migration role.

## Tests

`packages/db/src/*.test.ts` run against **PGlite** (real Postgres in WebAssembly),
applying the actual migrations — no Docker needed. `isolation.test.ts` proves a
student cannot read, update, delete or insert across the boundary, and that an
unscoped connection sees nothing. Run with `npm test`.
