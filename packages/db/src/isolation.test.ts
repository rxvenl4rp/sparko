// The central security test: one student can never reach another student's data.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, seedAssignment, seedUser, type TestDb } from "./testing.js";

let db: TestDb;
let alice: string;
let bob: string;
let aliceAssignment: string;
let bobAssignment: string;

beforeAll(async () => {
  db = await createTestDb();
  alice = await seedUser(db.pg, { email: "alice@example.test", displayName: "Alice" });
  bob = await seedUser(db.pg, { email: "bob@example.test", displayName: "Bob" });
  aliceAssignment = await seedAssignment(db.pg, alice, "Alice's homework");
  bobAssignment = await seedAssignment(db.pg, bob, "Bob's homework");
  // Give each a question, solution, step and bookwork entry (as superuser).
  for (const [uid, aid, label] of [
    [alice, aliceAssignment, "alice"],
    [bob, bobAssignment, "bob"],
  ] as const) {
    const q = await db.pg.query<{ id: string }>(
      `INSERT INTO questions (assignment_id, owner_id, position, prompt) VALUES ($1,$2,1,'solve') RETURNING id`,
      [aid, uid],
    );
    const s = await db.pg.query<{ id: string }>(
      `INSERT INTO solutions (question_id, owner_id, provider_key, final_answer) VALUES ($1,$2,'fake','42') RETURNING id`,
      [q.rows[0]!.id, uid],
    );
    await db.pg.query(
      `INSERT INTO solution_steps (solution_id, owner_id, position, kind, content) VALUES ($1,$2,1,'HINT','think')`,
      [s.rows[0]!.id, uid],
    );
    await db.pg.query(
      `INSERT INTO bookwork_entries (owner_id, assignment_id, code, question_label, answer) VALUES ($1,$2,'BW1',$3,'42')`,
      [uid, aid, label],
    );
  }
});
afterAll(async () => {
  await db.close();
});

describe("student data isolation (row-level security)", () => {
  it("a student sees only their own assignments", async () => {
    const rows = await db.asUser(alice, (q) =>
      q(`SELECT id, title FROM assignments`).then((r) => r.rows),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.title).toBe("Alice's homework");
  });

  it("cannot read another student's assignment even by its exact id", async () => {
    const rows = await db.asUser(alice, (q) =>
      q(`SELECT id FROM assignments WHERE id = $1`, [bobAssignment]).then((r) => r.rows),
    );
    expect(rows).toHaveLength(0);
  });

  it("cannot read another student's questions, solutions, steps or bookwork", async () => {
    await db.asUser(alice, async (q) => {
      for (const table of ["questions", "solutions", "solution_steps", "bookwork_entries"]) {
        const r = await q(`SELECT owner_id FROM ${table}`);
        expect(
          r.rows.every((row) => row.owner_id === alice),
          `${table} leaks`,
        ).toBe(true);
      }
    });
  });

  it("cannot update another student's row (0 rows affected)", async () => {
    await db.asUser(alice, async (q) => {
      await q(`UPDATE assignments SET title = 'hacked' WHERE id = $1`, [bobAssignment]);
    });
    // Verify as superuser that Bob's row is untouched.
    const check = await db.pg.query<{ title: string }>(
      `SELECT title FROM assignments WHERE id = $1`,
      [bobAssignment],
    );
    expect(check.rows[0]!.title).toBe("Bob's homework");
  });

  it("cannot delete another student's row", async () => {
    await db.asUser(alice, (q) => q(`DELETE FROM assignments WHERE id = $1`, [bobAssignment]));
    const check = await db.pg.query(`SELECT 1 FROM assignments WHERE id = $1`, [bobAssignment]);
    expect(check.rows).toHaveLength(1);
  });

  it("cannot insert a row owned by another student (WITH CHECK blocks it)", async () => {
    await expect(
      db.asUser(alice, (q) =>
        q(`INSERT INTO assignments (owner_id, connector_key, title) VALUES ($1,'manual','spoof')`, [
          bob,
        ]),
      ),
    ).rejects.toThrow();
  });

  it("a student sees only their own user row", async () => {
    const rows = await db.asUser(alice, (q) => q(`SELECT id FROM users`).then((r) => r.rows));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(alice);
  });

  it("an unscoped connection (no user set) sees nothing", async () => {
    const rows = await db.asAnon((q) => q(`SELECT id FROM assignments`).then((r) => r.rows));
    expect(rows).toHaveLength(0);
  });
});
