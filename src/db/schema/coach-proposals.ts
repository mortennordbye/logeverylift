/**
 * Adaptive coach proposals (docs/plans/adaptive-coach.md, section 4).
 *
 * One row per check: queued after a workout or a missed session, sent to
 * Anthropic in a Message Batch, then open with a summary and the changes the
 * model proposes. Nothing in the plan changes until the user accepts. The
 * training facts sent are not stored here, only what came back and its cost.
 *
 * Health-adjacent free text, sent to Anthropic: see
 * docs/privacy/data-inventory.md. Owner only (src/lib/coach/access.ts).
 */

import { index, integer, jsonb, numeric, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./users";

// "swap": a session answered as swapped for another sport after the day's miss
// check ran (docs/plans/coach-chat-and-swap.md, A2). It runs as a miss check.
// "garmin": a bike or run session done on the watch alone, queued by the
// Garmin worker once the activity's file is in (docs/plans/coach-gaps.md, package 2).
// Its refs are planned session ids.
export const COACH_TRIGGERS = ["workout", "missed", "swap", "garmin"] as const;
export type CoachTriggerKind = (typeof COACH_TRIGGERS)[number];

export const COACH_PROPOSAL_STATUSES = [
  "queued",
  "submitted",
  "open",
  "skipped",
  "accepted",
  "dismissed",
  "expired",
  "failed",
] as const;
export type CoachProposalStatus = (typeof COACH_PROPOSAL_STATUSES)[number];

export const coachProposals = pgTable(
  "coach_proposals",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    trigger: text("trigger", { enum: COACH_TRIGGERS }).notNull(),
    // The workout session id, or the planned session ids (a miss check can hold several).
    triggerRefs: integer("trigger_refs").array().notNull(),
    // The day the check is about, in the user's time zone. One check per user, trigger and day.
    day: text("day").notNull(),
    status: text("status", { enum: COACH_PROPOSAL_STATUSES }).default("queued").notNull(),
    // When a queued check may be sent (a workout check waits 30 minutes for Garmin).
    dueAt: timestamp("due_at").notNull(),
    batchId: text("batch_id"),
    // sha256 of the model, the system prompt and the user message: a later
    // check with the same input reuses this answer with no call (section 7).
    inputHash: text("input_hash"),
    model: text("model"),
    summary: text("summary"),
    // The changes the model proposed (StoredChange[]), each with its outcome after Accept.
    changes: jsonb("changes"),
    // Changes the validation dropped, each with why.
    dropped: jsonb("dropped"),
    // Why a check failed or was skipped: a short tag, never model text.
    note: text("note"),
    // This check's read of the off-plan patterns (src/lib/utils/off-plan.ts), so a
    // pattern is told once: when it read them, the keys that held
    // ("bike:power:over:ftp=200") and the keys it told as new. Null when it read none.
    patterns: jsonb("patterns").$type<{ at: string; holding: string[]; told: string[] }>(),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    cacheReadTokens: integer("cache_read_tokens"),
    cacheWriteTokens: integer("cache_write_tokens"),
    costUsd: numeric("cost_usd", { precision: 10, scale: 4 }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    submittedAt: timestamp("submitted_at"),
    decidedAt: timestamp("decided_at"),
  },
  (t) => [
    uniqueIndex("uniq_coach_proposals_user_trigger_day").on(t.userId, t.trigger, t.day),
    index("idx_coach_proposals_user_status").on(t.userId, t.status),
    index("idx_coach_proposals_status_due").on(t.status, t.dueAt),
    index("idx_coach_proposals_input_hash").on(t.userId, t.inputHash),
  ],
);
