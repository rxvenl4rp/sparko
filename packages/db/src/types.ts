// Shared enums/types mirroring the SQL schema (migration 0001).
// These are the single reference the app code imports; the SQL is the source of truth.

export type UserRole = "STUDENT" | "ADULT_LEARNER" | "ADMIN";
export type AgeBand = "UNDER_13" | "AGE_13_17" | "ADULT";
export type AccountStatus = "ACTIVE" | "SUSPENDED" | "PENDING";
export type AssignmentStatus = "PENDING" | "PROCESSING" | "PARTIAL" | "COMPLETED" | "FAILED";
export type QuestionStatus = "PENDING" | "PROCESSING" | "SOLVED" | "FAILED";
export type JobState = "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED";
export type SolutionStepKind = "HINT" | "STEP" | "FINAL";
export type ConsentType = "PARENTAL";
export type ConnectorLinkStatus = "LINKED" | "DISABLED" | "ERROR";

/** Connector keys known to the schema. Sparx is seeded disabled in the registry. */
export type ConnectorKey = "manual" | "sparx";
