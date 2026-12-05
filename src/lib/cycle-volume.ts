/**
 * One week's endurance volume of the active cycle as a percent of its curve:
 * the write behind manage_training_cycle set_volume (MCP) and the adaptive
 * coach's set_volume change (docs/plans/adaptive-coach.md, section 2). The
 * training limits run on this week before and after; a broken one throws
 * LimitRefusedError and nothing is written.
 */

import { db } from "@/db";
import { trainingCycles } from "@/db/schema";
import { syncPeriodizedTargets } from "@/lib/periodization-sync";
import { liveCycles, liveSlotProgram } from "@/lib/plan-live";
import { PlanStateError, startDueScheduledCycle, type PlanWriteContext } from "@/lib/plan-revisions";
import { LimitRefusedError, NO_FACTS, cycleScope, evaluateLimits, limitContext, planFacts, type LimitOverride } from "@/lib/training-limits";
import { userToday } from "@/lib/user-settings";
import { cycleWeek, parseDateStr, toDateStr } from "@/lib/utils/cycle-position";
import { and, eq } from "drizzle-orm";

export async function setCycleVolume(
  ctx: PlanWriteContext,
  input: { cycleId: number; pct: number; expectedVersion?: number; note: string },
  override: LimitOverride,
) {
  const { userId } = ctx;
  const { cycleId, pct } = input;
  // A block scheduled for today becomes the active one first.
  await startDueScheduledCycle(userId);
  const today = toDateStr(await userToday(userId));
  const cycle = await db.query.trainingCycles.findFirst({
    where: and(eq(trainingCycles.id, cycleId), eq(trainingCycles.userId, userId), liveCycles),
    with: { slots: { with: { program: true } } },
  });
  if (!cycle || cycle.status !== "active" || !cycle.startDate) throw new PlanStateError("set_volume works on the active cycle only");
  const { currentWeek, isOver } = cycleWeek(parseDateStr(cycle.startDate), cycle.durationWeeks, parseDateStr(today), cycle.durationDays);
  if (isOver) throw new PlanStateError("The cycle is over");
  const lc = await limitContext(userId);
  const scoped = await cycleScope(cycleId, currentWeek, pct);
  const before = lc.endurance && scoped ? await planFacts(db, scoped.scope, null, new Set(), lc.doneToday) : NO_FACTS;
  const after = lc.endurance && scoped ? await planFacts(db, scoped.scope, scoped.share, new Set(), lc.doneToday) : NO_FACTS;
  const { blocking, check, unusedOverrides } = evaluateLimits(lc, before, after, override);
  if (blocking.length) throw new LimitRefusedError(blocking);
  await syncPeriodizedTargets(
    cycleId,
    userId,
    cycle.slots.map(liveSlotProgram),
    currentWeek,
    cycle.durationWeeks,
    cycle.goal,
    cycle.athleteLevel,
    { pct, note: input.note },
    { ...ctx, limitCheck: check },
    input.expectedVersion,
  );
  return { week: currentWeek, check, unusedOverrides };
}
