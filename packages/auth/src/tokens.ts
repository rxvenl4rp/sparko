// Random tokens for sessions and email/consent links. We hand out a high-entropy
// random string and store ONLY its SHA-256 hash, so a database leak never yields
// a usable session or link. Lookups are by hash, which is safe to index.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** A new opaque token: 32 random bytes, URL-safe. */
export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

/** The stored form of a token. SHA-256 is correct here: the input is already
 *  high-entropy, so a slow password hash is unnecessary. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Constant-time comparison of two hex digests (e.g. a presented browser-binding
 *  hash against the stored one). Returns false on any length mismatch. */
export function safeEqualHex(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}
