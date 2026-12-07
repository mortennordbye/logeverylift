/**
 * Database Schema Barrel Export
 *
 * Central export point for all database schemas and relations.
 * Import from this file to access any table or relation definition.
 *
 * Usage:
 * ```typescript
 * import { users, workoutSessions, exercises } from "@/db/schema";
 * ```
 */

// Table schemas
export * from "./ai-generations";
export * from "./ai-model-configs";
export * from "./ai-plan-cache";
export * from "./ai-setup-plans";
export * from "./auth";
export * from "./custom-weight-usage";
export * from "./dismissed-makeups";
export * from "./exercise-notes";
export * from "./exercise-prs";
export * from "./feedback";
export * from "./friendships";
export * from "./garmin";
export * from "./gyms";
export * from "./nudges";
export * from "./plan-revisions";
export * from "./coach-memory";
export * from "./coach-proposals";
export * from "./coach-chat";
export * from "./athlete-profile";
export * from "./program-shares";
export * from "./invite-tokens";
export * from "./exercises";
export * from "./programs";
export * from "./planned-sessions";
export * from "./seasons";
export * from "./training-cycles";
export * from "./users";
export * from "./weight-history";
export * from "./workout-reactions";
export * from "./workout-sessions";
export * from "./workout-sets";
export * from "./session-priority";
export * from "./illness";
export * from "./nutrition";
export * from "./rides";
export * from "./push";
export * from "./body-measurements";

// Relations for Drizzle relational queries
export * from "./relations";
