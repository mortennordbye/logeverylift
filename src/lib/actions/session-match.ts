"use server";

/**
 * Pick from the session's match block (docs/plans/session-check.md, decision
 * 5): store one Garmin activity as the planned session's match, with the same
 * `pick` operation that MCP's confirm_planned_session uses. It checks that
 * both the session and the activity are the user's, and the day.
 */

import { enduranceEnabledFor } from "@/lib/endurance";
import { garminAllowedFor } from "@/lib/garmin/access";
import { PlanConflictError, PlanNotFoundError, PlanStateError } from "@/lib/plan-revisions";
import { applySessionOp } from "@/lib/planned-sessions";
import { oneSession } from "@/lib/session-answers";
import { garminCandidates } from "@/lib/session-compliance";
import { requireSession } from "@/lib/utils/session";
import type { ActionResult } from "@/types/workout";
import { revalidatePath } from "next/cache";
import { z } from "zod";

const pickSchema = z.object({
  plannedSessionId: z.number().int().positive(),
  /** The app's row id of the activity (MatchActivity.id). */
  activityId: z.number().int().positive(),
});

export async function pickSessionActivity(data: unknown): Promise<ActionResult<null>> {
  const auth = await requireSession();
  const parsed = pickSchema.safeParse(data);
  if (!parsed.success) {
    return { success: false, error: "Invalid input", fieldErrors: parsed.error.flatten().fieldErrors };
  }
  const { plannedSessionId, activityId } = parsed.data;
  try {
    await applySessionOp({ userId: auth.user.id, writer: "user" }, { op: "pick", id: plannedSessionId, garminActivityId: activityId });
    revalidatePath(`/planned/${plannedSessionId}`);
    revalidatePath("/");
    revalidatePath("/week");
    revalidatePath("/more/calendar");
    revalidatePath("/programs", "layout");
    return { success: true, data: null };
  } catch (e) {
    if (e instanceof PlanNotFoundError) return { success: false, error: "Session not found" };
    if (e instanceof PlanStateError || e instanceof PlanConflictError) return { success: false, error: e.message };
    console.error("[pickSessionActivity] failed", { plannedSessionId, activityId });
    return { success: false, error: "Failed to pick the activity" };
  }
}

const anotherSportSchema = z.object({ plannedSessionId: z.number().int().positive() });

/** One activity "Did another sport" offers. */
export type AnotherSportActivity = { id: number; sport: "swim" | "bike" | "run"; startTime: string; durationS: number; distanceM: number | null };

/**
 * "Did another sport" (docs/plans/coach-chat-and-swap.md, A1): the swim, bike
 * and run activities of the session's day whose sport is not the session's,
 * in start order. Empty without Garmin or the endurance add-on, and for a
 * session with no single sport (a strength session): the sheet then shows
 * the text field only (D8).
 */
export async function anotherSportActivities(data: unknown): Promise<ActionResult<AnotherSportActivity[]>> {
  const auth = await requireSession();
  const parsed = anotherSportSchema.safeParse(data);
  if (!parsed.success) {
    return { success: false, error: "Invalid input", fieldErrors: parsed.error.flatten().fieldErrors };
  }
  const userId = auth.user.id;
  const { plannedSessionId } = parsed.data;
  try {
    const session = await oneSession(userId, plannedSessionId);
    if (!session) return { success: false, error: "Session not found" };
    if (session.sport === null || !(await enduranceEnabledFor(userId)) || !(await garminAllowedFor(userId))) return { success: true, data: [] };
    const rows = await garminCandidates(userId, session.date, session.date);
    const list = rows
      .filter((a): a is typeof a & { sport: AnotherSportActivity["sport"] } => (a.sport === "swim" || a.sport === "bike" || a.sport === "run") && a.sport !== session.sport)
      .sort((a, b) => a.startTime.localeCompare(b.startTime))
      .map(({ id, sport, startTime, durationS, distanceM }) => ({ id, sport, startTime, durationS, distanceM }));
    return { success: true, data: list };
  } catch (e) {
    console.error("[anotherSportActivities] failed", { plannedSessionId }, e);
    return { success: false, error: "Failed to read the activities" };
  }
}
