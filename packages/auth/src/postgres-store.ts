// AuthStore backed by Postgres, run on the mathsai_auth connection. Works with
// anything exposing query(sql, params) -> { rows }, which both node-postgres and
// PGlite satisfy, so the same code is exercised by tests and production.
import type {
  AuthStore,
  NewOAuthFlow,
  NewUser,
  OAuthFlowRecord,
  OAuthProviderKind,
  SessionRecord,
  TokenKind,
  UserRecord,
} from "./ports.js";

export interface SqlClient {
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  /** Run fn inside a single transaction (as the mathsai_auth role). Used for the
   *  atomic flow cap/evict/insert and for logout cancellation, which take a
   *  transaction-scoped advisory lock. */
  transaction<T>(fn: (tx: SqlClient) => Promise<T>): Promise<T>;
}

function toUser(row: Record<string, unknown>): UserRecord {
  return {
    id: row.id as string,
    email: row.email as string,
    passwordHash: (row.password_hash as string | null) ?? null,
    role: row.role as UserRecord["role"],
    ageBand: row.age_band as UserRecord["ageBand"],
    displayName: row.display_name as string,
    schoolId: (row.school_id as string | null) ?? null,
    status: row.status as UserRecord["status"],
    emailVerifiedAt: row.email_verified_at ? new Date(row.email_verified_at as string) : null,
  };
}

const USER_COLS =
  "id, email, password_hash, role, age_band, display_name, school_id, status, email_verified_at";

export class PostgresAuthStore implements AuthStore {
  constructor(private readonly db: SqlClient) {}

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const r = await this.db.query(`SELECT ${USER_COLS} FROM users WHERE lower(email) = lower($1)`, [
      email,
    ]);
    return r.rows[0] ? toUser(r.rows[0]) : null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const r = await this.db.query(`SELECT ${USER_COLS} FROM users WHERE id = $1`, [id]);
    return r.rows[0] ? toUser(r.rows[0]) : null;
  }

  async createUser(user: NewUser): Promise<UserRecord> {
    // role and status are intentionally omitted: the mathsai_auth role has no
    // privilege to set them, so they take their safe column defaults
    // (role = STUDENT, status = PENDING). This makes it impossible for the auth
    // path to create an elevated or pre-activated account.
    const r = await this.db.query(
      `INSERT INTO users (email, password_hash, age_band, display_name, school_id)
       VALUES ($1,$2,$3::age_band,$4,$5) RETURNING ${USER_COLS}`,
      [user.email, user.passwordHash, user.ageBand, user.displayName, user.schoolId],
    );
    return toUser(r.rows[0]!);
  }

  async setPasswordHash(userId: string, passwordHash: string): Promise<void> {
    await this.db.query(`UPDATE users SET password_hash=$2, updated_at=now() WHERE id=$1`, [
      userId,
      passwordHash,
    ]);
  }

  async markEmailVerified(userId: string): Promise<void> {
    await this.db.query(
      `UPDATE users SET email_verified_at=COALESCE(email_verified_at, now()), updated_at=now() WHERE id=$1`,
      [userId],
    );
  }

  async setStatus(userId: string, status: UserRecord["status"]): Promise<void> {
    await this.db.query(
      `UPDATE users SET status=$2::account_status, updated_at=now() WHERE id=$1`,
      [userId, status],
    );
  }

  async linkSchool(userId: string, schoolId: string | null): Promise<void> {
    await this.db.query(`UPDATE users SET school_id=$2, updated_at=now() WHERE id=$1`, [
      userId,
      schoolId,
    ]);
  }

  async createToken(input: {
    userId: string;
    kind: TokenKind;
    tokenHash: string;
    sentTo: string;
    expiresAt: Date;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO auth_tokens (user_id, kind, token_hash, sent_to, expires_at)
       VALUES ($1,$2::token_kind,$3,$4,$5)`,
      [input.userId, input.kind, input.tokenHash, input.sentTo, input.expiresAt.toISOString()],
    );
  }

  async consumeToken(
    kind: TokenKind,
    tokenHash: string,
    now: Date,
  ): Promise<{ userId: string } | null> {
    // Atomic: mark consumed only if currently valid at `now`, returning the owner.
    const r = await this.db.query(
      `UPDATE auth_tokens SET consumed_at = $3
       WHERE token_hash = $1 AND kind = $2::token_kind
         AND consumed_at IS NULL AND expires_at > $3
       RETURNING user_id`,
      [tokenHash, kind, now.toISOString()],
    );
    return r.rows[0] ? { userId: r.rows[0].user_id as string } : null;
  }

  async createSession(input: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<SessionRecord> {
    const r = await this.db.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1,$2,$3)
       RETURNING id, user_id, expires_at`,
      [input.userId, input.tokenHash, input.expiresAt.toISOString()],
    );
    const row = r.rows[0]!;
    return {
      id: row.id as string,
      userId: row.user_id as string,
      expiresAt: new Date(row.expires_at as string),
    };
  }

  async findSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
    const r = await this.db.query(
      `SELECT id, user_id, expires_at FROM sessions WHERE token_hash = $1`,
      [tokenHash],
    );
    const row = r.rows[0];
    return row
      ? {
          id: row.id as string,
          userId: row.user_id as string,
          expiresAt: new Date(row.expires_at as string),
        }
      : null;
  }

  async touchSession(id: string, lastUsedAt: Date): Promise<void> {
    await this.db.query(`UPDATE sessions SET last_used_at = $2 WHERE id = $1`, [
      id,
      lastUsedAt.toISOString(),
    ]);
  }

  async deleteSession(tokenHash: string): Promise<void> {
    await this.db.query(`DELETE FROM sessions WHERE token_hash = $1`, [tokenHash]);
  }

  async deleteAllSessionsForUser(userId: string): Promise<void> {
    await this.db.query(`DELETE FROM sessions WHERE user_id = $1`, [userId]);
  }

  async recordParentalConsent(input: { userId: string; method: string }): Promise<void> {
    await this.db.query(
      `INSERT INTO consent_records (user_id, type, method) VALUES ($1,'PARENTAL',$2)`,
      [input.userId, input.method],
    );
  }

  async parentalConsentExists(userId: string): Promise<boolean> {
    const r = await this.db.query(
      `SELECT 1 FROM consent_records WHERE user_id = $1 AND type = 'PARENTAL' LIMIT 1`,
      [userId],
    );
    return r.rows.length > 0;
  }

  async schoolExists(schoolId: string): Promise<boolean> {
    const r = await this.db.query(`SELECT 1 FROM schools WHERE id = $1`, [schoolId]);
    return r.rows.length > 0;
  }

  // --- OAuth identities ---

  async findUserByIdentity(
    provider: OAuthProviderKind,
    subject: string,
  ): Promise<UserRecord | null> {
    const cols = USER_COLS.split(", ")
      .map((c) => `u.${c}`)
      .join(", ");
    const r = await this.db.query(
      `SELECT ${cols} FROM users u
       JOIN auth_identities i ON i.user_id = u.id
       WHERE i.provider = $1::oauth_provider AND i.subject = $2`,
      [provider, subject],
    );
    return r.rows[0] ? toUser(r.rows[0]) : null;
  }

  async linkIdentity(input: {
    userId: string;
    provider: OAuthProviderKind;
    subject: string;
    emailAtLink: string | null;
  }): Promise<{ created: boolean; ownerId: string | null }> {
    // ON CONFLICT DO NOTHING makes concurrent duplicate creation converge safely.
    const r = await this.db.query(
      `INSERT INTO auth_identities (user_id, provider, subject, email_at_link)
       VALUES ($1,$2::oauth_provider,$3,$4)
       ON CONFLICT (provider, subject) DO NOTHING
       RETURNING id`,
      [input.userId, input.provider, input.subject, input.emailAtLink],
    );
    if (r.rows.length > 0) return { created: true, ownerId: input.userId };
    // Already existed — report who owns it so the caller can detect a conflict.
    const owner = await this.db.query(
      `SELECT user_id FROM auth_identities WHERE provider = $1::oauth_provider AND subject = $2`,
      [input.provider, input.subject],
    );
    return { created: false, ownerId: (owner.rows[0]?.user_id as string | undefined) ?? null };
  }

  async createUserWithIdentity(
    user: NewUser,
    identity: { provider: OAuthProviderKind; subject: string; emailAtLink: string | null },
  ): Promise<UserRecord> {
    return this.db.transaction(async (tx) => {
      const inserted = await tx.query(
        `INSERT INTO users (email, password_hash, age_band, display_name, school_id)
         VALUES ($1,$2,$3::age_band,$4,$5) RETURNING ${USER_COLS}`,
        [user.email, user.passwordHash, user.ageBand, user.displayName, user.schoolId],
      );
      const created = toUser(inserted.rows[0]!);
      const link = await tx.query(
        `INSERT INTO auth_identities (user_id, provider, subject, email_at_link)
         VALUES ($1,$2::oauth_provider,$3,$4)
         ON CONFLICT (provider, subject) DO NOTHING
         RETURNING id`,
        [created.id, identity.provider, identity.subject, identity.emailAtLink],
      );
      if (link.rows.length === 0) {
        // Identity was claimed (possibly concurrently) — roll back the new user.
        throw Object.assign(new Error("identity_conflict"), { code: "identity_conflict" });
      }
      return created;
    });
  }

  async listIdentityProviders(userId: string): Promise<OAuthProviderKind[]> {
    const r = await this.db.query(
      `SELECT provider FROM auth_identities WHERE user_id = $1 ORDER BY provider`,
      [userId],
    );
    return r.rows.map((row) => row.provider as OAuthProviderKind);
  }

  async unlinkIdentityIfNotLast(
    userId: string,
    provider: OAuthProviderKind,
  ): Promise<{ removed: boolean; remaining: number }> {
    return this.db.transaction(async (tx) => {
      // Serialise concurrent unlinks for this user so two can't both pass the check.
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [userId]);
      const countRow = await tx.query(
        `SELECT (CASE WHEN password_hash IS NOT NULL THEN 1 ELSE 0 END)
              + (SELECT count(*) FROM auth_identities WHERE user_id = $1) AS n
         FROM users WHERE id = $1`,
        [userId],
      );
      const before = countRow.rows[0] ? Number(countRow.rows[0].n) : 0;
      if (before <= 1) return { removed: false, remaining: before };
      await tx.query(
        `DELETE FROM auth_identities WHERE user_id = $1 AND provider = $2::oauth_provider`,
        [userId, provider],
      );
      return { removed: true, remaining: before - 1 };
    });
  }

  async countAuthMethods(userId: string): Promise<number> {
    const r = await this.db.query(
      `SELECT (CASE WHEN password_hash IS NOT NULL THEN 1 ELSE 0 END)
            + (SELECT count(*) FROM auth_identities WHERE user_id = $1) AS n
       FROM users WHERE id = $1`,
      [userId],
    );
    return r.rows[0] ? Number(r.rows[0].n) : 0;
  }

  // --- OAuth flows ---

  async createOAuthFlow(flow: NewOAuthFlow, maxActive: number, now: Date): Promise<void> {
    await this.db.transaction(async (tx) => {
      // Serialise concurrent begins / logout for the same browser.
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [flow.browserBinding]);
      // Evict oldest active flows so that, after inserting one, at most maxActive remain.
      await tx.query(
        `DELETE FROM auth_oauth_flows WHERE id IN (
           SELECT id FROM auth_oauth_flows
           WHERE browser_binding = $1 AND expires_at > $2
           ORDER BY created_at DESC OFFSET $3
         )`,
        [flow.browserBinding, now.toISOString(), Math.max(0, maxActive - 1)],
      );
      await tx.query(
        `INSERT INTO auth_oauth_flows
           (handle, browser_binding, user_id, purpose, provider, state, nonce, code_verifier, return_to, expires_at)
         VALUES ($1,$2,$3,$4::oauth_flow_purpose,$5::oauth_provider,$6,$7,$8,$9,$10)`,
        [
          flow.handle,
          flow.browserBinding,
          flow.userId,
          flow.purpose,
          flow.provider,
          flow.state,
          flow.nonce,
          flow.codeVerifier,
          flow.returnTo,
          flow.expiresAt.toISOString(),
        ],
      );
    });
  }

  async consumeOAuthFlow(
    handle: string,
    browserBindingHash: string,
    now: Date,
  ): Promise<OAuthFlowRecord | null> {
    // Conditional single-use delete: the row is removed and returned ONLY when the
    // handle matches, it has not expired, and the browser binding matches. A
    // wrong-browser or expired callback matches no row, so the legitimate flow is
    // left intact and can still be completed from the correct browser afterwards.
    const r = await this.db.query(
      `DELETE FROM auth_oauth_flows
       WHERE handle = $1 AND browser_binding = $2 AND expires_at > $3
       RETURNING id, handle, browser_binding, user_id, purpose, provider, state, nonce,
                 code_verifier, return_to, expires_at`,
      [handle, browserBindingHash, now.toISOString()],
    );
    const row = r.rows[0];
    if (!row) return null;
    const expiresAt = new Date(row.expires_at as string);
    return {
      id: row.id as string,
      handle: row.handle as string,
      browserBinding: row.browser_binding as string,
      userId: (row.user_id as string | null) ?? null,
      purpose: row.purpose as OAuthFlowRecord["purpose"],
      provider: row.provider as OAuthProviderKind,
      state: row.state as string,
      nonce: (row.nonce as string | null) ?? null,
      codeVerifier: row.code_verifier as string,
      returnTo: (row.return_to as string | null) ?? null,
      expiresAt,
    };
  }

  async cancelFlowsForBrowser(browserBinding: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [browserBinding]);
      await tx.query(`DELETE FROM auth_oauth_flows WHERE browser_binding = $1`, [browserBinding]);
    });
  }

  async deleteExpiredFlows(now: Date): Promise<number> {
    const r = await this.db.query(
      `DELETE FROM auth_oauth_flows WHERE expires_at <= $1 RETURNING id`,
      [now.toISOString()],
    );
    return r.rows.length;
  }
}
