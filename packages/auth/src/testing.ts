// Auth test harness: a real Postgres (PGlite) with migrations applied, an auth
// store that runs every query as the least-privilege mathsai_auth role, a
// capturing email sender, a mutable clock, and a fake OAuth provider.
import { PGlite } from "@electric-sql/pglite";
import { applyMigrations } from "@maths-ai/db";
import { AuthService, type AuthConfig } from "./auth-service.js";
import { CapturingEmailSender } from "./email.js";
import { disposableEmailChecker } from "./disposable-email.js";
import { OAuthService, type OAuthConfig } from "./oauth-service.js";
import type { AuthUrlInput, ExchangeInput, OAuthProvider } from "./oauth-providers.js";
import { PostgresAuthStore, type SqlClient } from "./postgres-store.js";
import type { ExternalIdentity, OAuthProviderKind } from "./ports.js";

export type AppQuery = (
  sql: string,
  params?: unknown[],
) => Promise<{ rows: Record<string, unknown>[] }>;

/** A scriptable OAuth provider for tests: no network, returns a queued identity. */
export class FakeOAuthProvider implements OAuthProvider {
  next: ExternalIdentity | null = null;
  constructor(
    readonly kind: OAuthProviderKind,
    readonly usesNonce: boolean,
  ) {}
  async buildAuthUrl(input: AuthUrlInput): Promise<string> {
    const u = new URL("https://fake-idp.test/authorize");
    u.searchParams.set("state", input.state);
    if (input.nonce) u.searchParams.set("nonce", input.nonce);
    return u.toString();
  }
  async exchange(input: ExchangeInput): Promise<ExternalIdentity> {
    // Simulate the library's state check.
    const returned = input.callbackUrl.searchParams.get("state");
    if (returned !== input.expectedState) throw new Error("state mismatch");
    if (!this.next) throw new Error("FakeOAuthProvider: no identity queued");
    return this.next;
  }
}

export interface AuthHarness {
  pg: PGlite;
  service: AuthService;
  oauth: OAuthService;
  providers: Map<OAuthProviderKind, FakeOAuthProvider>;
  email: CapturingEmailSender;
  clock: { now: Date };
  seedSchool(name: string): Promise<string>;
  asApp<T>(userId: string | null, fn: (q: AppQuery) => Promise<T>): Promise<T>;
  /** Drive a provider callback: extract state from the auth URL and build the
   *  redirect URL the provider would send back. */
  callbackUrlFrom(authUrl: string): URL;
  close(): Promise<void>;
}

export async function createAuthHarness(
  config?: Partial<AuthConfig>,
  oauthConfig?: Partial<OAuthConfig>,
): Promise<AuthHarness> {
  const pg = new PGlite();
  await applyMigrations({ exec: (sql: string) => pg.exec(sql) });

  // A transaction-capable client: each top-level call runs in its own pg
  // transaction as mathsai_auth; nested queries reuse it (so advisory locks held
  // for the transaction behave correctly).
  function makeClient(tx: {
    query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>;
    exec: (sql: string) => Promise<unknown>;
  }): SqlClient {
    return {
      query: (sql, params) =>
        tx.query(sql, params ?? []).then((r) => ({ rows: r.rows as Record<string, unknown>[] })),
      transaction: (fn) => fn(makeClient(tx)),
    };
  }
  const authClient: SqlClient = {
    query: (sql, params) =>
      pg.transaction(async (tx) => {
        await tx.exec("SET LOCAL ROLE mathsai_auth;");
        const r = await tx.query(sql, params ?? []);
        return { rows: r.rows as Record<string, unknown>[] };
      }),
    transaction: (fn) =>
      pg.transaction(async (tx) => {
        await tx.exec("SET LOCAL ROLE mathsai_auth;");
        return fn(makeClient(tx));
      }),
  };

  const clock = { now: new Date("2026-01-01T00:00:00Z") };
  const email = new CapturingEmailSender();
  const store = new PostgresAuthStore(authClient);
  const service = new AuthService(
    store,
    email,
    () => clock.now,
    {
      sessionTtlMs: 7 * 86_400_000,
      emailVerificationTtlMs: 86_400_000,
      passwordResetTtlMs: 3_600_000,
      parentalConsentTtlMs: 7 * 86_400_000,
      appUrl: "http://localhost:3000",
      ...config,
    },
    undefined,
    disposableEmailChecker(),
  );

  const providers = new Map<OAuthProviderKind, FakeOAuthProvider>([
    ["google", new FakeOAuthProvider("google", true)],
    ["discord", new FakeOAuthProvider("discord", false)],
  ]);
  const oauth = new OAuthService(
    store,
    service,
    email,
    providers as unknown as Map<OAuthProviderKind, OAuthProvider>,
    () => clock.now,
    {
      flowTtlMs: 10 * 60_000,
      maxActiveFlowsPerBrowser: 5,
      linkReauthWindowMs: 5 * 60_000,
      appOrigin: "http://localhost:3000",
      emailVerificationTtlMs: 86_400_000,
      parentalConsentTtlMs: 7 * 86_400_000,
      ...oauthConfig,
    },
  );

  return {
    pg,
    service,
    oauth,
    providers,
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
    callbackUrlFrom(authUrl) {
      const state = new URL(authUrl).searchParams.get("state") ?? "";
      const cb = new URL("http://localhost:3000/auth/oauth/callback");
      cb.searchParams.set("code", "fake-code");
      cb.searchParams.set("state", state);
      return cb;
    },
    close: () => pg.close(),
  };
}
