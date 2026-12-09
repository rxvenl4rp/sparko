import { describe, expect, it } from "vitest";
import {
  checkerFromSets,
  disposableEmailChecker,
  domainOfEmail,
  normaliseDomain,
} from "./disposable-email.js";

describe("domain normalisation", () => {
  it("lowercases, trims and drops a trailing dot", () => {
    expect(normaliseDomain("  Openmail.PRO. ")).toBe("openmail.pro");
  });
  it("converts IDN to punycode", () => {
    expect(normaliseDomain("münchen.de")).toBe("xn--mnchen-3ya.de");
  });
  it("extracts the domain from an email (last @)", () => {
    expect(domainOfEmail("a@b@openmail.pro")).toBe("openmail.pro");
  });
});

describe("vendored dataset", () => {
  const checker = disposableEmailChecker();

  it("blocks openmail.pro explicitly", () => {
    expect(checker.isDisposableEmail("someone@openmail.pro")).toBe(true);
  });
  it("blocks a subdomain of a disposable domain", () => {
    expect(checker.isDisposableEmail("x@mail.openmail.pro")).toBe(true);
  });
  it("blocks case/trailing-dot variants", () => {
    expect(checker.isDisposableEmail("x@OPENMAIL.PRO.")).toBe(true);
  });
  it("blocks another well-known disposable provider", () => {
    expect(checker.isDisposableEmail("x@mailinator.com")).toBe(true);
  });
  it("does NOT block legitimate providers", () => {
    for (const d of ["gmail.com", "outlook.com", "icloud.com", "proton.me"]) {
      expect(checker.isDisposableEmail(`x@${d}`), d).toBe(false);
    }
  });
  it("does NOT block a school/example domain", () => {
    expect(checker.isDisposableEmail("pupil@example.test")).toBe(false);
    expect(checker.isDisposableEmail("pupil@someschool.sch.uk")).toBe(false);
  });
  it("has no allowlist/blocklist conflicts", () => {
    expect(checker.conflicts()).toEqual([]);
  });
});

describe("allowlist never silently overrides the blocklist", () => {
  it("a domain on both lists is still blocked at runtime and reported as a conflict", () => {
    // Construct a deliberately conflicting pair.
    const checker = checkerFromSets(["openmail.pro"], ["openmail.pro"]);
    expect(checker.isDisposableEmail("x@openmail.pro")).toBe(true); // block wins at runtime
    expect(checker.conflicts()).toEqual(["openmail.pro"]); // surfaced for curation
  });
});
