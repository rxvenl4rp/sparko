import { describe, expect, it } from "vitest";
import { loadFlags } from "./flags.js";

describe("feature flags", () => {
  it("keeps the Sparx connector disabled even if the env var is set", () => {
    expect(loadFlags({ CONNECTOR_SPARX_ENABLED: "true" }).sparxConnector).toBe(false);
  });

  it("allows manual entry in development when enabled", () => {
    expect(
      loadFlags({ NODE_ENV: "development", CONNECTOR_MANUAL_ENABLED: "true" }).manualConnector,
    ).toBe(true);
  });

  it("never allows manual entry in production", () => {
    expect(
      loadFlags({ NODE_ENV: "production", CONNECTOR_MANUAL_ENABLED: "true" }).manualConnector,
    ).toBe(false);
  });

  it("defaults manual entry to off", () => {
    expect(loadFlags({}).manualConnector).toBe(false);
  });
});
