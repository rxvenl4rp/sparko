// Password hashing with scrypt from Node's built-in crypto: memory-hard, no
// native dependency, no network. OWASP lists scrypt as an acceptable modern
// choice. The interface is pluggable so argon2id can replace it later without
// touching callers; stored hashes are self-describing (they record the
// algorithm and parameters), so old hashes keep verifying after an upgrade.
import { randomBytes, scrypt as scryptCb, type ScryptOptions, timingSafeEqual } from "node:crypto";

function scrypt(
  password: string,
  salt: Buffer,
  keylen: number,
  options: ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey as Buffer);
    });
  });
}

// cost = 2^15, blocksize 8, parallelism 1, 32-byte key, 16-byte salt.
const N = 1 << 15;
const r = 8;
const p = 1;
const KEYLEN = 32;
const SALT_BYTES = 16;
// scrypt needs maxmem above the default for these parameters.
const MAXMEM = 128 * N * r * 2;

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, stored: string): Promise<boolean>;
}

function assertPasswordPolicy(password: string): void {
  // Minimal, non-annoying policy (NIST-style): length floor, no composition rules.
  if (typeof password !== "string" || password.length < 10) {
    throw new Error("Password must be at least 10 characters");
  }
  if (password.length > 1024) {
    throw new Error("Password is too long");
  }
}

export const scryptHasher: PasswordHasher = {
  async hash(password) {
    assertPasswordPolicy(password);
    const salt = randomBytes(SALT_BYTES);
    const derived = await scrypt(password, salt, KEYLEN, { N, r, p, maxmem: MAXMEM });
    return `scrypt$${N}$${r}$${p}$${salt.toString("base64")}$${derived.toString("base64")}`;
  },

  async verify(password, stored) {
    if (typeof password !== "string" || typeof stored !== "string") return false;
    const parts = stored.split("$");
    if (parts.length !== 6 || parts[0] !== "scrypt") return false;
    const [, nStr, rStr, pStr, saltB64, hashB64] = parts;
    const salt = Buffer.from(saltB64!, "base64");
    const expected = Buffer.from(hashB64!, "base64");
    const cost = Number(nStr);
    let derived: Buffer;
    try {
      derived = await scrypt(password, salt, expected.length, {
        N: cost,
        r: Number(rStr),
        p: Number(pStr),
        maxmem: 128 * cost * Number(rStr) * 2,
      });
    } catch {
      return false;
    }
    // Constant-time comparison; lengths already match by construction.
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  },
};
