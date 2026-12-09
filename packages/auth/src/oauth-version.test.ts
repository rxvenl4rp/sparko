import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// oauth4webapi must be pinned to EXACTLY 3.8.9 (reviewed API/security behaviour).
describe("oauth4webapi version pin", () => {
  const pkg = JSON.parse(
    readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"),
  ) as { dependencies?: Record<string, string> };

  it("is pinned to exactly 3.8.9 in package.json (no caret range)", () => {
    expect(pkg.dependencies?.oauth4webapi).toBe("3.8.9");
  });

  it("resolves to 3.8.9 at runtime", async () => {
    const installed = JSON.parse(
      readFileSync(
        fileURLToPath(new URL("../../../node_modules/oauth4webapi/package.json", import.meta.url)),
        "utf8",
      ),
    ) as { version: string };
    expect(installed.version).toBe("3.8.9");
  });
});
