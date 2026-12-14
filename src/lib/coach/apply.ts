/**
 * Applies one coach change to the plan (docs/plans/coach-chat-and-swap.md,
 * B1). The adaptive coach's Accept and the coach chat's Apply both call this,
 * so a change from either is written, checked and refused the same way.
 * Server-only.
 */

import { addCoachMemory } from "@/lib/coach-memory";
import { writeProgramEdit } from "@/lib/coach/program-edit";
import { applyThresholdCard } from "@/lib/coach/threshold-card";
import { setCycleVolume } from "@/lib/cycle-volume";
import { assistantContext } from "@/lib/mcp/revisions";
import { OpenWorkoutError, PlanConflictError, PlanNotFoundError, PlanStateError } from "@/lib/plan-revisions";
import { applySessionOp } from "@/lib/planned-sessions";
import { writeStrengthFix } from "@/lib/strength-fix";
import { LimitRefusedError, NO_OVERRIDE, type LimitContext } from "@/lib/training-limits";
import type { ChatChange } from "@/lib/utils/coach-chat";

/**
 * A change the chat may also apply: the adaptive coach's kinds, plus a miss
 * with its reason, such as the swap for another sport ("Another sport · Run
 * 58 min"). The batch coach's schema (`coachChangeSchema`) stays without it.
 */
export type ApplyChange = ChatChange;

/** The text a refused change shows. Null: not a refusal the user can act on. */
export function refusalText(e: unknown): string | null {
  if (e instanceof LimitRefusedError) return e.blocking.map((b) => b.message).join(" ");
  if (e instanceof PlanConflictError) return "This changed after the coach read it.";
  if (e instanceof PlanNotFoundError) return "This is no longer in your plan.";
  if (e instanceof PlanStateError) return e.message;
  if (e instanceof OpenWorkoutError) return "A workout is in progress on this program. Apply it after the workout is finished.";
  return null;
}

/** Write one change as the assistant `clientId`, with the training limits in `lc`. Throws what the write throws. */
export async function applyCoachChange(userId: string, clientId: string, c: ApplyChange, lc: LimitContext): Promise<void> {
  const ctx = assistantContext(userId, clientId, c.reason);
  const limits = { lc, override: NO_OVERRIDE };
  switch (c.kind) {
    case "move_session":
      await applySessionOp(ctx, { op: "move", id: c.sessionId, date: c.date, position: c.position ?? undefined, expectedVersion: c.expectedVersion }, limits);
      return;
    case "skip_session":
      await applySessionOp(ctx, { op: "skip", id: c.sessionId, expectedVersion: c.expectedVersion });
      return;
    case "change_session":
      await applySessionOp(
        ctx,
        { op: "change", id: c.sessionId, programId: c.programId ?? undefined, label: c.label ?? undefined, notes: c.notes ?? undefined, expectedVersion: c.expectedVersion },
        limits,
      );
      return;
    case "miss_session":
      await applySessionOp(ctx, { op: "miss", id: c.sessionId, reason: c.missedReason, expectedVersion: c.expectedVersion });
      return;
    case "set_volume":
      await setCycleVolume(ctx, { cycleId: c.cycleId, pct: c.pct, expectedVersion: c.expectedVersion, note: `Set by the coach: ${c.reason}` }, NO_OVERRIDE);
      return;
    case "add_memory":
      await addCoachMemory(ctx, { kind: c.memoryKind, text: c.text });
      return;
    // The coach chat's day card (docs/plans/coach-gaps.md, 4a): a hidden one-day program, the day named after it.
    case "day_workout":
      await applySessionOp(
        ctx,
        { op: "day_steps", id: c.sessionId, workout: c.workout, label: c.workout.name, expectedVersion: c.expectedVersion, ...(c.clearKey && { priority: null }) },
        limits,
      );
      return;
    // The coach chat's strength card (docs/plans/coach-gaps.md, package 5).
    // The Apply check against the engine's next step is owned here, by
    // `guard: true`, inside the write; `chatChangeRefusal` hands it off.
    case "strength_fix":
      await writeStrengthFix(ctx, { programExerciseId: c.programExerciseId, patch: c.patch, expectedVersion: c.expectedVersion }, limits, { guard: true });
      return;
    // The coach chat's program card: the same edit as the card's dry run, now
    // written, with the engine guard, the open workout refusal and the version
    // the coach read. One revision, so Undo in Changes restores it.
    case "program_edit":
      await writeProgramEdit(ctx, c, { lc });
      return;
    // The threshold card (docs/plans/coach-gaps.md, 4b): a value with source coach, refused when the current one changed.
    case "set_threshold":
      await applyThresholdCard(ctx, c);
      return;
  }
}
