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

const PW = "correct horse battery staple";
const gid = (subject: string, email: string): ExternalIdentity => ({
  provider: "google",
  subject,
  email,
  emailVerified: true,
  displayName: "P",
});

async function activePasswordUser(email: string): Promise<string> {
  const { userId } = await h.service.register({
    email,
    password: PW,
    displayName: "Owner",
    ageBand: "ADULT",
  });
  await h.service.verifyEmail(tokenFromEmail(h.email.lastTo(email)!.body)!);
  return userId;
}

describe("linking is bound to the authenticated user and recent reauth", () => {
  it("links a provider to the signed-in account after reauth", async () => {
    const uid = await activePasswordUser("owner@gmail.com");
    const secret = generateBrowserSecret();
    h.providers.get("google")!.next = gid("link-1", "owner-google@gmail.com");
    const { authUrl } = await h.oauth.begin({
      provider: "google",
      browserSecret: secret,
      purpose: "link",
      userId: uid,
      reauthenticatedAt: h.clock.now,
    });
    const r = await h.oauth.handleCallback({
      callbackUrl: h.callbackUrlFrom(authUrl),
      browserSecret: secret,
      currentUserId: uid,
    });
    expect(r).toEqual({ kind: "linked", userId: uid });
    // Now Google sign-in logs into that same account.
    h.providers.get("google")!.next = gid("link-1", "owner-google@gmail.com");
    const { authUrl: a2 } = await h.oauth.begin({ provider: "google", browserSecret: secret });
    const login = await h.oauth.handleCallback({
      callbackUrl: h.callbackUrlFrom(a2),
      browserSecret: secret,
    });
    expect(login.kind).toBe("logged_in");
  });

  it("refuses to begin a link flow without recent reauth", async () => {
    const uid = await activePasswordUser("o2@gmail.com");
    const stale = new Date(h.clock.now.getTime() - 6 * 60_000); // 6 min ago > 5 min window
    await expect(
      h.oauth.begin({
        provider: "google",
        browserSecret: generateBrowserSecret(),
        purpose: "link",
        userId: uid,
        reauthenticatedAt: stale,
      }),
    ).rejects.toThrow(/re-enter your password/i);
  });

  it("a manipulated callback cannot link to a different user", async () => {
    const owner = await activePasswordUser("o3@gmail.com");
    const attacker = await activePasswordUser("att@gmail.com");
    const secret = generateBrowserSecret();
    h.providers.get("google")!.next = gid("link-3", "x@gmail.com");
    const { authUrl } = await h.oauth.begin({
      provider: "google",
      browserSecret: secret,
      purpose: "link",
      userId: owner,
      reauthenticatedAt: h.clock.now,
    });
    // Attacker completes the callback while authenticated as themselves.
    await expect(
      h.oauth.handleCallback({
        callbackUrl: h.callbackUrlFrom(authUrl),
        browserSecret: secret,
        currentUserId: attacker,
      }),
    ).rejects.toThrow(/not valid for the current account/i);
  });
});

describe("last authentication method cannot be removed", () => {
  it("refuses to unlink the only sign-in method", async () => {
    // OAuth-only account (no password): link google via completion.
    const secret = generateBrowserSecret();
    h.providers.get("google")!.next = gid("solo-1", "solo@gmail.com");
    const { authUrl } = await h.oauth.begin({ provider: "google", browserSecret: secret });
    const r = await h.oauth.handleCallback({
      callbackUrl: h.callbackUrlFrom(authUrl),
      browserSecret: secret,
    });
    if (r.kind !== "completion_required") throw new Error();
    const done = await h.oauth.completeSignup({
      identity: r.identity,
      ageBand: "ADULT",
      displayName: "Solo",
    });
    if (done.kind !== "logged_in") throw new Error("expected login");
    const uid = (await h.service.validateSession(done.session.token))!.userId;
    await expect(h.oauth.unlinkProvider(uid, "google")).rejects.toThrow(/only way to sign in/i);
  });

  it("allows unlinking when another method remains", async () => {
    const uid = await activePasswordUser("multi@gmail.com");
    const secret = generateBrowserSecret();
    h.providers.get("google")!.next = gid("multi-g", "multi-g@gmail.com");
    const { authUrl } = await h.oauth.begin({
      provider: "google",
      browserSecret: secret,
      purpose: "link",
      userId: uid,
      reauthenticatedAt: h.clock.now,
    });
    await h.oauth.handleCallback({
      callbackUrl: h.callbackUrlFrom(authUrl),
      browserSecret: secret,
      currentUserId: uid,
    });
    // Password + google linked → unlinking google is allowed.
    await expect(h.oauth.unlinkProvider(uid, "google")).resolves.toBeUndefined();
  });
});

describe("return_to validation", () => {
  it("rejects external and malformed return paths", async () => {
    const secret = generateBrowserSecret();
    for (const bad of ["https://evil.test/x", "//evil.test", "/\\evil", "javascript:alert(1)"]) {
      await expect(
        h.oauth.begin({ provider: "google", browserSecret: secret, returnTo: bad }),
      ).rejects.toThrow(/invalid return path/i);
    }
  });
  it("accepts a same-origin path", async () => {
    const secret = generateBrowserSecret();
    await expect(
      h.oauth.begin({ provider: "google", browserSecret: secret, returnTo: "/dashboard" }),
    ).resolves.toBeDefined();
  });
});
