import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { colors, toCssVariables } from "./tokens.js";

const legacyDir = new URL("../../../legacy/extension/", import.meta.url);
const legacyCss = [
  readFileSync(new URL("styles.css", legacyDir), "utf8"),
  readFileSync(new URL("service-worker.js", legacyDir), "utf8"),
  readFileSync(new URL("bookworks.html", legacyDir), "utf8"),
]
  .join("\n")
  .toLowerCase();

describe("design tokens", () => {
  it.each(Object.entries(colors))("%s (%s) comes from the legacy extension", (_name, value) => {
    expect(legacyCss).toContain(value.toLowerCase());
  });

  it("produces dark-mode CSS variables", () => {
    const css = toCssVariables();
    expect(css).toContain("color-scheme: dark");
    expect(css).toContain("--mai-color-background: #0b0d12;");
  });
});
