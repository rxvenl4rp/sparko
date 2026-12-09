// Auth test harness: a real Postgres (PGlite) with migrations applied, an auth
// store that runs every query as the least-privilege mathsai_auth role, a
// capturing email sender, and a mutable clock.
import { PGlite } from "@electric-sql/pglite";
import { applyMigrations } from "@maths-ai/db";
import { AuthService, type AuthConfig } from "./auth-service.js";
import { CapturingEmailSender } from "./email.js";
import { PostgresAuthStore, type SqlClient } from "./postgres-store.js";

/** A query function bound to the student app role for a user. */
export type AppQuery = (
  sql: string,
  params?: unknown[],
) => Promise<{ rows: Record<string, unknown>[] }>;

export interface AuthHarness {
  pg: PGlite;
  service: AuthService;
  email: CapturingEmailSender;
  clock: { now: Date };
  /** Seed a school as the owner role; returns its id. */
  seedSchool(name: string): Promise<string>;
  /** Run a query as the student app role, scoped to a user (for isolation checks). */
  asApp<T>(userId: string | null, fn: (q: AppQuery) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export async function createAuthHarness(config?: Partial<AuthConfig>): Promise<AuthHarness> {
  const pg = new PGlite();
  await applyMigrations({ exec: (sql: string) => pg.exec(sql) });

  // Every auth-store query runs in its own transaction as mathsai_auth, so the
  // tests exercise that role's real grants and RLS policies. The session role
  // stays the owner, so seeding and student-role checks are unaffected.
  const authClient: SqlClient = {
    query: (sql, params) =>
      pg.transaction(async (tx) => {
        await tx.exec("SET LOCAL ROLE mathsai_auth;");
        const r = await tx.query(sql, params ?? []);
        return { rows: r.rows as Record<string, unknown>[] };
      }),
  };

  const clock = { now: new Date("2026-01-01T00:00:00Z") };
  const email = new CapturingEmailSender();
  const service = new AuthService(new PostgresAuthStore(authClient), email, () => clock.now, {
    sessionTtlMs: 7 * 86_400_000,
    emailVerificationTtlMs: 86_400_000,
    passwordResetTtlMs: 3_600_000,
    parentalConsentTtlMs: 7 * 86_400_000,
    appUrl: "http://localhost:3000",
    ...config,
  });

  return {
    pg,
    service,
    email,
    clock,
    async seedSchool(name) {
      const r = await pg.query<{ id: string }>(
        `INSERT INTO schools (name) VALUES ($1) RETURNING id`,
        [name],
      );
      return r.rows[0]!.id;
    },
    asApp(userId, fn) {
      return pg.transaction(async (tx) => {
        await tx.exec("SET LOCAL ROLE mathsai_app;");
        if (userId) await tx.exec(`SET LOCAL app.current_user_id = '${userId}';`);
        return fn((sql, params) =>
          tx.query(sql, params ?? []).then((r) => ({ rows: r.rows as Record<string, unknown>[] })),
        );
      });
    },
    close: () => pg.close(),
  };
}
