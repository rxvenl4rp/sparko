import type { AgeBand } from "@maths-ai/db";
import { scryptHasher, type PasswordHasher } from "./password.js";
import { disposableEmailChecker, type DisposableEmailChecker } from "./disposable-email.js";
import { generateToken, hashToken } from "./tokens.js";
import type { AuthStore, EmailSender, SessionRecord, TokenKind, UserRecord } from "./ports.js";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

export interface AuthConfig {
  sessionTtlMs: number;
  emailVerificationTtlMs: number;
  passwordResetTtlMs: number;
  parentalConsentTtlMs: number;
  appUrl: string;
}

export const defaultAuthConfig: AuthConfig = {
  sessionTtlMs: 7 * DAY,
  emailVerificationTtlMs: 1 * DAY,
  passwordResetTtlMs: 1 * HOUR,
  parentalConsentTtlMs: 7 * DAY,
  appUrl: "http://localhost:3000",
};

export interface RegisterInput {
  email: string;
  password: string;
  displayName: string;
  ageBand: AgeBand;
  schoolId?: string | null;
  /** Required only for UNDER_13: the parent/guardian email that consent is sent to. */
  parentalEmail?: string;
}

export interface SessionIssued {
  token: string; // raw token for the cookie; never stored
  session: SessionRecord;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class AuthService {
  constructor(
    private readonly store: AuthStore,
    private readonly email: EmailSender,
    private readonly now: () => Date = () => new Date(),
    private readonly config: AuthConfig = defaultAuthConfig,
    private readonly hasher: PasswordHasher = scryptHasher,
    private readonly disposable: DisposableEmailChecker = disposableEmailChecker(),
  ) {}

  private normaliseEmail(email: string): string {
    if (typeof email !== "string" || !EMAIL_RE.test(email) || email.length > 320) {
      throw new Error("Enter a valid email address");
    }
    return email.trim().toLowerCase();
  }

  /** Reject disposable/temporary email addresses. Called at REGISTRATION and email
   *  change only — never at login — so a domain later added to the blocklist can
   *  never lock an existing account out. Public so the OAuth completion flow can
   *  apply the same check to a provider-supplied or replacement email. */
  assertNotDisposable(email: string): void {
    if (this.disposable.isDisposableEmail(email)) {
      throw new Error(
        "That looks like a temporary email address. Please use a permanent personal or school email.",
      );
    }
  }

  /** Register a new account. The account starts PENDING and cannot sign in until
   *  its email is verified (and, for under-13s, a parent has given consent). */
  async register(input: RegisterInput): Promise<{ userId: string }> {
    const email = this.normaliseEmail(input.email);
    this.assertNotDisposable(email);
    const displayName = input.displayName?.trim();
    if (!displayName || displayName.length > 80) throw new Error("Enter a display name");

    if (input.ageBand === "UNDER_13" && !input.parentalEmail) {
      throw new Error("A parent or guardian email is required to register an under-13 account");
    }
    if (input.schoolId && !(await this.store.schoolExists(input.schoolId))) {
      throw new Error("Unknown school");
    }

    // Do not reveal whether an email is already registered: behave the same and
    // tell the user to check their inbox. If it exists, send a notice instead.
    const existing = await this.store.findUserByEmail(email);
    if (existing) {
      await this.email.send({
        to: email,
        subject: "You already have a Maths AI account",
        body: "Someone tried to register with this email. If it was you, just sign in or reset your password.",
      });
      return { userId: existing.id };
    }

    const passwordHash = await this.hasher.hash(input.password);
    const user = await this.store.createUser({
      email,
      passwordHash,
      ageBand: input.ageBand,
      displayName,
      schoolId: input.schoolId ?? null,
    });

    await this.issueToken("EMAIL_VERIFICATION", user, email, this.config.emailVerificationTtlMs, {
      subject: "Verify your Maths AI email",
      intro: "Confirm your email to finish setting up your account:",
      path: "/verify-email",
    });

    if (input.ageBand === "UNDER_13" && input.parentalEmail) {
      const parent = this.normaliseEmail(input.parentalEmail);
      await this.issueToken("PARENTAL_CONSENT", user, parent, this.config.parentalConsentTtlMs, {
        subject: "Consent request for your child's Maths AI account",
        intro: "Your child asked to use Maths AI. Give consent here:",
        path: "/parental-consent",
      });
    }
    return { userId: user.id };
  }

  private async issueToken(
    kind: TokenKind,
    user: UserRecord,
    sentTo: string,
    ttlMs: number,
    msg: { subject: string; intro: string; path: string },
  ): Promise<void> {
    const token = generateToken();
    await this.store.createToken({
      userId: user.id,
      kind,
      tokenHash: hashToken(token),
      sentTo,
      expiresAt: new Date(this.now().getTime() + ttlMs),
    });
    await this.email.send({
      to: sentTo,
      subject: msg.subject,
      body: `${msg.intro}\n${this.config.appUrl}${msg.path}?token=${token}`,
    });
  }

  async verifyEmail(token: string): Promise<void> {
    const consumed = await this.store.consumeToken(
      "EMAIL_VERIFICATION",
      hashToken(token),
      this.now(),
    );
    if (!consumed) throw new Error("This verification link is invalid or has expired");
    await this.store.markEmailVerified(consumed.userId);
    await this.maybeActivate(consumed.userId);
  }

  async recordParentalConsent(token: string): Promise<void> {
    const consumed = await this.store.consumeToken(
      "PARENTAL_CONSENT",
      hashToken(token),
      this.now(),
    );
    if (!consumed) throw new Error("This consent link is invalid or has expired");
    await this.store.recordParentalConsent({
      userId: consumed.userId,
      method: "parent_email_link",
    });
    await this.maybeActivate(consumed.userId);
  }

  /** Activate once the preconditions for the user's age band are met. */
  private async maybeActivate(userId: string): Promise<void> {
    const user = await this.store.findUserById(userId);
    if (!user || user.status === "SUSPENDED") return;
    if (!user.emailVerifiedAt) return;
    if (user.ageBand === "UNDER_13") {
      // Activation for under-13s also needs recorded parental consent.
      if (!(await this.store.parentalConsentExists(userId))) return;
    }
    if (user.status !== "ACTIVE") await this.store.setStatus(userId, "ACTIVE");
  }

  /** Public re-use of the activation gate for the OAuth completion flow. OAuth
   *  accounts go through exactly the same lifecycle — email verification and (for
   *  under-13s) parental consent — and are never activated by any other path. */
  activateIfEligible(userId: string): Promise<void> {
    return this.maybeActivate(userId);
  }

  /** Public re-use of session issuance for the OAuth flow, so there is one session
   *  design across password and OAuth sign-in. */
  issueSessionForUser(userId: string): Promise<SessionIssued> {
    return this.issueSession(userId);
  }

  /** Sign in. Succeeds only for an ACTIVE, email-verified account with a correct
   *  password. Under-13s without consent are still PENDING, so they are blocked. */
  async login(emailRaw: string, password: string): Promise<SessionIssued> {
    let email: string;
    try {
      email = this.normaliseEmail(emailRaw);
    } catch {
      email = "";
    }
    const user = email ? await this.store.findUserByEmail(email) : null;

    // Always run a hash verification to keep timing uniform whether or not the
    // account exists, reducing account-enumeration signal.
    const storedHash = user?.passwordHash ?? DUMMY_HASH;
    const ok = await this.hasher.verify(password, storedHash);

    if (!user || !ok || user.status !== "ACTIVE" || !user.emailVerifiedAt) {
      throw new Error("Incorrect email or password, or the account is not yet active");
    }
    return this.issueSession(user.id);
  }

  private async issueSession(userId: string): Promise<SessionIssued> {
    const token = generateToken();
    const session = await this.store.createSession({
      userId,
      tokenHash: hashToken(token),
      expiresAt: new Date(this.now().getTime() + this.config.sessionTtlMs),
    });
    return { token, session };
  }

  /** Validate a session cookie token. Returns the user id or null. */
  async validateSession(token: string): Promise<{ userId: string } | null> {
    if (!token) return null;
    const session = await this.store.findSessionByTokenHash(hashToken(token));
    if (!session) return null;
    if (session.expiresAt.getTime() <= this.now().getTime()) {
      await this.store.deleteSession(hashToken(token));
      return null;
    }
    await this.store.touchSession(session.id, this.now());
    return { userId: session.userId };
  }

  async logout(token: string): Promise<void> {
    if (token) await this.store.deleteSession(hashToken(token));
  }

  /** Begin password recovery. Always resolves the same way, whether or not the
   *  email is registered, to avoid revealing which emails have accounts. */
  async requestPasswordReset(emailRaw: string): Promise<void> {
    let email: string;
    try {
      email = this.normaliseEmail(emailRaw);
    } catch {
      return;
    }
    const user = await this.store.findUserByEmail(email);
    if (!user) return;
    await this.issueToken("PASSWORD_RESET", user, email, this.config.passwordResetTtlMs, {
      subject: "Reset your Maths AI password",
      intro: "Reset your password here (ignore this email if it was not you):",
      path: "/reset-password",
    });
  }

  /** Complete password recovery. Invalidates every existing session. */
  async resetPassword(token: string, newPassword: string): Promise<void> {
    const consumed = await this.store.consumeToken("PASSWORD_RESET", hashToken(token), this.now());
    if (!consumed) throw new Error("This reset link is invalid or has expired");
    const hash = await this.hasher.hash(newPassword);
    await this.store.setPasswordHash(consumed.userId, hash);
    await this.store.deleteAllSessionsForUser(consumed.userId);
  }

  async selectSchool(userId: string, schoolId: string | null): Promise<void> {
    if (schoolId && !(await this.store.schoolExists(schoolId))) throw new Error("Unknown school");
    await this.store.linkSchool(userId, schoolId);
  }
}

// A fixed, valid scrypt hash of a random string, used so login runs a real
// verification even when the account does not exist (uniform timing).
const DUMMY_HASH =
  "scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA==$ZmFrZWZha2VmYWtlZmFrZWZha2VmYWtlZmFrZWZha2U=";
