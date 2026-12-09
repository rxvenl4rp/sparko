// OAuth sign-in/linking orchestration for Google and Discord. Provider-agnostic:
// the provider adapters (oauth-providers.ts) handle the wire protocol and ID-token
// validation; this service owns the security- and safeguarding-critical logic:
//   - server-side single-use flows with 10-minute TTL and per-browser cap/eviction
//   - per-browser binding (hashed) checked on callback
//   - independent state comparison (in addition to the library's check)
//   - account linking bound to the authenticated user + recent reauth
//   - identity matched by provider subject, never by email
//   - the full Stage 2 account lifecycle (verification + parental consent) for new
//     OAuth accounts; no bypass of PENDING/ACTIVE
import { createHash, randomBytes } from "node:crypto";
import type { AgeBand } from "@maths-ai/db";
import type { AuthService, SessionIssued } from "./auth-service.js";
import { domainOfEmail } from "./disposable-email.js";
import type {
  AuthStore,
  EmailSender,
  ExternalIdentity,
  OAuthFlowPurpose,
  OAuthProviderKind,
} from "./ports.js";
import type { OAuthProvider } from "./oauth-providers.js";
import { generateToken, hashToken, safeEqualHex } from "./tokens.js";

export interface OAuthConfig {
  flowTtlMs: number;
  maxActiveFlowsPerBrowser: number;
  linkReauthWindowMs: number;
  appOrigin: string; // e.g. https://mathsai.example — used to validate return_to
  emailVerificationTtlMs: number;
  parentalConsentTtlMs: number;
}

export const defaultOAuthConfig: OAuthConfig = {
  flowTtlMs: 10 * 60_000,
  maxActiveFlowsPerBrowser: 5,
  linkReauthWindowMs: 5 * 60_000,
  appOrigin: "http://localhost:3000",
  emailVerificationTtlMs: 24 * 3600_000,
  parentalConsentTtlMs: 7 * 24 * 3600_000,
};

export interface BeginInput {
  provider: OAuthProviderKind;
  browserSecret: string; // raw per-browser cookie secret (web layer does get-or-create)
  returnTo?: string;
  purpose?: OAuthFlowPurpose; // defaults to 'login'
  userId?: string; // required for 'link'
  reauthenticatedAt?: Date; // required for 'link': proof of recent reauth
}

export type CallbackResult =
  | { kind: "logged_in"; session: SessionIssued }
  | { kind: "linked"; userId: string }
  | { kind: "pending"; userId: string } // account exists but not yet ACTIVE
  | { kind: "completion_required"; identity: ExternalIdentity } // new identity
  | { kind: "email_in_use" } // provider email matches an existing account
  | { kind: "identity_in_use" }; // provider identity already claimed (race)

export interface CompleteSignupInput {
  identity: ExternalIdentity;
  ageBand: AgeBand;
  displayName: string;
  schoolId?: string | null;
  parentalEmail?: string; // required for UNDER_13
  replacementEmail?: string; // required if provider email missing/unverified/blocked
}

/** Generate a fresh per-browser secret (the web layer sets it as a cookie, once). */
export function generateBrowserSecret(): string {
  return generateToken();
}

function base64url(buf: Buffer): string {
  return buf.toString("base64url");
}

export class OAuthService {
  constructor(
    private readonly store: AuthStore,
    private readonly auth: AuthService,
    private readonly email: EmailSender,
    private readonly providers: Map<OAuthProviderKind, OAuthProvider>,
    private readonly now: () => Date = () => new Date(),
    private readonly config: OAuthConfig = defaultOAuthConfig,
  ) {}

  private provider(kind: OAuthProviderKind): OAuthProvider {
    const p = this.providers.get(kind);
    if (!p) throw new Error(`Provider not configured: ${kind}`);
    return p;
  }

  /** Validate a return_to: same-origin application path only. */
  private validateReturnTo(returnTo: string | undefined): string | null {
    if (returnTo === undefined) return null;
    // Must be an absolute path, not a scheme-relative (//host) or backslash trick,
    // and must not contain a scheme. Reject anything else.
    if (!/^\/(?!\/)[^\\\s]*$/.test(returnTo) || returnTo.includes("://")) {
      throw new Error("Invalid return path");
    }
    return returnTo;
  }

  async begin(input: BeginInput): Promise<{ authUrl: string }> {
    const purpose: OAuthFlowPurpose = input.purpose ?? "login";
    const provider = this.provider(input.provider);
    const returnTo = this.validateReturnTo(input.returnTo);

    if (purpose === "link") {
      if (!input.userId) throw new Error("Linking requires an authenticated user");
      if (
        !input.reauthenticatedAt ||
        this.now().getTime() - input.reauthenticatedAt.getTime() > this.config.linkReauthWindowMs
      ) {
        throw new Error("Please re-enter your password before linking another sign-in method");
      }
    }

    const state = generateToken(); // also the single-use lookup handle
    const nonce = provider.usesNonce ? generateToken() : null;
    const codeVerifier = base64url(randomBytes(32));
    const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
    const browserBinding = hashToken(input.browserSecret);

    await this.store.createOAuthFlow(
      {
        handle: state,
        browserBinding,
        userId: purpose === "link" ? (input.userId ?? null) : null,
        purpose,
        provider: input.provider,
        state,
        nonce,
        codeVerifier,
        returnTo,
        expiresAt: new Date(this.now().getTime() + this.config.flowTtlMs),
      },
      this.config.maxActiveFlowsPerBrowser,
      this.now(),
    );

    const authUrl = await provider.buildAuthUrl({
      state,
      nonce,
      codeChallenge,
      redirectUri: this.redirectUri(input.provider),
    });
    return { authUrl };
  }

  private redirectUri(kind: OAuthProviderKind): string {
    return `${this.config.appOrigin}/auth/oauth/${kind}/callback`;
  }

  async handleCallback(input: {
    callbackUrl: URL;
    browserSecret: string | null;
    currentUserId?: string | null;
  }): Promise<CallbackResult> {
    // Opportunistic cleanup of expired flows.
    await this.store.deleteExpiredFlows(this.now());

    const returnedState = input.callbackUrl.searchParams.get("state") ?? "";
    // Without a browser cookie we cannot match the binding; reject WITHOUT consuming,
    // so a cookieless/wrong-browser callback can never destroy a legitimate flow.
    if (!returnedState || !input.browserSecret) {
      throw new Error("This sign-in attempt could not be verified. Please try again.");
    }
    // Atomic, conditional single-use consume: deletes+returns ONLY if the handle,
    // expiry AND browser binding all match. A binding mismatch matches no row and
    // leaves the legitimate flow intact for the correct browser to complete later.
    const flow = await this.store.consumeOAuthFlow(
      returnedState,
      hashToken(input.browserSecret),
      this.now(),
    );
    if (!flow) {
      throw new Error(
        "This sign-in attempt has expired or could not be verified. Please try again.",
      );
    }
    // Independent state comparison (the provider adapter also checks via the library).
    if (returnedState !== flow.state) throw new Error("Invalid sign-in response");

    const provider = this.provider(flow.provider);
    const identity = await provider.exchange({
      callbackUrl: input.callbackUrl,
      expectedState: flow.state,
      expectedNonce: flow.nonce,
      codeVerifier: flow.codeVerifier,
      redirectUri: this.redirectUri(flow.provider),
    });
    if (identity.provider !== flow.provider) throw new Error("Provider mismatch");

    if (flow.purpose === "link") {
      if (!flow.userId || input.currentUserId !== flow.userId) {
        throw new Error("This link request is not valid for the current account");
      }
      const { created, ownerId } = await this.store.linkIdentity({
        userId: flow.userId,
        provider: identity.provider,
        subject: identity.subject,
        emailAtLink: identity.email,
      });
      // If the identity already belonged to a DIFFERENT account, this is a conflict:
      // never report a successful link, and never change the existing owner.
      if (!created && ownerId !== flow.userId) {
        throw new Error(
          `That ${identity.provider} account is already linked to a different Maths AI account.`,
        );
      }
      return { kind: "linked", userId: flow.userId };
    }

    // purpose === 'login': match strictly by provider subject.
    const existing = await this.store.findUserByIdentity(identity.provider, identity.subject);
    if (existing) {
      if (existing.status === "ACTIVE") {
        return { kind: "logged_in", session: await this.auth.issueSessionForUser(existing.id) };
      }
      return { kind: "pending", userId: existing.id };
    }
    return { kind: "completion_required", identity };
  }

  /** Finish signing up a brand-new OAuth identity. Runs the full Stage 2 lifecycle;
   *  never auto-activates and never bypasses verification or parental consent. */
  async completeSignup(input: CompleteSignupInput): Promise<CallbackResult> {
    const { identity } = input;
    const displayName = input.displayName?.trim();
    if (!displayName || displayName.length > 80) throw new Error("Enter a display name");

    // Decide the email and whether it is already verified by the provider.
    let email: string;
    let providerVerified: boolean;
    if (identity.email && identity.emailVerified && !isDisposable(this.auth, identity.email)) {
      email = identity.email.toLowerCase();
      providerVerified = true;
    } else {
      if (!input.replacementEmail) throw new Error("A permanent email address is required");
      email = input.replacementEmail.toLowerCase();
      this.auth.assertNotDisposable(email); // throws on disposable
      providerVerified = false;
    }

    if (input.ageBand === "UNDER_13" && !input.parentalEmail) {
      throw new Error("A parent or guardian email is required for an under-13 account");
    }
    if (input.schoolId && !(await this.store.schoolExists(input.schoolId))) {
      throw new Error("Unknown school");
    }

    // Email collision with an existing account → never auto-link; require the user
    // to sign in to that account and link from settings (ownership proof).
    if (await this.store.findUserByEmail(email)) return { kind: "email_in_use" };

    // Create the account and claim the identity atomically. If the identity was
    // claimed (e.g. by a concurrent flow) the whole thing rolls back — no orphan
    // user — and we surface a safe conflict rather than a bogus account.
    let user;
    try {
      user = await this.store.createUserWithIdentity(
        {
          email,
          passwordHash: null, // OAuth-only account; no password yet
          ageBand: input.ageBand,
          displayName,
          schoolId: input.schoolId ?? null,
        },
        { provider: identity.provider, subject: identity.subject, emailAtLink: identity.email },
      );
    } catch (err) {
      if ((err as { code?: string }).code === "identity_conflict") {
        return { kind: "identity_in_use" };
      }
      throw err;
    }

    if (providerVerified) {
      await this.store.markEmailVerified(user.id);
    } else {
      await this.issueEmailToken(
        "EMAIL_VERIFICATION",
        user.id,
        email,
        this.config.emailVerificationTtlMs,
        {
          subject: "Verify your Maths AI email",
          intro: "Confirm your email to finish setting up your account:",
          path: "/verify-email",
        },
      );
    }

    if (input.ageBand === "UNDER_13" && input.parentalEmail) {
      const parent = input.parentalEmail.toLowerCase();
      this.auth.assertNotDisposable(parent);
      await this.issueEmailToken(
        "PARENTAL_CONSENT",
        user.id,
        parent,
        this.config.parentalConsentTtlMs,
        {
          subject: "Consent request for your child's Maths AI account",
          intro: "Your child asked to use Maths AI. Give consent here:",
          path: "/parental-consent",
        },
      );
    }

    await this.auth.activateIfEligible(user.id);
    const refreshed = await this.store.findUserById(user.id);
    if (refreshed?.status === "ACTIVE") {
      return { kind: "logged_in", session: await this.auth.issueSessionForUser(user.id) };
    }
    return { kind: "pending", userId: user.id };
  }

  private async issueEmailToken(
    kind: "EMAIL_VERIFICATION" | "PARENTAL_CONSENT",
    userId: string,
    sentTo: string,
    ttlMs: number,
    msg: { subject: string; intro: string; path: string },
  ): Promise<void> {
    const token = generateToken();
    await this.store.createToken({
      userId,
      kind,
      tokenHash: hashToken(token),
      sentTo,
      expiresAt: new Date(this.now().getTime() + ttlMs),
    });
    await this.email.send({
      to: sentTo,
      subject: msg.subject,
      body: `${msg.intro}\n${this.config.appOrigin}${msg.path}?token=${token}`,
    });
  }

  /** Unlink a provider, refusing to remove the account's last sign-in method. The
   *  count/check/delete is atomic under a per-user lock, so two concurrent unlinks
   *  can never both succeed and strip the last method. */
  async unlinkProvider(userId: string, provider: OAuthProviderKind): Promise<void> {
    const { removed } = await this.store.unlinkIdentityIfNotLast(userId, provider);
    if (!removed) {
      throw new Error("You can't remove your only way to sign in. Add another method first.");
    }
  }

  /** On logout: cancel any outstanding OAuth flows for this browser (before the web
   *  layer clears the cookies), so no orphaned flows remain. */
  async cancelBrowserFlows(browserSecret: string | null): Promise<void> {
    if (browserSecret) await this.store.cancelFlowsForBrowser(hashToken(browserSecret));
  }

  /** Hourly sweep of expired flow rows. */
  async sweepExpiredFlows(): Promise<number> {
    return this.store.deleteExpiredFlows(this.now());
  }
}

function isDisposable(auth: AuthService, email: string): boolean {
  try {
    auth.assertNotDisposable(email);
    return false;
  } catch {
    return true;
  }
}

export { domainOfEmail };
