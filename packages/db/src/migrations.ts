import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(here, "..", "migrations");

export interface Migration {
  name: string;
  sql: string;
}

/** All .sql migrations in order (file names are zero-padded, so lexical = order). */
export function loadMigrations(): Migration[] {
  return readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((name) => ({ name, sql: readFileSync(join(migrationsDir, name), "utf8") }));
}

/** Minimal runner contract — anything with an async exec(sql) works (PGlite, pg Pool). */
export interface SqlExecutor {
  exec(sql: string): Promise<unknown>;
}

export async function applyMigrations(db: SqlExecutor): Promise<string[]> {
  const applied: string[] = [];
  for (const m of loadMigrations()) {
    // Each migration is one atomic transaction (files are pure DDL).
    await db.exec(`BEGIN;\n${m.sql}\nCOMMIT;`);
    applied.push(m.name);
  }
  return applied;
}
