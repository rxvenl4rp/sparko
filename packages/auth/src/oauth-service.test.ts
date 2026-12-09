import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tokenFromEmail } from "./email.js";
import { generateBrowserSecret } from "./oauth-service.js";
import type { ExternalIdentity } from "./ports.js";
import { createAuthHarness, type AuthHarness } from "./testing.js";

let h: AuthHarness;
beforeEach(async () => {
  h = await createAuthHarness();
});
afterEach(async () => {
  await h.close();
});

const googleId = (over: Partial<ExternalIdentity> = {}): ExternalIdentity => ({
  provider: "google",
  subject: "google-sub-1",
  email: "pupil@gmail.com",
  emailVerified: true,
  displayName: "Pupil",
  ...over,
});

/** Run a full begin→callback for 'login', returning the callback result. */
async function loginFlow(
  provider: "google" | "discord",
  identity: ExternalIdentity,
  secret: string,
) {
  h.providers.get(provider)!.next = identity;
  const { authUrl } = await h.oauth.begin({ provider, browserSecret: secret });
  return h.oauth.handleCallback({ callbackUrl: h.callbackUrlFrom(authUrl), browserSecret: secret });
}

describe("new Google account completion (lifecycle enforced)", () => {
  it("adult with provider-verified email → active + logged in", async () => {
    const secret = generateBrowserSecret();
    const r = await loginFlow("google", googleId(), secret);
    expect(r.kind).toBe("completion_required");
    if (r.kind !== "completion_required") return;

    const done = await h.oauth.completeSignup({
      identity: r.identity,
      ageBand: "ADULT",
      displayName: "Pupil",
    });
    expect(done.kind).toBe("logged_in");
    if (done.kind === "logged_in") {
      expect(await h.service.validateSession(done.session.token)).not.toBeNull();
    }
  });

  it("under-13 stays pending until parental consent (no bypass)", async () => {
    const secret = generateBrowserSecret();
    const r = await loginFlow(
      "google",
      googleId({ subject: "g2", email: "kid@gmail.com" }),
      secret,
    );
    if (r.kind !== "completion_required") throw new Error("expected completion");
    const done = await h.oauth.completeSignup({
      identity: r.identity,
      ageBand: "UNDER_13",
      displayName: "Kid",
      parentalEmail: "parent@gmail.com",
    });
    expect(done.kind).toBe("pending"); // provider email verified, but consent still needed
    if (done.kind !== "pending") return;

    // Second login attempt before consent → still pending, cannot get a session.
    const again = await loginFlow(
      "google",
      googleId({ subject: "g2", email: "kid@gmail.com" }),
      secret,
    );
    expect(again.kind).toBe("pending");

    // Parent consents → next login logs in.
    const consent = tokenFromEmail(h.email.lastTo("parent@gmail.com")!.body)!;
    await h.service.recordParentalConsent(consent);
    const third = await loginFlow(
      "google",
      googleId({ subject: "g2", email: "kid@gmail.com" }),
      secret,
    );
    expect(third.kind).toBe("logged_in");
  });
});

describe("Discord unverified email requires our verification", () => {
  it("unverified provider email → pending until our email is verified", async () => {
    const secret = generateBrowserSecret();
    const r = await loginFlow(
      "discord",
      {
        provider: "discord",
        subject: "d1",
        email: "x@gmail.com",
        emailVerified: false,
        displayName: "D",
      },
      secret,
    );
    if (r.kind !== "completion_required") throw new Error("expected completion");
    const done = await h.oauth.completeSignup({
      identity: r.identity,
      ageBand: "ADULT",
      displayName: "D",
      replacementEmail: "real@gmail.com",
    });
    expect(done.kind).toBe("pending");
    // Our verification email was sent; verifying it activates the account.
    await h.service.verifyEmail(tokenFromEmail(h.email.lastTo("real@gmail.com")!.body)!);
    const again = await loginFlow(
      "discord",
      {
        provider: "discord",
        subject: "d1",
        email: "x@gmail.com",
        emailVerified: false,
        displayName: "D",
      },
      secret,
    );
    expect(again.kind).toBe("logged_in");
  });
});

describe("disposable email rejected in OAuth completion", () => {
  it("blocks a disposable provider email with no replacement", async () => {
    const secret = generateBrowserSecret();
    const r = await loginFlow(
      "google",
      googleId({ subject: "g3", email: "x@openmail.pro", emailVerified: true }),
      secret,
    );
    if (r.kind !== "completion_required") throw new Error("expected completion");
    // Disposable provider email is ignored; without a replacement, completion fails.
    await expect(
      h.oauth.completeSignup({ identity: r.identity, ageBand: "ADULT", displayName: "X" }),
    ).rejects.toThrow(/permanent email/i);
    // A disposable replacement is also rejected.
    await expect(
      h.oauth.completeSignup({
        identity: r.identity,
        ageBand: "ADULT",
        displayName: "X",
        replacementEmail: "y@openmail.pro",
      }),
    ).rejects.toThrow(/temporary email/i);
  });
});

describe("identity matched by subject, email never overwritten", () => {
  it("a changed provider email on later login does not change the account email", async () => {
    const secret = generateBrowserSecret();
    const first = await loginFlow(
      "google",
      googleId({ subject: "g4", email: "first@gmail.com" }),
      secret,
    );
    if (first.kind !== "completion_required") throw new Error();
    await h.oauth.completeSignup({ identity: first.identity, ageBand: "ADULT", displayName: "P" });

    // Same subject, different email → logs into the SAME account; email unchanged.
    const second = await loginFlow(
      "google",
      googleId({ subject: "g4", email: "changed@gmail.com" }),
      secret,
    );
    expect(second.kind).toBe("logged_in");
    const row = await h.pg.query<{ email: string }>(
      `SELECT u.email FROM users u JOIN auth_identities i ON i.user_id=u.id WHERE i.subject='g4'`,
    );
    expect(row.rows[0]!.email).toBe("first@gmail.com");
  });
});

describe("email already in use is not auto-linked", () => {
  it("returns email_in_use rather than linking by email match", async () => {
    // Pre-existing password account.
    await h.service.register({
      email: "taken@gmail.com",
      password: "correct horse battery",
      displayName: "Owner",
      ageBand: "ADULT",
    });
    const secret = generateBrowserSecret();
    const r = await loginFlow(
      "google",
      googleId({ subject: "g5", email: "taken@gmail.com" }),
      secret,
    );
    if (r.kind !== "completion_required") throw new Error();
    const done = await h.oauth.completeSignup({
      identity: r.identity,
      ageBand: "ADULT",
      displayName: "X",
    });
    expect(done.kind).toBe("email_in_use");
  });
});
