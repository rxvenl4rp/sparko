// Feature flags read from the environment.
//
// Two rules are fixed here, not left to configuration:
//  1. The Sparx connector is always off. It can only be switched on in a later
//     stage, once written permission from Sparx is recorded in the database
//     (Stage 8). Setting CONNECTOR_SPARX_ENABLED=true alone does nothing.
//  2. Manual question entry is a development and testing tool only. It is
//     always off in production, whatever the environment variable says.

export interface FeatureFlags {
  manualConnector: boolean;
  sparxConnector: false;
}

type Env = Record<string, string | undefined>;

export function loadFlags(env: Env = process.env): FeatureFlags {
  const production = env.NODE_ENV === "production";
  return {
    manualConnector: !production && env.CONNECTOR_MANUAL_ENABLED === "true",
    sparxConnector: false,
  };
}
