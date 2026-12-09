// Ports (interfaces) the auth service depends on. Concrete adapters live
// elsewhere: a Postgres store on the mathsai_auth connection for production, and
// the same against PGlite in tests. This keeps the auth logic storage-agnostic
// and unit-testable.
import type { AgeBand, UserRole } from "@maths-ai/db";

export type TokenKind = "EMAIL_VERIFICATION" | "PASSWORD_RESET" | "PARENTAL_CONSENT";

export interface UserRecord {
  id: string;
  email: string;
  passwordHash: string | null;
  role: UserRole;
  ageBand: AgeBand;
  displayName: string;
  schoolId: string | null;
  status: "ACTIVE" | "SUSPENDED" | "PENDING";
  emailVerifiedAt: Date | null;
}

export interface SessionRecord {
  id: string;
  userId: string;
  expiresAt: Date;
}

export interface NewUser {
  email: string;
  passwordHash: string;
  ageBand: AgeBand;
  displayName: string;
  schoolId: string | null;
}

export interface AuthStore {
  findUserByEmail(email: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;
  createUser(user: NewUser): Promise<UserRecord>;
  setPasswordHash(userId: string, passwordHash: string): Promise<void>;
  markEmailVerified(userId: string): Promise<void>;
  setStatus(userId: string, status: UserRecord["status"]): Promise<void>;
  linkSchool(userId: string, schoolId: string | null): Promise<void>;

  createToken(input: {
    userId: string;
    kind: TokenKind;
    tokenHash: string;
    sentTo: string;
    expiresAt: Date;
  }): Promise<void>;
  /** Atomically consume a valid (unconsumed, unexpired at `now`) token. */
  consumeToken(kind: TokenKind, tokenHash: string, now: Date): Promise<{ userId: string } | null>;

  createSession(input: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<SessionRecord>;
  findSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null>;
  touchSession(id: string, lastUsedAt: Date): Promise<void>;
  deleteSession(tokenHash: string): Promise<void>;
  deleteAllSessionsForUser(userId: string): Promise<void>;

  recordParentalConsent(input: { userId: string; method: string }): Promise<void>;
  parentalConsentExists(userId: string): Promise<boolean>;
  schoolExists(schoolId: string): Promise<boolean>;
}

/** Outbound email. The real sender is wired in a later stage; for now a dev
 *  implementation records messages instead of sending them. We never email a
 *  password or a raw token except inside the one-time verification/reset link. */
export interface EmailSender {
  send(message: { to: string; subject: string; body: string }): Promise<void>;
}
