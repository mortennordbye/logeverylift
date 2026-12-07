/**
 * Collects what one adaptive coach check reads (docs/plans/adaptive-coach.md,
 * section 3, step 3). Server-only. The rules on these facts are pure, in
 * src/lib/utils/coach.ts.
 */

import { db } from "@/db";
import { trainingCycles } from "@/db/schema";
import { getAthleteProfile, listInjuries } from "@/lib/athlete-profile";
import { listCoachMemory } from "@/lib/coach-memory";
import { activeCycleRace } from "@/lib/seasons";
import { sessionCompliance } from "@/lib/session-compliance";
import { readinessToday } from "@/lib/training-limits";
import { userToday } from "@/lib/user-settings";
import { COACH_AHEAD_DAYS, COACH_HISTORY_DAYS, type CoachFacts, type CoachTrigger } from "@/lib/utils/coach";
import { cycleWeek, parseDateStr, toDateStr } from "@/lib/utils/cycle-position";
import { addDaysStr } from "@/lib/utils/planned-sessions";
import { and, desc, eq, isNull } from "drizzle-orm";

/** The active cycle as the coach reads it, with the version a volume change must quote. */
export async function activeCycle(userId: string, today: string): Promise<CoachFacts["cycle"]> {
  const [c] = await db
    .select({
      id: trainingCycles.id,
      name: trainingCycles.name,
      startDate: trainingCycles.startDate,
      durationWeeks: trainingCycles.durationWeeks,
      durationDays: trainingCycles.durationDays,
      phaseType: trainingCycles.phaseType,
      goal: trainingCycles.goal,
      adaptationPct: trainingCycles.adaptationPct,
      version: trainingCycles.version,
    })
    .from(trainingCycles)
    .where(and(eq(trainingCycles.userId, userId), eq(trainingCycles.status, "active"), isNull(trainingCycles.deletedAt)))
    .orderBy(desc(trainingCycles.createdAt))
    .limit(1);
  if (!c) return null;
  const week = c.startDate ? cycleWeek(parseDateStr(c.startDate), c.durationWeeks, parseDateStr(today), c.durationDays).currentWeek : 1;
  return {
    id: c.id,
    name: c.name,
    week,
    durationWeeks: c.durationWeeks,
    phaseType: c.phaseType,
    goal: c.goal,
    adaptationPct: c.adaptationPct,
    version: c.version,
  };
}

export async function coachFacts(userId: string, trigger: CoachTrigger, now: Date = new Date()): Promise<CoachFacts> {
  const today = toDateStr(await userToday(userId, now));
  const [athlete, injuries, memory, cycle, race, sessions, readiness] = await Promise.all([
    getAthleteProfile(userId),
    listInjuries(userId, false),
    listCoachMemory(userId),
    activeCycle(userId, today),
    activeCycleRace(userId),
    sessionCompliance(userId, addDaysStr(today, -COACH_HISTORY_DAYS), addDaysStr(today, COACH_AHEAD_DAYS)),
    readinessToday(userId, today),
  ]);
  return {
    today,
    trigger,
    athlete: athlete && {
      enduranceLevel: athlete.enduranceLevel,
      strengthGoal: athlete.strengthGoal,
      hoursPerWeek: athlete.hoursPerWeek,
      availableDays: athlete.availableDays,
      longDay: athlete.longDay,
    },
    injuries: injuries.map((i) => ({ area: i.area, side: i.side, description: i.description, avoid: i.avoid, status: i.status })),
    memory: memory.map((m) => ({ id: m.id, kind: m.kind, date: m.entryDate, text: m.text })),
    cycle,
    race: race && { name: race.name, date: race.raceDate, distance: race.distance, priority: race.priority },
    sessions,
    readiness,
  };
}
