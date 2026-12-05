"use server";

import { coachAllowed } from "@/lib/coach/access";
import { ProposalClosedError, acceptProposal, dismissProposal } from "@/lib/coach/proposals";
import { MAX_CHANGES, type ChangeOutcome } from "@/lib/utils/coach";
import { requireSession } from "@/lib/utils/session";
import type { ActionResult } from "@/types/workout";
import { revalidatePath } from "next/cache";
import { z } from "zod";

/** The adaptive coach's Accept and Dismiss (docs/plans/adaptive-coach.md, section 3, step 7). */

const acceptSchema = z.object({
  id: z.number().int().positive(),
  picks: z.array(z.number().int().min(0).max(MAX_CHANGES - 1)).max(MAX_CHANGES),
});
const dismissSchema = z.object({ id: z.number().int().positive() });

export async function acceptCoachProposal(data: unknown): Promise<ActionResult<{ outcomes: ChangeOutcome[] }>> {
  const auth = await requireSession();
  if (!coachAllowed(auth.user.role)) return { success: false, error: "The coach is not on for this account" };
  const parsed = acceptSchema.safeParse(data);
  if (!parsed.success) {
    return { success: false, error: "Invalid input", fieldErrors: parsed.error.flatten().fieldErrors };
  }
  try {
    const outcomes = await acceptProposal(auth.user.id, parsed.data.id, parsed.data.picks);
    // Not Home: it would render again without the proposal and unmount the
    // sheet before it can show a refused change. The card refreshes Home
    // itself when the sheet closes. The plan pages show the moved sessions.
    revalidatePath("/more/calendar");
    revalidatePath("/cycles", "layout");
    return { success: true, data: { outcomes } };
  } catch (e) {
    if (e instanceof ProposalClosedError) return { success: false, error: e.message };
    console.error("[acceptCoachProposal] failed", { id: parsed.data.id, error: e instanceof Error ? e.name : "unknown" });
    return { success: false, error: "Failed to apply the changes" };
  }
}

export async function dismissCoachProposal(data: unknown): Promise<ActionResult<null>> {
  const auth = await requireSession();
  if (!coachAllowed(auth.user.role)) return { success: false, error: "The coach is not on for this account" };
  const parsed = dismissSchema.safeParse(data);
  if (!parsed.success) {
    return { success: false, error: "Invalid input", fieldErrors: parsed.error.flatten().fieldErrors };
  }
  try {
    if (!(await dismissProposal(auth.user.id, parsed.data.id))) return { success: false, error: "This proposal is no longer open." };
    revalidatePath("/");
    return { success: true, data: null };
  } catch (e) {
    console.error("[dismissCoachProposal] failed", { id: parsed.data.id, error: e instanceof Error ? e.name : "unknown" });
    return { success: false, error: "Failed to dismiss" };
  }
}
