// Production migration runner. Applies any pending .sql migrations to the
// database at DATABASE_URL, in order, recording each in schema_migrations so it
// runs exactly once. Run with an admin/owner connection (migrations create roles
// and policies); the app itself connects as the non-privileged mathsai_app role.
//
//   DATABASE_URL=postgres://... node --experimental-strip-types src/migrate.ts
import { Client } from "pg";
import { loadMigrations } from "./migrations.js";

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");

  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name       text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
    `);
    const done = new Set(
      (await client.query<{ name: string }>(`SELECT name FROM schema_migrations`)).rows.map(
        (r) => r.name,
      ),
    );

    let applied = 0;
    for (const m of loadMigrations()) {
      if (done.has(m.name)) continue;
      process.stdout.write(`applying ${m.name} ... `);
      await client.query("BEGIN");
      try {
        await client.query(m.sql);
        await client.query(`INSERT INTO schema_migrations (name) VALUES ($1)`, [m.name]);
        await client.query("COMMIT");
        applied++;
        process.stdout.write("ok\n");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }
    console.log(applied === 0 ? "already up to date" : `applied ${applied} migration(s)`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
