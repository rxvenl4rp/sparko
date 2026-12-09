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
  passwordHash: string | null; // null for OAuth-only accounts (no password set yet)
  ageBand: AgeBand;
  displayName: string;
  schoolId: string | null;
}

export type OAuthProviderKind = "google" | "discord";

/** The identity a provider asserts after a completed OAuth flow. */
export interface ExternalIdentity {
  provider: OAuthProviderKind;
  subject: string; // stable provider id (Google sub, Discord user id) — the match key
  email: string | null;
  emailVerified: boolean;
  displayName: string | null;
}

export type OAuthFlowPurpose = "login" | "link";

export interface NewOAuthFlow {
  handle: string;
  browserBinding: string; // SHA-256 hash of the browser cookie secret
  userId: string | null; // set for 'link' flows
  purpose: OAuthFlowPurpose;
  provider: OAuthProviderKind;
  state: string;
  nonce: string | null;
  codeVerifier: string;
  returnTo: string | null;
  expiresAt: Date;
}

export interface OAuthFlowRecord extends NewOAuthFlow {
  id: string;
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

  // --- OAuth identities (Stage 3) ---
  findUserByIdentity(provider: OAuthProviderKind, subject: string): Promise<UserRecord | null>;
  /** Link an identity to a user. Returns created=false if (provider,subject) already
   *  existed; ownerId is who currently owns it (so the caller can tell an idempotent
   *  re-link of the same account from a conflict with a different account). */
  linkIdentity(input: {
    userId: string;
    provider: OAuthProviderKind;
    subject: string;
    emailAtLink: string | null;
  }): Promise<{ created: boolean; ownerId: string | null }>;
  /** Atomically create a new OAuth-only user AND claim the identity, in one
   *  transaction. Throws { code: "identity_conflict" } (rolling back the user) if
   *  the identity already belongs to anyone, so no orphan account is left behind. */
  createUserWithIdentity(
    user: NewUser,
    identity: { provider: OAuthProviderKind; subject: string; emailAtLink: string | null },
  ): Promise<UserRecord>;
  listIdentityProviders(userId: string): Promise<OAuthProviderKind[]>;
  /** Atomically remove an identity only if the account keeps at least one sign-in
   *  method, under a per-user lock so concurrent unlinks can't strip the last one.
   *  removed=false means the unlink was refused because it was the last method. */
  unlinkIdentityIfNotLast(
    userId: string,
    provider: OAuthProviderKind,
  ): Promise<{ removed: boolean; remaining: number }>;
  /** Count of usable sign-in methods: 1 if a password is set, plus one per linked
   *  identity. */
  countAuthMethods(userId: string): Promise<number>;

  // --- OAuth flows (Stage 3) ---
  /** Atomically enforce the per-browser cap (evicting oldest) and insert the flow,
   *  serialising concurrent begins for the same browser via an advisory lock. */
  createOAuthFlow(flow: NewOAuthFlow, maxActive: number, now: Date): Promise<void>;
  /** Single-use consume, atomic and CONDITIONAL: delete-and-return the flow only
   *  if the handle matches, it has not expired, AND browserBindingHash equals the
   *  stored browser_binding. A wrong-browser or expired callback matches nothing
   *  and therefore does NOT delete the legitimate flow (it can still complete
   *  later from the correct browser). Returns null when no row was consumed. */
  consumeOAuthFlow(
    handle: string,
    browserBindingHash: string,
    now: Date,
  ): Promise<OAuthFlowRecord | null>;
  /** Cancel every active flow for a browser (used on logout), serialised with
   *  createOAuthFlow via the same advisory lock. */
  cancelFlowsForBrowser(browserBinding: string): Promise<void>;
  /** Remove expired flow rows (hourly sweep + opportunistic). */
  deleteExpiredFlows(now: Date): Promise<number>;
}

/** Outbound email. The real sender is wired in a later stage; for now a dev
 *  implementation records messages instead of sending them. We never email a
 *  password or a raw token except inside the one-time verification/reset link. */
export interface EmailSender {
  send(message: { to: string; subject: string; body: string }): Promise<void>;
}
