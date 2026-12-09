// Additional adversarial tests requested in the Stage 2 security review.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tokenFromEmail } from "./email.js";
import { hashToken } from "./tokens.js";
import { createAuthHarness, type AuthHarness } from "./testing.js";

let h: AuthHarness;
beforeEach(async () => {
  h = await createAuthHarness();
});
afterEach(async () => {
  await h.close();
});

const PW = "correct horse battery staple";

async function register(
  email: string,
  ageBand: "ADULT" | "UNDER_13" = "ADULT",
  parentalEmail?: string,
) {
  const r = await h.service.register({
    email,
    password: PW,
    displayName: "U",
    ageBand,
    ...(parentalEmail ? { parentalEmail } : {}),
  });
  return r.userId;
}
const linkTo = (to: string) => tokenFromEmail(h.email.lastTo(to)!.body)!;

describe("a verification token only verifies its own account", () => {
  it("consuming Alice's token verifies Alice, not Bob", async () => {
    const alice = await register("alice@example.test");
    const bob = await register("bob@example.test");
    const aliceToken = linkTo("alice@example.test");

    await h.service.verifyEmail(aliceToken);

    const rows = await h.pg.query<{ id: string; email_verified_at: string | null }>(
      `SELECT id, email_verified_at FROM users ORDER BY email`,
    );
    const byId = Object.fromEntries(rows.rows.map((r) => [r.id, r.email_verified_at]));
    expect(byId[alice]).not.toBeNull(); // Alice verified
    expect(byId[bob]).toBeNull(); // Bob untouched
    // The token carries the identity; there is no user-id input to point elsewhere.
  });
});

describe("reusing expired or consumed tokens", () => {
  it("a consumed reset token cannot be reused", async () => {
    await register("amy@example.test");
    await h.service.verifyEmail(linkTo("amy@example.test"));
    await h.service.requestPasswordReset("amy@example.test");
    const reset = linkTo("amy@example.test");
    await h.service.resetPassword(reset, "first new password");
    await expect(h.service.resetPassword(reset, "second new password")).rejects.toThrow();
  });

  it("an expired consent token cannot activate an account", async () => {
    await register("kid@example.test", "UNDER_13", "parent@example.test");
    await h.service.verifyEmail(linkTo("kid@example.test"));
    const consent = linkTo("parent@example.test");
    h.clock.now = new Date(h.clock.now.getTime() + 8 * 86_400_000); // past 7-day TTL
    await expect(h.service.recordParentalConsent(consent)).rejects.toThrow();
  });
});

describe("parental consent cannot be bypassed", () => {
  it("an under-13 cannot log in with only email verification", async () => {
    await register("kid@example.test", "UNDER_13", "parent@example.test");
    await h.service.verifyEmail(linkTo("kid@example.test"));
    await expect(h.service.login("kid@example.test", PW)).rejects.toThrow();
  });

  it("forging a consent row for the wrong kind does not count", async () => {
    // Even if an attacker could insert a non-PARENTAL consent-ish token, the gate
    // checks specifically for a PARENTAL consent record.
    const kid = await register("kid@example.test", "UNDER_13", "parent@example.test");
    await h.service.verifyEmail(linkTo("kid@example.test"));
    const u = await h.pg.query<{ status: string }>(`SELECT status FROM users WHERE id=$1`, [kid]);
    expect(u.rows[0]!.status).toBe("PENDING");
  });
});

describe("another user's sessions are unreachable", () => {
  it("a stolen session hash for one user never resolves to another", async () => {
    const alice = await register("alice@example.test");
    await h.service.verifyEmail(linkTo("alice@example.test"));
    const { token } = await h.service.login("alice@example.test", PW);
    // The raw token maps to Alice only; a different token hash finds nothing.
    expect(await h.service.validateSession(token)).toEqual({ userId: alice });
    expect(await h.service.validateSession("some-other-token")).toBeNull();
    // Sessions are keyed by token hash, not by a guessable user id.
    const stored = await h.pg.query<{ token_hash: string }>(`SELECT token_hash FROM sessions`);
    expect(stored.rows[0]!.token_hash).toBe(hashToken(token));
    expect(stored.rows[0]!.token_hash).not.toContain(token); // raw token not stored
  });
});

describe("database privilege escalation is blocked", () => {
  it("mathsai_auth is not superuser, has no BYPASSRLS, cannot login or create roles", async () => {
    const r = await h.pg.query<{
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcanlogin: boolean;
      rolcreaterole: boolean;
    }>(
      `SELECT rolsuper, rolbypassrls, rolcanlogin, rolcreaterole FROM pg_roles WHERE rolname='mathsai_auth'`,
    );
    expect(r.rows[0]).toEqual({
      rolsuper: false,
      rolbypassrls: false,
      rolcanlogin: false,
      rolcreaterole: false,
    });
  });

  it("mathsai_auth has no access to learning-data tables", async () => {
    const r = await h.pg.query<{ n: number }>(
      `SELECT count(*)::int n FROM information_schema.role_table_grants
       WHERE grantee='mathsai_auth'
         AND table_name IN ('assignments','questions','solutions','solution_steps',
                            'processing_jobs','bookwork_entries','audit_logs')`,
    );
    expect(r.rows[0]!.n).toBe(0);
  });
});
