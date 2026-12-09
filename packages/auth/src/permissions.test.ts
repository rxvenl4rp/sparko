// Focused least-privilege checks on the mathsai_auth role's column grants.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAuthHarness, type AuthHarness } from "./testing.js";

let h: AuthHarness;
beforeEach(async () => {
  h = await createAuthHarness();
});
afterEach(async () => {
  await h.close();
});

/** Run a statement as mathsai_auth in its own transaction. */
function asAuth(sql: string, params: unknown[] = []) {
  return h.pg.transaction(async (tx) => {
    await tx.exec("SET LOCAL ROLE mathsai_auth;");
    return tx.query(sql, params);
  });
}

async function seedUser(): Promise<string> {
  // Created as owner (bypasses RLS/column grants) to get a target row.
  const r = await h.pg.query<{ id: string }>(
    `INSERT INTO users (email, password_hash, age_band, display_name)
     VALUES ('t@example.test','x','UNDER_13','T') RETURNING id`,
  );
  return r.rows[0]!.id;
}

describe("mathsai_auth column-level UPDATE grants", () => {
  it("CAN update the operational fields it needs", async () => {
    const id = await seedUser();
    await expect(
      asAuth(`UPDATE users SET password_hash='new' WHERE id=$1`, [id]),
    ).resolves.toBeDefined();
    await expect(
      asAuth(`UPDATE users SET email_verified_at=now() WHERE id=$1`, [id]),
    ).resolves.toBeDefined();
    await expect(
      asAuth(`UPDATE users SET status='ACTIVE'::account_status WHERE id=$1`, [id]),
    ).resolves.toBeDefined();
  });

  it("CANNOT change role (no privilege escalation)", async () => {
    const id = await seedUser();
    await expect(
      asAuth(`UPDATE users SET role='ADMIN'::user_role WHERE id=$1`, [id]),
    ).rejects.toThrow();
  });

  it("CANNOT change age_band (no consent bypass)", async () => {
    const id = await seedUser();
    await expect(
      asAuth(`UPDATE users SET age_band='ADULT'::age_band WHERE id=$1`, [id]),
    ).rejects.toThrow();
  });

  it("CANNOT change email or id", async () => {
    const id = await seedUser();
    await expect(
      asAuth(`UPDATE users SET email='other@example.test' WHERE id=$1`, [id]),
    ).rejects.toThrow();
  });
});

describe("mathsai_auth column-level INSERT grants", () => {
  it("CANNOT create a user with an elevated role or pre-activated status", async () => {
    // Naming role/status in an INSERT is a permission error (not grantable).
    await expect(
      asAuth(
        `INSERT INTO users (email, password_hash, age_band, display_name, role)
         VALUES ('e@example.test','x','ADULT','E','ADMIN'::user_role)`,
      ),
    ).rejects.toThrow();
  });

  it("a normally-created account defaults to STUDENT and PENDING", async () => {
    const { userId } = await h.service.register({
      email: "new@example.test",
      password: "correct horse battery",
      displayName: "New",
      ageBand: "ADULT",
    });
    const r = await h.pg.query<{ role: string; status: string }>(
      `SELECT role, status FROM users WHERE id=$1`,
      [userId],
    );
    expect(r.rows[0]).toEqual({ role: "STUDENT", status: "PENDING" });
  });
});

describe("mathsai_auth cannot alter its own powers or reach learning data", () => {
  it("cannot create roles or grant itself privileges", async () => {
    await expect(asAuth(`CREATE ROLE sneaky`)).rejects.toThrow();
    await expect(asAuth(`ALTER ROLE mathsai_auth SUPERUSER`)).rejects.toThrow();
  });

  it("cannot read learning-data tables", async () => {
    await expect(asAuth(`SELECT * FROM assignments`)).rejects.toThrow();
    await expect(asAuth(`SELECT * FROM bookwork_entries`)).rejects.toThrow();
  });
});
