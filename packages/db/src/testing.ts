// Test harness: an in-process real Postgres (PGlite) with the migrations applied.
// Used by the schema and isolation tests. Not shipped to production.
import { PGlite } from "@electric-sql/pglite";
import { applyMigrations } from "./migrations.js";
import { assertUuid } from "./rls.js";

export interface TestDb {
  pg: PGlite;
  /** Run a callback scoped to one user, as the non-privileged app role (RLS enforced). */
  asUser<T>(userId: string, fn: (q: Query) => Promise<T>): Promise<T>;
  /** Run a callback as the app role with no user set (should see nothing). */
  asAnon<T>(fn: (q: Query) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export type Query = (
  sql: string,
  params?: unknown[],
) => Promise<{ rows: Record<string, unknown>[] }>;

export async function createTestDb(): Promise<TestDb> {
  const pg = new PGlite();
  await applyMigrations({ exec: (sql: string) => pg.exec(sql) });

  async function scoped<T>(userId: string | null, fn: (q: Query) => Promise<T>): Promise<T> {
    return pg.transaction(async (tx) => {
      // Switch to the non-privileged role so RLS is enforced (superuser bypasses it).
      await tx.exec("SET LOCAL ROLE mathsai_app;");
      if (userId !== null) {
        assertUuid(userId);
        await tx.exec(`SET LOCAL app.current_user_id = '${userId}';`);
      }
      const q: Query = (sql, params) =>
        tx.query(sql, params).then((r) => ({ rows: r.rows as Record<string, unknown>[] }));
      return fn(q);
    });
  }

  return {
    pg,
    asUser: (userId, fn) => scoped(userId, fn),
    asAnon: (fn) => scoped(null, fn),
    close: () => pg.close(),
  };
}

/** Seed a user and return its id. Runs as the migration/superuser role, so it
 *  bypasses RLS — mirroring how registration creates accounts via a privileged path. */
export async function seedUser(
  pg: PGlite,
  opts: { email: string; displayName: string; ageBand?: string; role?: string },
): Promise<string> {
  const res = await pg.query<{ id: string }>(
    `INSERT INTO users (email, display_name, age_band, role, status)
     VALUES ($1, $2, $3::age_band, $4::user_role, 'ACTIVE') RETURNING id`,
    [opts.email, opts.displayName, opts.ageBand ?? "AGE_13_17", opts.role ?? "STUDENT"],
  );
  return res.rows[0]!.id;
}

/** Seed one assignment (owned by userId) and return its id. Runs as superuser. */
export async function seedAssignment(pg: PGlite, userId: string, title: string): Promise<string> {
  const res = await pg.query<{ id: string }>(
    `INSERT INTO assignments (owner_id, connector_key, title, status)
     VALUES ($1, 'manual', $2, 'PENDING') RETURNING id`,
    [userId, title],
  );
  return res.rows[0]!.id;
}
