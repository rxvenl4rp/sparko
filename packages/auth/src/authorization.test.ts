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

async function activeUser(email: string, name: string): Promise<string> {
  const { userId } = await h.service.register({
    email,
    password: PW,
    displayName: name,
    ageBand: "ADULT",
  });
  const link = tokenFromEmail(h.email.lastTo(email)!.body)!;
  await h.service.verifyEmail(link);
  return userId;
}

describe("session → user authorization", () => {
  it("a session resolves to exactly its own user", async () => {
    const alice = await activeUser("alice@example.test", "Alice");
    const bob = await activeUser("bob@example.test", "Bob");
    const a = await h.service.login("alice@example.test", PW);
    const b = await h.service.login("bob@example.test", PW);
    expect(await h.service.validateSession(a.token)).toEqual({ userId: alice });
    expect(await h.service.validateSession(b.token)).toEqual({ userId: bob });
    expect(alice).not.toEqual(bob);
  });

  it("the user id from a session drives RLS: that user sees only their own data", async () => {
    const alice = await activeUser("alice@example.test", "Alice");
    const bob = await activeUser("bob@example.test", "Bob");
    // Give each an assignment (as owner role).
    for (const uid of [alice, bob]) {
      await h.pg.query(
        `INSERT INTO assignments (owner_id, connector_key, title) VALUES ($1,'manual','hw')`,
        [uid],
      );
    }
    const { token } = await h.service.login("alice@example.test", PW);
    const { userId } = (await h.service.validateSession(token))!;
    // Using that id as the RLS context returns only Alice's rows.
    const rows = await h.asApp(userId, (q) =>
      q(`SELECT owner_id FROM assignments`).then((r) => r.rows),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.owner_id).toBe(alice);
  });
});

describe("the student role cannot touch auth tables", () => {
  it("mathsai_app has no access to sessions or auth_tokens", async () => {
    await activeUser("alice@example.test", "Alice");
    await h.service.login("alice@example.test", PW);
    await expect(
      h.asApp("00000000-0000-0000-0000-000000000000", (q) => q(`SELECT * FROM sessions`)),
    ).rejects.toThrow(); // permission denied
    await expect(
      h.asApp("00000000-0000-0000-0000-000000000000", (q) => q(`SELECT * FROM auth_tokens`)),
    ).rejects.toThrow();
  });
});

describe("account enumeration resistance", () => {
  it("registering an existing email does not error or reveal the account", async () => {
    await activeUser("amy@example.test", "Amy");
    const before = h.email.sent.length;
    await expect(
      h.service.register({
        email: "amy@example.test",
        password: PW,
        displayName: "Someone",
        ageBand: "ADULT",
      }),
    ).resolves.toBeDefined();
    // A notice goes to the address, but no new account is created.
    const count = await h.pg.query<{ n: number }>(
      `SELECT count(*)::int n FROM users WHERE lower(email)='amy@example.test'`,
    );
    expect(count.rows[0]!.n).toBe(1);
    expect(h.email.sent.length).toBeGreaterThan(before);
  });
});
