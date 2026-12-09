#!/usr/bin/env node
// Blocks commits that contain secrets or files that must never be tracked.
// Usage:
//   node scripts/check-secrets.mjs           -> checks staged files (pre-commit hook)
//   node scripts/check-secrets.mjs --all     -> checks every tracked file (CI)
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync, statSync } from "node:fs";

const all = process.argv.includes("--all");

function git(args) {
  return execFileSync("git", args, { encoding: "utf8" })
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

let files;
try {
  files = all
    ? git(["ls-files", "--cached", "--others", "--exclude-standard"])
    : git(["diff", "--cached", "--name-only", "--diff-filter=ACMR"]);
} catch {
  console.error("check-secrets: not a git repository");
  process.exit(1);
}

// Files that must never be committed, whatever they contain.
const BLOCKED_PATHS = [
  /(^|\/)\.env$/,
  /(^|\/)\.env\.(?!example$)[^/]+$/,
  /\.(pem|key|p12|pfx)$/i,
  /(^|\/)credentials[^/]*\.json$/i,
  /(^|\/)service-account[^/]*\.json$/i,
  /\.(sqlite|db|dump)$/i,
  // Root-anchored runtime data/export dirs (matches the .gitignore intent). This
  // does NOT block vendored package data such as packages/auth/data/.
  /^(data|exports|uploads|backups)\//,
];

// Content patterns for common secrets.
const PATTERNS = [
  ["Google API key", /AIza[0-9A-Za-z_-]{35}/],
  ["Anthropic API key", /sk-ant-[0-9A-Za-z_-]{20,}/],
  ["OpenAI API key", /sk-(proj-)?[0-9A-Za-z_-]{32,}/],
  ["AWS access key", /AKIA[0-9A-Z]{16}/],
  ["GitHub token", /gh[pousr]_[0-9A-Za-z]{36,}/],
  ["Private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  [
    "Connection string with password",
    /\b(postgres(ql)?|mysql|redis|mongodb(\+srv)?):\/\/[^:\s/]+:(?!change-me-locally@)[^@\s]{3,}@/,
  ],
  ["JSON Web Token", /eyJ[0-9A-Za-z_-]{10,}\.eyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}/],
];

const problems = [];
for (const file of files) {
  if (BLOCKED_PATHS.some((re) => re.test(file))) {
    problems.push(`${file}: this file type must never be committed`);
    continue;
  }
  if (!existsSync(file) || statSync(file).isDirectory()) continue;
  if (statSync(file).size > 2_000_000) continue;
  const text = readFileSync(file, "utf8");
  for (const [name, re] of PATTERNS) {
    if (re.test(text)) problems.push(`${file}: looks like it contains a ${name}`);
  }
}

if (problems.length) {
  console.error("check-secrets: commit blocked.\n" + problems.map((p) => "  - " + p).join("\n"));
  console.error("Move secrets to your local .env file (git-ignored) and try again.");
  process.exit(1);
}
console.log(`check-secrets: ${files.length} file(s) checked, no secrets found.`);
