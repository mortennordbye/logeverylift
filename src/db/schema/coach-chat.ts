/**
 * The coach chat (docs/plans/coach-chat-and-swap.md, B2): a conversation and
 * its turns. A user turn holds what the user wrote; an assistant turn holds
 * the answer, the tools it called, the changes it proposed with what the user
 * did with each, and the model's tokens and cost.
 *
 * Health-adjacent free text, sent to Anthropic: see
 * docs/privacy/data-inventory.md. Admin accounts only
 * (src/lib/coach/access.ts). Turns are deleted 90 days after they were made
 * (`purgeOldChatTurns`), and with the account.
 */

import { index, integer, jsonb, numeric, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./users";

export const COACH_CHAT_ROLES = ["user", "assistant"] as const;
export const COACH_CHAT_TURN_STATUSES = ["pending", "done", "failed"] as const;
export type CoachChatTurnStatus = (typeof COACH_CHAT_TURN_STATUSES)[number];

export const coachChats = pgTable(
  "coach_chats",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    // The planned session the chat was opened from ("Ask the coach"), if any.
    plannedSessionId: integer("planned_session_id"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [index("idx_coach_chats_user").on(t.userId, t.updatedAt)],
);

export const coachChatTurns = pgTable(
  "coach_chat_turns",
  {
    id: serial("id").primaryKey(),
    chatId: integer("chat_id")
      .references(() => coachChats.id, { onDelete: "cascade" })
      .notNull(),
    userId: text("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    role: text("role", { enum: COACH_CHAT_ROLES }).notNull(),
    // What the user wrote, or the coach's answer (empty while pending).
    text: text("text").notNull().default(""),
    // The tools the answer called: name and a short input, never their results.
    toolCalls: jsonb("tool_calls"),
    // The changes the answer proposed (ChatProposal[]), each with its outcome after Apply or No.
    proposals: jsonb("proposals"),
    status: text("status", { enum: COACH_CHAT_TURN_STATUSES }).default("done").notNull(),
    // Why a turn failed: a short tag, never model text.
    note: text("note"),
    model: text("model"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    cacheReadTokens: integer("cache_read_tokens"),
    cacheWriteTokens: integer("cache_write_tokens"),
    costUsd: numeric("cost_usd", { precision: 10, scale: 4 }),
    // What a pending turn may cost, counted against the monthly limit until it ends.
    estimateUsd: numeric("estimate_usd", { precision: 10, scale: 4 }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    index("idx_coach_chat_turns_chat").on(t.chatId, t.id),
    index("idx_coach_chat_turns_user_created").on(t.userId, t.createdAt),
    index("idx_coach_chat_turns_status").on(t.status, t.updatedAt),
  ],
);
