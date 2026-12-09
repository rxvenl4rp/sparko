// Server-side disposable/temporary email domain detection.
//
// Source of truth: packages/auth/data/disposable-domains.txt — vendored from the
// CC0 list at github.com/disposable-email-domains/disposable-email-domains, plus
// disposable-domains.local.txt for guaranteed local additions. email-allowlist.txt
// lists major providers that must never be blocked; any overlap with the blocklist
// is a curation-time CONFLICT (see scripts/update-disposable-list.mjs), never a
// silent runtime override. The dataset is pinned by content hash and documented in
// docs/oauth-auth.md.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dataDir = join(dirname(fileURLToPath(import.meta.url)), "..", "data");

function readDomainSet(file: string): Set<string> {
  let text: string;
  try {
    text = readFileSync(join(dataDir, file), "utf8");
  } catch {
    return new Set();
  }
  const set = new Set<string>();
  for (const raw of text.split("\n")) {
    const line = raw.trim().toLowerCase();
    if (!line || line.startsWith("#")) continue;
    set.add(line);
  }
  return set;
}

export interface DisposableEmailChecker {
  /** True if the email's domain is a disposable/temporary provider. */
  isDisposableEmail(email: string): boolean;
  /** True if a bare domain is disposable. */
  isDisposableDomain(domain: string): boolean;
  /** Domains present on both the blocklist and the allowlist (should be empty). */
  conflicts(): string[];
}

/** Normalise a domain: strip, lowercase, drop a trailing dot, and convert IDNs to
 *  ASCII (punycode) so Unicode and ASCII forms match. */
export function normaliseDomain(domain: string): string {
  let d = domain.trim().toLowerCase().replace(/\.$/, "");
  if (!d) return "";
  try {
    // URL punycodes the host for us; guard against invalid input.
    d = new URL(`http://${d}`).hostname;
  } catch {
    return "";
  }
  return d;
}

/** Extract and normalise the domain part of an email address. */
export function domainOfEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at === -1) return "";
  return normaliseDomain(email.slice(at + 1));
}

class FileDisposableChecker implements DisposableEmailChecker {
  private readonly block: Set<string>;
  private readonly allow: Set<string>;

  constructor(block: Set<string>, allow: Set<string>) {
    this.block = block;
    this.allow = allow;
  }

  isDisposableDomain(domain: string): boolean {
    const d = normaliseDomain(domain);
    if (!d) return false;
    // Check the domain and each parent (so sub.openmail.pro matches openmail.pro),
    // but never past the registrable boundary in a way that blocks a TLD.
    const labels = d.split(".");
    for (let i = 0; i < labels.length - 1; i++) {
      const candidate = labels.slice(i).join(".");
      // The blocklist is authoritative. The allowlist only guards exact entries
      // from false positives; it does not un-block a listed domain at runtime
      // (overlaps are prevented at curation time).
      if (this.block.has(candidate)) return true;
    }
    return false;
  }

  isDisposableEmail(email: string): boolean {
    const domain = domainOfEmail(email);
    if (!domain) return false;
    return this.isDisposableDomain(domain);
  }

  conflicts(): string[] {
    return [...this.allow].filter((d) => this.block.has(d)).sort();
  }
}

let cached: FileDisposableChecker | null = null;

/** The default checker, backed by the vendored data files (loaded once). */
export function disposableEmailChecker(): DisposableEmailChecker {
  if (!cached) {
    const block = readDomainSet("disposable-domains.txt");
    for (const d of readDomainSet("disposable-domains.local.txt")) block.add(d);
    const allow = readDomainSet("email-allowlist.txt");
    cached = new FileDisposableChecker(block, allow);
  }
  return cached;
}

/** Build a checker from explicit sets — used by tests. */
export function checkerFromSets(
  block: Iterable<string>,
  allow: Iterable<string> = [],
): DisposableEmailChecker {
  return new FileDisposableChecker(
    new Set([...block].map((d) => d.toLowerCase())),
    new Set([...allow].map((d) => d.toLowerCase())),
  );
}
