// Multi-tab, concurrency, browser-binding and logout coordination tests.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateBrowserSecret } from "./oauth-service.js";
import { hashToken } from "./tokens.js";
import type { ExternalIdentity } from "./ports.js";
import { createAuthHarness, type AuthHarness } from "./testing.js";

let h: AuthHarness;
beforeEach(async () => {
  h = await createAuthHarness();
});
afterEach(async () => {
  await h.close();
});

const gid = (subject: string): ExternalIdentity => ({
  provider: "google",
  subject,
  email: `${subject}@gmail.com`,
  emailVerified: true,
  displayName: "P",
});

async function activeFlowCount(binding: string): Promise<number> {
  const r = await h.pg.query<{ n: number }>(
    `SELECT count(*)::int n FROM auth_oauth_flows WHERE browser_binding=$1`,
    [binding],
  );
  return r.rows[0]!.n;
}

describe("multiple tabs on one browser", () => {
  it("two tabs complete in reverse order without interfering", async () => {
    const secret = generateBrowserSecret();
    h.providers.get("google")!.next = gid("tabA");
    const a = await h.oauth.begin({ provider: "google", browserSecret: secret });
    h.providers.get("discord")!.next = {
      provider: "discord",
      subject: "tabB",
      email: "tabb@gmail.com",
      emailVerified: true,
      displayName: "B",
    };
    const b = await h.oauth.begin({ provider: "discord", browserSecret: secret });

    // Complete B first, then A — each resolves its own flow.
    const rb = await h.oauth.handleCallback({
      callbackUrl: h.callbackUrlFrom(b.authUrl),
      browserSecret: secret,
    });
    h.providers.get("google")!.next = gid("tabA");
    const ra = await h.oauth.handleCallback({
      callbackUrl: h.callbackUrlFrom(a.authUrl),
      browserSecret: secret,
    });
    expect(rb.kind).toBe("completion_required");
    expect(ra.kind).toBe("completion_required");
    if (rb.kind === "completion_required") expect(rb.identity.subject).toBe("tabB");
    if (ra.kind === "completion_required") expect(ra.identity.subject).toBe("tabA");
  });
});

describe("per-browser cap of five with LRU eviction (atomic)", () => {
  it("many concurrent begins leave exactly 5 active flows", async () => {
    const secret = generateBrowserSecret();
    const binding = hashToken(secret);
    await Promise.all(
      Array.from({ length: 12 }, () =>
        h.oauth.begin({ provider: "google", browserSecret: secret }),
      ),
    );
    expect(await activeFlowCount(binding)).toBe(5);
  });
});

describe("browser-binding checks", () => {
  it("rejects a callback with no browser cookie", async () => {
    const secret = generateBrowserSecret();
    h.providers.get("google")!.next = gid("nb");
    const { authUrl } = await h.oauth.begin({ provider: "google", browserSecret: secret });
    await expect(
      h.oauth.handleCallback({ callbackUrl: h.callbackUrlFrom(authUrl), browserSecret: null }),
    ).rejects.toThrow(/could not be verified/i);
  });

  it("rejects a callback from a different browser (mismatched cookie)", async () => {
    const secret = generateBrowserSecret();
    h.providers.get("google")!.next = gid("mb");
    const { authUrl } = await h.oauth.begin({ provider: "google", browserSecret: secret });
    await expect(
      h.oauth.handleCallback({
        callbackUrl: h.callbackUrlFrom(authUrl),
        browserSecret: generateBrowserSecret(), // a different browser
      }),
    ).rejects.toThrow(/could not be verified/i);
  });

  it("browser binding is stored as a hash, not the raw secret", async () => {
    const secret = generateBrowserSecret();
    await h.oauth.begin({ provider: "google", browserSecret: secret });
    const r = await h.pg.query<{ browser_binding: string }>(
      `SELECT browser_binding FROM auth_oauth_flows LIMIT 1`,
    );
    expect(r.rows[0]!.browser_binding).toBe(hashToken(secret));
    expect(r.rows[0]!.browser_binding).not.toBe(secret);
  });

  it("a consumed flow cannot be replayed", async () => {
    const secret = generateBrowserSecret();
    h.providers.get("google")!.next = gid("rp");
    const { authUrl } = await h.oauth.begin({ provider: "google", browserSecret: secret });
    const cb = h.callbackUrlFrom(authUrl);
    await h.oauth.handleCallback({ callbackUrl: cb, browserSecret: secret });
    await expect(
      h.oauth.handleCallback({ callbackUrl: cb, browserSecret: secret }),
    ).rejects.toThrow(/expired/i);
  });
});

describe("expiry and sweep", () => {
  it("an expired flow is rejected and swept", async () => {
    const secret = generateBrowserSecret();
    const binding = hashToken(secret);
    h.providers.get("google")!.next = gid("ex");
    const { authUrl } = await h.oauth.begin({ provider: "google", browserSecret: secret });
    h.clock.now = new Date(h.clock.now.getTime() + 11 * 60_000); // past 10-min TTL
    await expect(
      h.oauth.handleCallback({ callbackUrl: h.callbackUrlFrom(authUrl), browserSecret: secret }),
    ).rejects.toThrow(/expired/i);
    const swept = await h.oauth.sweepExpiredFlows();
    expect(swept).toBeGreaterThanOrEqual(0);
    expect(await activeFlowCount(binding)).toBe(0);
  });
});

describe("logout coordination", () => {
  it("logout cancels outstanding flows; a later callback is rejected cleanly", async () => {
    const secret = generateBrowserSecret();
    const binding = hashToken(secret);
    h.providers.get("google")!.next = gid("lo");
    const { authUrl } = await h.oauth.begin({ provider: "google", browserSecret: secret });
    expect(await activeFlowCount(binding)).toBe(1);

    await h.oauth.cancelBrowserFlows(secret); // logout step
    expect(await activeFlowCount(binding)).toBe(0); // no orphaned flows

    await expect(
      h.oauth.handleCallback({ callbackUrl: h.callbackUrlFrom(authUrl), browserSecret: secret }),
    ).rejects.toThrow(/expired/i);
  });
});
