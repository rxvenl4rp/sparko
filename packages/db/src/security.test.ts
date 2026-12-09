// Adversarial security tests for the row-level-security implementation.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, seedAssignment, seedUser, type TestDb } from "./testing.js";

let db: TestDb;
let alice: string;
let bob: string;

beforeAll(async () => {
  db = await createTestDb();
  alice = await seedUser(db.pg, { email: "a@example.test", displayName: "Alice" });
  bob = await seedUser(db.pg, { email: "b@example.test", displayName: "Bob" });
  await seedAssignment(db.pg, alice, "Alice A");
  await seedAssignment(db.pg, bob, "Bob B");
  // An audit entry for each, written as superuser.
  for (const uid of [alice, bob]) {
    await db.pg.query(
      `INSERT INTO audit_logs (actor_id, action, entity_type) VALUES ($1,'login','user')`,
      [uid],
    );
  }
});
afterAll(async () => {
  await db.close();
});

describe("role hardening", () => {
  it("mathsai_app is not a superuser and cannot bypass RLS", async () => {
    const r = await db.pg.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname='mathsai_app'`,
    );
    expect(r.rows[0]!.rolsuper).toBe(false);
    expect(r.rows[0]!.rolbypassrls).toBe(false);
  });

  it("mathsai_app owns no tables", async () => {
    const r = await db.pg.query(
      `SELECT c.relname FROM pg_class c JOIN pg_roles o ON c.relowner=o.oid
       WHERE o.rolname='mathsai_app' AND c.relkind='r'`,
    );
    expect(r.rows).toHaveLength(0);
  });

  it("every owned table has RLS enabled and forced", async () => {
    const r = await db.pg.query<{ relname: string; f: boolean; e: boolean }>(
      `SELECT relname, relrowsecurity e, relforcerowsecurity f FROM pg_class
       WHERE relname IN ('users','student_profiles','consent_records','connector_links',
         'assignments','questions','solutions','solution_steps','processing_jobs',
         'bookwork_entries','audit_logs')`,
    );
    for (const row of r.rows) {
      expect(row.e, `${row.relname} enabled`).toBe(true);
      expect(row.f, `${row.relname} forced`).toBe(true);
    }
  });
});

describe("user context cannot be abused", () => {
  it("an invalid (non-UUID) context fails closed — errors, never leaks", async () => {
    await expect(
      db.pg.transaction(async (tx) => {
        await tx.exec("SET LOCAL ROLE mathsai_app;");
        await tx.exec("SET LOCAL app.current_user_id = 'not-a-uuid';");
        return tx.query("SELECT id FROM assignments");
      }),
    ).rejects.toThrow();
  });

  it("no context set — the app role sees nothing", async () => {
    const rows = await db.asAnon((q) => q("SELECT id FROM assignments").then((r) => r.rows));
    expect(rows).toHaveLength(0);
  });

  it("RLS follows the context value: it is a TRUSTED input the app must set from the session", async () => {
    // Demonstrates the trust boundary: whoever sets app.current_user_id controls
    // visibility. The app must set it only from the authenticated session and must
    // use parameterised queries so it can never be set from user input.
    const asAlice = await db.asUser(alice, (q) =>
      q("SELECT count(*)::int n FROM assignments").then((r) => r.rows[0]!.n),
    );
    const asBob = await db.asUser(bob, (q) =>
      q("SELECT count(*)::int n FROM assignments").then((r) => r.rows[0]!.n),
    );
    expect(asAlice).toBe(1);
    expect(asBob).toBe(1);
  });
});

describe("audit log is append-only for the app role", () => {
  it("the app role cannot read audit_logs at all", async () => {
    // No SELECT grant and no SELECT policy: the read is rejected.
    await expect(db.asUser(alice, (q) => q("SELECT * FROM audit_logs"))).rejects.toThrow();
  });

  it("the app role can append its own audit entry but not one attributed to another user", async () => {
    await db.asUser(alice, (q) =>
      q(`INSERT INTO audit_logs (actor_id, action, entity_type) VALUES ($1,'view','assignment')`, [
        alice,
      ]),
    );
    await expect(
      db.asUser(alice, (q) =>
        q(
          `INSERT INTO audit_logs (actor_id, action, entity_type) VALUES ($1,'spoof','assignment')`,
          [bob],
        ),
      ),
    ).rejects.toThrow();
  });
});
