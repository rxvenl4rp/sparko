// AuthStore backed by Postgres, run on the mathsai_auth connection. Works with
// anything exposing query(sql, params) -> { rows }, which both node-postgres and
// PGlite satisfy, so the same code is exercised by tests and production.
import type { AuthStore, NewUser, SessionRecord, TokenKind, UserRecord } from "./ports.js";

export interface SqlClient {
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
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
}
