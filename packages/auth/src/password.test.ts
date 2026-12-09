import { describe, expect, it } from "vitest";
import { scryptHasher } from "./password.js";

describe("password hashing (scrypt)", () => {
  it("never stores the plaintext and is salted (two hashes differ)", async () => {
    const a = await scryptHasher.hash("correct horse battery");
    const b = await scryptHasher.hash("correct horse battery");
    expect(a).not.toContain("correct horse battery");
    expect(a).toMatch(/^scrypt\$/);
    expect(a).not.toEqual(b); // random salt
  });

  it("verifies the right password and rejects the wrong one", async () => {
    const h = await scryptHasher.hash("correct horse battery");
    expect(await scryptHasher.verify("correct horse battery", h)).toBe(true);
    expect(await scryptHasher.verify("Correct horse battery", h)).toBe(false);
    expect(await scryptHasher.verify("", h)).toBe(false);
  });

  it("rejects a malformed stored hash without throwing", async () => {
    expect(await scryptHasher.verify("x", "not-a-hash")).toBe(false);
  });

  it("enforces a minimum length", async () => {
    await expect(scryptHasher.hash("short")).rejects.toThrow();
  });
});
