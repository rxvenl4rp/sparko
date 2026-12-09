// Regressions for the three Stage 3 review findings:
//  1. A wrong-browser callback must NOT consume/destroy a legitimate flow.
//  2. An identity already linked to another account must not report a link.
//  3. Concurrent unlinks must never strip the last sign-in method.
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
const gid = (subject: string, email = `${subject}@gmail.com`): ExternalIdentity => ({
  provider: "google",
  subject,
  email,
  emailVerified: true,
  displayName: "P",
});
async function activeUser(email: string): Promise<string> {
  const { userId } = await h.service.register({
    email,
    password: PW,
    displayName: "U",
    ageBand: "ADULT",
  });
  await h.service.verifyEmail(tokenFromEmail(h.email.lastTo(email)!.body)!);
  return userId;
}

describe("1. wrong-browser callback does not consume a legitimate flow", () => {
  it("rejects the wrong browser, then the correct browser completes the same flow", async () => {
    const secret = generateBrowserSecret();
    h.providers.get("google")!.next = gid("flow1");
    const { authUrl } = await h.oauth.begin({ provider: "google", browserSecret: secret });
    const callbackUrl = h.callbackUrlFrom(authUrl);

    // Attacker/other browser presents a different cookie → rejected, flow preserved.
    await expect(
      h.oauth.handleCallback({ callbackUrl, browserSecret: generateBrowserSecret() }),
    ).rejects.toThrow(/could not be verified|expired/i);

    // The legitimate browser can still complete the very same flow.
    h.providers.get("google")!.next = gid("flow1");
    const ok = await h.oauth.handleCallback({ callbackUrl, browserSecret: secret });
    expect(ok.kind).toBe("completion_required");
  });

  it("a cookieless callback also does not consume the flow", async () => {
    const secret = generateBrowserSecret();
    h.providers.get("google")!.next = gid("flow2");
    const { authUrl } = await h.oauth.begin({ provider: "google", browserSecret: secret });
    const callbackUrl = h.callbackUrlFrom(authUrl);
    await expect(h.oauth.handleCallback({ callbackUrl, browserSecret: null })).rejects.toThrow(
      /could not be verified/i,
    );
    h.providers.get("google")!.next = gid("flow2");
    expect((await h.oauth.handleCallback({ callbackUrl, browserSecret: secret })).kind).toBe(
      "completion_required",
    );
  });
});

describe("2. an identity cannot be linked to two different accounts", () => {
  async function linkGoogleTo(userId: string, subject: string) {
    const secret = generateBrowserSecret();
    h.providers.get("google")!.next = gid(subject, "shared@gmail.com");
    const { authUrl } = await h.oauth.begin({
      provider: "google",
      browserSecret: secret,
      purpose: "link",
      userId,
      reauthenticatedAt: h.clock.now,
    });
    return h.oauth.handleCallback({
      callbackUrl: h.callbackUrlFrom(authUrl),
      browserSecret: secret,
      currentUserId: userId,
    });
  }

  it("refuses to link an identity already owned by another account, leaving the owner unchanged", async () => {
    const alice = await activeUser("alice@gmail.com");
    const bob = await activeUser("bob@gmail.com");

    const first = await linkGoogleTo(alice, "shared-sub");
    expect(first).toEqual({ kind: "linked", userId: alice });

    // Bob tries to link the SAME google identity → conflict, not a success.
    await expect(linkGoogleTo(bob, "shared-sub")).rejects.toThrow(/already linked to a different/i);

    // The identity still belongs to Alice only.
    const owner = await h.pg.query<{ user_id: string }>(
      `SELECT user_id FROM auth_identities WHERE provider='google' AND subject='shared-sub'`,
    );
    expect(owner.rows).toHaveLength(1);
    expect(owner.rows[0]!.user_id).toBe(alice);
  });

  it("re-linking the same identity to the same account is idempotent (no error)", async () => {
    const alice = await activeUser("alice2@gmail.com");
    expect((await linkGoogleTo(alice, "idem-sub")).kind).toBe("linked");
    expect((await linkGoogleTo(alice, "idem-sub")).kind).toBe("linked");
  });
});

describe("3. concurrent unlinks never strip the last sign-in method", () => {
  it("two racing unlinks leave at least one method", async () => {
    // Account with password + google + discord (3 methods).
    const uid = await activeUser("multi@gmail.com");
    for (const [provider, subject] of [
      ["google", "g-multi"],
      ["discord", "d-multi"],
    ] as const) {
      const secret = generateBrowserSecret();
      h.providers.get(provider)!.next = {
        provider,
        subject,
        email: `${subject}@gmail.com`,
        emailVerified: true,
        displayName: "P",
      };
      const { authUrl } = await h.oauth.begin({
        provider,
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
    }

    // Race the two unlinks while a password is still set.
    const results = await Promise.allSettled([
      h.oauth.unlinkProvider(uid, "google"),
      h.oauth.unlinkProvider(uid, "discord"),
    ]);
    const remaining = await h.pg.query<{ n: number }>(
      `SELECT (CASE WHEN password_hash IS NOT NULL THEN 1 ELSE 0 END)
            + (SELECT count(*) FROM auth_identities WHERE user_id=$1) AS n
       FROM users WHERE id=$1`,
      [uid],
    );
    // With a password still set, both identities may be removed, but a method
    // always remains.
    expect(Number(remaining.rows[0]!.n)).toBeGreaterThanOrEqual(1);
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
  });

  it("with no password, two racing unlinks keep exactly one identity", async () => {
    // OAuth-only account with two identities and NO password.
    const secret0 = generateBrowserSecret();
    h.providers.get("google")!.next = gid("solo-g", "solo@gmail.com");
    const { authUrl } = await h.oauth.begin({ provider: "google", browserSecret: secret0 });
    const r = await h.oauth.handleCallback({
      callbackUrl: h.callbackUrlFrom(authUrl),
      browserSecret: secret0,
    });
    if (r.kind !== "completion_required") throw new Error();
    const done = await h.oauth.completeSignup({
      identity: r.identity,
      ageBand: "ADULT",
      displayName: "Solo",
    });
    if (done.kind !== "logged_in") throw new Error();
    const uid = (await h.service.validateSession(done.session.token))!.userId;
    // Link a second identity (discord) after reauth-equivalent (OAuth-only: link flow
    // still requires reauth; simulate recent reauth timestamp).
    const secret1 = generateBrowserSecret();
    h.providers.get("discord")!.next = {
      provider: "discord",
      subject: "solo-d",
      email: "solo-d@gmail.com",
      emailVerified: true,
      displayName: "S",
    };
    const { authUrl: a2 } = await h.oauth.begin({
      provider: "discord",
      browserSecret: secret1,
      purpose: "link",
      userId: uid,
      reauthenticatedAt: h.clock.now,
    });
    await h.oauth.handleCallback({
      callbackUrl: h.callbackUrlFrom(a2),
      browserSecret: secret1,
      currentUserId: uid,
    });

    // Race two unlinks: exactly one must be refused so one identity remains.
    const results = await Promise.allSettled([
      h.oauth.unlinkProvider(uid, "google"),
      h.oauth.unlinkProvider(uid, "discord"),
    ]);
    const refused = results.filter((r) => r.status === "rejected").length;
    expect(refused).toBe(1);
    const remaining = await h.pg.query<{ n: number }>(
      `SELECT count(*)::int n FROM auth_identities WHERE user_id=$1`,
      [uid],
    );
    expect(Number(remaining.rows[0]!.n)).toBe(1);
  });
});
