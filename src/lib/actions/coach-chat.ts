"use server";

import { coachAllowed } from "@/lib/coach/access";
import { ChatProposalClosedError, chatBlocked, chatMonthCostUsd, chatSessionLabel, decideChatProposal, latestChat } from "@/lib/coach/chat";
import { env } from "@/lib/env";
import { MAX_CHANGES } from "@/lib/utils/coach";
import { chatTurnView, type ChatProposal, type ChatTurnView } from "@/lib/utils/coach-chat";
import { requireSession } from "@/lib/utils/session";
import type { ActionResult } from "@/types/workout";
import { z } from "zod";

/** The coach chat's Apply and No on a card (docs/plans/coach-chat-and-swap.md, B2, step 5). */

const decideSchema = z.object({
  turnId: z.number().int().positive(),
  index: z.number().int().min(0).max(MAX_CHANGES - 1),
});

async function decide(name: string, data: unknown, apply: boolean): Promise<ActionResult<{ outcome: NonNullable<ChatProposal["outcome"]> }>> {
  const auth = await requireSession();
  if (!coachAllowed(auth.user.role)) return { success: false, error: "The coach is not on for this account" };
  const parsed = decideSchema.safeParse(data);
  if (!parsed.success) {
    return { success: false, error: "Invalid input", fieldErrors: parsed.error.flatten().fieldErrors };
  }
  try {
    const outcome = await decideChatProposal(auth.user.id, parsed.data.turnId, parsed.data.index, apply);
    // No revalidatePath: the chat screen shows the outcome on the card, and
    // the plan pages are dynamic and read the plan on each visit.
    return { success: true, data: { outcome } };
  } catch (e) {
    if (e instanceof ChatProposalClosedError) return { success: false, error: e.message };
    console.error(`[${name}] failed`, { turnId: parsed.data.turnId, error: e instanceof Error ? e.name : "unknown" });
    return { success: false, error: "Failed to save" };
  }
}

export async function applyChatProposal(data: unknown) {
  return decide("applyChatProposal", data, true);
}

export async function declineChatProposal(data: unknown) {
  return decide("declineChatProposal", data, false);
}

const loadSchema = z.object({ sessionId: z.number().int().positive().optional() });

export type CoachChatView = {
  chatId: number | null;
  turns: ChatTurnView[];
  cost: { spent: number; limit: number };
  // A chat opened from a planned session ("Ask the coach") starts new, with this on top.
  session: { id: number; label: string } | null;
  // The daily cap or the monthly limit, shown in place of the input.
  blocked: string | null;
};

/**
 * The chat screen's data, read by POST from the client, so the service
 * worker keeps no copy of the conversation (docs/plans/coach-chat-and-swap.md, B3).
 */
export async function loadCoachChat(data: unknown): Promise<ActionResult<CoachChatView>> {
  const auth = await requireSession();
  if (!coachAllowed(auth.user.role)) return { success: false, error: "The coach is not on for this account" };
  const parsed = loadSchema.safeParse(data ?? {});
  if (!parsed.success) return { success: false, error: "Invalid input", fieldErrors: parsed.error.flatten().fieldErrors };
  try {
    const sessionId = parsed.data.sessionId;
    const [chat, spent, label, blocked] = await Promise.all([
      sessionId ? null : latestChat(auth.user.id),
      chatMonthCostUsd(),
      sessionId ? chatSessionLabel(auth.user.id, sessionId) : null,
      chatBlocked(auth.user.id),
    ]);
    return {
      success: true,
      data: {
        chatId: chat?.id ?? null,
        turns: chat ? chat.turns.map(chatTurnView) : [],
        cost: { spent, limit: env.COACH_CHAT_MONTHLY_USD },
        session: sessionId && label ? { id: sessionId, label } : null,
        blocked,
      },
    };
  } catch (e) {
    console.error("[loadCoachChat] failed", { error: e instanceof Error ? e.name : "unknown" });
    return { success: false, error: "Failed to load the chat" };
  }
}
