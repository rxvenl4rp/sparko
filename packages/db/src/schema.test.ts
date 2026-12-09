import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, seedUser, type TestDb } from "./testing.js";

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});

describe("schema", () => {
  it("creates every expected table", async () => {
    const res = await db.pg.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' ORDER BY table_name`,
    );
    const tables = res.rows.map((r) => r.table_name);
    for (const t of [
      "assignments",
      "audit_logs",
      "bookwork_entries",
      "connector_links",
      "connectors",
      "consent_records",
      "processing_jobs",
      "questions",
      "schools",
      "solution_steps",
      "solutions",
      "student_profiles",
      "users",
    ]) {
      expect(tables).toContain(t);
    }
  });

  it("seeds the connector registry with Sparx disabled and manual dev-only", async () => {
    const res = await db.pg.query<{ key: string; enabled: boolean; dev_only: boolean }>(
      `SELECT key, enabled, dev_only FROM connectors ORDER BY key`,
    );
    const byKey = Object.fromEntries(res.rows.map((r) => [r.key, r]));
    expect(byKey.sparx!.enabled).toBe(false);
    expect(byKey.manual!.dev_only).toBe(true);
  });

  it("enforces unique, case-insensitive email", async () => {
    await seedUser(db.pg, { email: "amy@example.test", displayName: "Amy" });
    await expect(
      seedUser(db.pg, { email: "AMY@example.test", displayName: "Amy again" }),
    ).rejects.toThrow();
  });

  it("enforces the question position unique constraint within an assignment", async () => {
    const uid = await seedUser(db.pg, { email: "q@example.test", displayName: "Q" });
    const a = await db.pg.query<{ id: string }>(
      `INSERT INTO assignments (owner_id, connector_key, title) VALUES ($1,'manual','A') RETURNING id`,
      [uid],
    );
    const aid = a.rows[0]!.id;
    await db.pg.query(
      `INSERT INTO questions (assignment_id, owner_id, position, prompt) VALUES ($1,$2,1,'2+2')`,
      [aid, uid],
    );
    await expect(
      db.pg.query(
        `INSERT INTO questions (assignment_id, owner_id, position, prompt) VALUES ($1,$2,1,'3+3')`,
        [aid, uid],
      ),
    ).rejects.toThrow();
  });

  it("enables row-level security on every owned table", async () => {
    const res = await db.pg.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
       WHERE relname IN ('users','assignments','questions','solutions','solution_steps',
                         'processing_jobs','bookwork_entries','connector_links',
                         'consent_records','student_profiles')`,
    );
    for (const row of res.rows) {
      expect(row.relrowsecurity, `${row.relname} RLS enabled`).toBe(true);
      expect(row.relforcerowsecurity, `${row.relname} RLS forced`).toBe(true);
    }
  });
});
