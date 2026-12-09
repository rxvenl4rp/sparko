import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tokenFromEmail } from "./email.js";
import { createAuthHarness, type AuthHarness } from "./testing.js";

let h: AuthHarness;
beforeEach(async () => {
  h = await createAuthHarness();
});
afterEach(async () => {
  await h.close();
});

const PW = "correct horse battery staple";

async function registerAdult(email = "amy@example.test") {
  const { userId } = await h.service.register({
    email,
    password: PW,
    displayName: "Amy",
    ageBand: "ADULT",
  });
  return userId;
}
function verifyLinkFor(to: string): string {
  const msg = h.email.lastTo(to);
  const token = msg ? tokenFromEmail(msg.body) : null;
  if (!token) throw new Error("no token emailed to " + to);
  return token;
}

describe("registration and email verification", () => {
  it("creates a PENDING account and emails a verification link", async () => {
    const id = await registerAdult();
    const u = await h.pg.query<{ status: string }>(`SELECT status FROM users WHERE id=$1`, [id]);
    expect(u.rows[0]!.status).toBe("PENDING");
    expect(h.email.lastTo("amy@example.test")?.subject).toMatch(/verify/i);
  });

  it("cannot log in before the email is verified", async () => {
    await registerAdult();
    await expect(h.service.login("amy@example.test", PW)).rejects.toThrow();
  });

  it("activates on verification, then login issues a working session", async () => {
    const id = await registerAdult();
    await h.service.verifyEmail(verifyLinkFor("amy@example.test"));
    const u = await h.pg.query<{ status: string }>(`SELECT status FROM users WHERE id=$1`, [id]);
    expect(u.rows[0]!.status).toBe("ACTIVE");

    const { token } = await h.service.login("amy@example.test", PW);
    expect(await h.service.validateSession(token)).toEqual({ userId: id });

    await h.service.logout(token);
    expect(await h.service.validateSession(token)).toBeNull();
  });

  it("rejects a wrong password", async () => {
    await registerAdult();
    await h.service.verifyEmail(verifyLinkFor("amy@example.test"));
    await expect(h.service.login("amy@example.test", "wrong password here")).rejects.toThrow();
  });
});

describe("tokens are single-use and expiring", () => {
  it("a verification link cannot be used twice", async () => {
    await registerAdult();
    const link = verifyLinkFor("amy@example.test");
    await h.service.verifyEmail(link);
    await expect(h.service.verifyEmail(link)).rejects.toThrow();
  });

  it("an expired verification link is rejected", async () => {
    await registerAdult();
    const link = verifyLinkFor("amy@example.test");
    h.clock.now = new Date(h.clock.now.getTime() + 2 * 86_400_000); // +2 days
    await expect(h.service.verifyEmail(link)).rejects.toThrow();
  });
});

describe("password recovery", () => {
  it("resets the password and invalidates existing sessions", async () => {
    const id = await registerAdult();
    await h.service.verifyEmail(verifyLinkFor("amy@example.test"));
    const { token: oldSession } = await h.service.login("amy@example.test", PW);

    await h.service.requestPasswordReset("amy@example.test");
    const resetToken = verifyLinkFor("amy@example.test"); // latest email is the reset link
    const NEW = "a brand new passphrase";
    await h.service.resetPassword(resetToken, NEW);

    expect(await h.service.validateSession(oldSession)).toBeNull(); // old session killed
    await expect(h.service.login("amy@example.test", PW)).rejects.toThrow(); // old password dead
    const { token } = await h.service.login("amy@example.test", NEW);
    expect(await h.service.validateSession(token)).toEqual({ userId: id });
  });

  it("does not reveal whether an email exists", async () => {
    await expect(h.service.requestPasswordReset("nobody@example.test")).resolves.toBeUndefined();
    expect(h.email.sent).toHaveLength(0);
  });
});

describe("under-18 safeguarding (under-13 parental consent)", () => {
  it("requires a parental email to register an under-13", async () => {
    await expect(
      h.service.register({
        email: "kid@example.test",
        password: PW,
        displayName: "Kid",
        ageBand: "UNDER_13",
      }),
    ).rejects.toThrow();
  });

  it("stays inactive until BOTH email verification and parental consent", async () => {
    const { userId } = await h.service.register({
      email: "kid@example.test",
      password: PW,
      displayName: "Kid",
      ageBand: "UNDER_13",
      parentalEmail: "parent@example.test",
    });

    // Email verified, but still PENDING without consent.
    await h.service.verifyEmail(verifyLinkFor("kid@example.test"));
    let u = await h.pg.query<{ status: string }>(`SELECT status FROM users WHERE id=$1`, [userId]);
    expect(u.rows[0]!.status).toBe("PENDING");
    await expect(h.service.login("kid@example.test", PW)).rejects.toThrow();

    // Parent consents → now ACTIVE and able to sign in.
    await h.service.recordParentalConsent(verifyLinkFor("parent@example.test"));
    u = await h.pg.query<{ status: string }>(`SELECT status FROM users WHERE id=$1`, [userId]);
    expect(u.rows[0]!.status).toBe("ACTIVE");
    const { token } = await h.service.login("kid@example.test", PW);
    expect(await h.service.validateSession(token)).toEqual({ userId });

    // Consent was recorded in the dedicated table.
    const c = await h.pg.query(
      `SELECT 1 FROM consent_records WHERE user_id=$1 AND type='PARENTAL'`,
      [userId],
    );
    expect(c.rows).toHaveLength(1);
  });
});

describe("school selection", () => {
  it("links a valid school and rejects an unknown one", async () => {
    const id = await registerAdult();
    const school = await h.seedSchool("Test High School");
    await h.service.selectSchool(id, school);
    const u = await h.pg.query<{ school_id: string }>(`SELECT school_id FROM users WHERE id=$1`, [
      id,
    ]);
    expect(u.rows[0]!.school_id).toBe(school);
    await expect(
      h.service.selectSchool(id, "00000000-0000-0000-0000-000000000000"),
    ).rejects.toThrow();
  });
});
