#!/usr/bin/env node
// Refresh the vendored disposable-domain blocklist. Run manually, review the diff,
// and commit. Intended cadence: monthly (see docs/oauth-auth.md).
//
//   node scripts/update-disposable-list.mjs          # show what would change
//   node scripts/update-disposable-list.mjs --write  # write the new list
//
// Source: CC0 list at github.com/disposable-email-domains/disposable-email-domains.
// The file is pinned by content hash, recorded below after each update.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE =
  "https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/master/disposable_email_blocklist.conf";
const dataDir = join(dirname(fileURLToPath(import.meta.url)), "..", "packages", "auth", "data");
const blockPath = join(dataDir, "disposable-domains.txt");
const allowPath = join(dataDir, "email-allowlist.txt");

function loadSet(path) {
  try {
    return new Set(
      readFileSync(path, "utf8")
        .split("\n")
        .map((l) => l.trim().toLowerCase())
        .filter((l) => l && !l.startsWith("#")),
    );
  } catch {
    return new Set();
  }
}

const res = await fetch(SOURCE);
if (!res.ok) {
  console.error(`Fetch failed: HTTP ${res.status}`);
  process.exit(1);
}
const text = await res.text();
const sha = createHash("sha256").update(text).digest("hex");

const incoming = new Set(
  text
    .split("\n")
    .map((l) => l.trim().toLowerCase())
    .filter((l) => l && !l.startsWith("#")),
);
const current = loadSet(blockPath);
const allow = loadSet(allowPath);

const added = [...incoming].filter((d) => !current.has(d));
const removed = [...current].filter((d) => !incoming.has(d));
// A domain on BOTH the incoming blocklist and the allowlist is a conflict that a
// human must resolve before committing — the allowlist must never silently
// override the blocklist.
const conflicts = [...incoming].filter((d) => allow.has(d)).sort();

console.log(`source sha256: ${sha}`);
console.log(`incoming: ${incoming.size}  current: ${current.size}`);
console.log(`added: ${added.length}  removed: ${removed.length}`);
if (conflicts.length) {
  console.error(
    `CONFLICTS (on both blocklist and allowlist) — resolve by hand:\n  ${conflicts.join("\n  ")}`,
  );
  process.exit(2);
}

if (process.argv.includes("--write")) {
  writeFileSync(blockPath, text);
  console.log(`Wrote ${blockPath}. Record sha256 ${sha} and today's date in docs/oauth-auth.md.`);
} else {
  console.log("Dry run. Re-run with --write to update, then review the diff and commit.");
}
