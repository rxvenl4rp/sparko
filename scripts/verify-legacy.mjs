#!/usr/bin/env node
// Confirms legacy/extension/ is byte-for-byte identical to the original upload.
// The checksums in legacy/CHECKSUMS.sha256 were taken from the original files.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../legacy/", import.meta.url).pathname;
const expected = new Map(
  readFileSync(join(root, "CHECKSUMS.sha256"), "utf8")
    .trim()
    .split("\n")
    .map((line) => {
      const [hash, path] = line.split(/\s+/);
      return [path, hash];
    }),
);

const problems = [];
const present = readdirSync(join(root, "extension")).map((f) => `extension/${f}`);

for (const [path, hash] of expected) {
  if (!present.includes(path)) {
    problems.push(`missing: ${path}`);
    continue;
  }
  const actual = createHash("sha256")
    .update(readFileSync(join(root, path)))
    .digest("hex");
  if (actual !== hash) problems.push(`changed: ${path}`);
}
for (const path of present) {
  if (!expected.has(path)) problems.push(`unexpected new file: ${path}`);
}

if (problems.length) {
  console.error(
    "verify-legacy: the legacy extension has been modified.\n  " + problems.join("\n  "),
  );
  process.exit(1);
}
console.log(`verify-legacy: all ${expected.size} legacy files are unchanged.`);
