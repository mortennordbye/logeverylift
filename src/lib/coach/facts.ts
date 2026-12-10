/**
 * Collects what one adaptive coach check reads (docs/plans/adaptive-coach.md,
 * section 3, step 3). Server-only. The rules on these facts are pure, in
 * src/lib/utils/coach.ts.
 */

import { db } from "@/db";
import { coachProposals, garminActivities, seasonRaces, seasons, trainingCycles, workoutSessions } from "@/db/schema";
import { getAthleteProfile, listInjuries } from "@/lib/athlete-profile";
import { listCoachMemory } from "@/lib/coach-memory";
import { activeCycleRace } from "@/lib/seasons";
import { plannedSessionCheck, workoutSessionCheck } from "@/lib/session-check";
import { sessionCompliance, type SessionCompliance } from "@/lib/session-compliance";
import { readinessToday } from "@/lib/training-limits";
import { userToday } from "@/lib/user-settings";
import { COACH_AHEAD_DAYS, COACH_HISTORY_DAYS, type CoachFacts, type CoachTrigger, type SessionCheckFact } from "@/lib/utils/coach";
import { cycleWeek, parseDateStr, toDateStr } from "@/lib/utils/cycle-position";
import { metricRows, timeRow } from "@/lib/utils/last-session";
import { newPatterns, offPlanPatterns, PATTERN_WINDOW_DAYS, toldKeys, type OffPlanPattern, type PatternSession } from "@/lib/utils/off-plan";
import { addDaysStr } from "@/lib/utils/planned-sessions";
import { and, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";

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

/** The days of the user's races from `from` to `to`: a live season's races, and the race date a live cycle holds itself. */
async function raceDays(userId: string, from: string, to: string): Promise<Set<string>> {
  const [inSeasons, ofCycles] = await Promise.all([
    db
      .select({ date: seasonRaces.raceDate })
      .from(seasonRaces)
      .innerJoin(seasons, eq(seasons.id, seasonRaces.seasonId))
      .where(and(eq(seasonRaces.userId, userId), isNull(seasons.deletedAt), gte(seasonRaces.raceDate, from), lte(seasonRaces.raceDate, to))),
    db
      .select({ date: trainingCycles.raceDate })
      .from(trainingCycles)
      .where(and(eq(trainingCycles.userId, userId), isNull(trainingCycles.deletedAt), gte(trainingCycles.raceDate, from), lte(trainingCycles.raceDate, to))),
  ]);
  return new Set([...inSeasons, ...ofCycles].flatMap((r) => (r.date ? [r.date] : [])));
}

/** How many of the newest done rides, and of runs, the pattern reads: enough for 3 that judged each metric. */
const PATTERN_READ = 6;

/**
 * The off-plan patterns that hold now (docs/plans/coach-gaps.md, package 2):
 * the step checks of the newest done bike and run sessions of the last
 * PATTERN_WINDOW_DAYS, races marked.
 */
export async function currentPatterns(userId: string, today: string): Promise<OffPlanPattern[]> {
  const from = addDaysStr(today, -(PATTERN_WINDOW_DAYS - 1));
  const all = await sessionCompliance(userId, from, today);
  const done = all.filter((s): s is SessionCompliance & { sport: "bike" | "run" } => s.state === "done" && (s.sport === "bike" || s.sport === "run"));
  // No ride or run done in the window: no step checks to read.
  if (!done.length) return [];
  const ended = await endTimes(done);
  const endOf = (s: SessionCompliance) => ended.get(s.id) ?? 0;
  done.sort((a, b) => b.date.localeCompare(a.date) || endOf(b) - endOf(a));
  const newest = [...done.filter((s) => s.sport === "bike").slice(0, PATTERN_READ), ...done.filter((s) => s.sport === "run").slice(0, PATTERN_READ)];
  const races = await raceDays(userId, from, today);
  const read: PatternSession[] = [];
  for (const s of newest) {
    const view = await plannedSessionCheck(userId, s.id, s);
    for (const p of view?.parts ?? []) {
      if (p.sport === s.sport) read.push({ id: s.id, date: s.date, endedAt: ended.get(s.id) ?? null, sport: p.sport, test: p.test, race: races.has(s.date), thresholds: p.thresholds, steps: p.steps });
    }
  }
  return offPlanPatterns(read);
}

/**
 * When each done session ended (ms, UTC), by planned session id: from its
 * Garmin activity (start plus duration), else from the workout the app logged.
 */
async function endTimes(done: SessionCompliance[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  const actIds = done.flatMap((s) => (s.garminActivityId != null ? [s.garminActivityId] : []));
  const logIds = done.flatMap((s) => (s.garminActivityId == null && s.loggedSessionId != null ? [s.loggedSessionId] : []));
  const [acts, logs] = await Promise.all([
    actIds.length
      ? db
          .select({ id: garminActivities.id, start: sql<string | null>`${garminActivities.data}->>'startTimeGMT'`, seconds: sql<string | null>`coalesce(${garminActivities.data}->>'elapsedDuration', ${garminActivities.data}->>'duration')` })
          .from(garminActivities)
          .where(inArray(garminActivities.id, actIds))
      : [],
    logIds.length ? db.select({ id: workoutSessions.id, end: workoutSessions.endTime }).from(workoutSessions).where(inArray(workoutSessions.id, logIds)) : [],
  ]);
  const actEnd = new Map(acts.map((a) => [a.id, a.start ? Date.parse(`${a.start.replace(" ", "T")}Z`) + Number(a.seconds ?? 0) * 1000 : NaN]));
  const logEnd = new Map(logs.map((l) => [l.id, l.end ? l.end.getTime() : NaN]));
  for (const s of done) {
    const t = s.garminActivityId != null ? actEnd.get(s.garminActivityId) : s.loggedSessionId != null ? logEnd.get(s.loggedSessionId) : undefined;
    if (t !== undefined && Number.isFinite(t)) out.set(s.id, t);
  }
  return out;
}

/**
 * The pattern keys told and still holding (toldKeys), from every check of
 * the user that read the patterns, in the order they read them: a reopened
 * row keeps its id, so the id says nothing about when it read. Only a check
 * whose answer the user could see told: one in flight, open or closed by the
 * user or by time. A failed one, or one a newer proposal replaced before it
 * was answered on (expired "superseded"), told nothing. `except`: the check
 * being built, which must not count its own earlier read.
 */
export async function toldPatterns(userId: string, except?: number): Promise<string[]> {
  const rows = await db
    .select({ id: coachProposals.id, status: coachProposals.status, note: coachProposals.note, patterns: coachProposals.patterns })
    .from(coachProposals)
    .where(and(eq(coachProposals.userId, userId), isNotNull(coachProposals.patterns), except === undefined ? undefined : ne(coachProposals.id, except)));
  const reads = rows
    .flatMap((r) => (r.patterns ? [{ ...r, patterns: r.patterns }] : []))
    .sort((a, b) => a.patterns.at.localeCompare(b.patterns.at) || a.id - b.id)
    .map((r) => ({
      holding: r.patterns.holding,
      told: r.patterns.told,
      shown: r.status !== "failed" && r.status !== "skipped" && !(r.status === "expired" && r.note === "superseded"),
    }));
  return toldKeys(reads);
}

/**
 * The step check of the rides and runs a workout or Garmin check is about:
 * by its planned session where it has one, else by the logged workout.
 */
async function checkFacts(userId: string, trigger: CoachTrigger, sessions: SessionCompliance[]): Promise<SessionCheckFact[]> {
  if (trigger.kind === "missed") return [];
  const targets: { s: SessionCompliance | null; workoutId: number | null }[] =
    trigger.kind === "workout"
      ? trigger.workoutSessionIds.map((id) => ({ s: sessions.find((x) => x.loggedSessionId === id) ?? null, workoutId: id }))
      : trigger.plannedSessionIds.flatMap((id) => {
          const s = sessions.find((x) => x.id === id);
          return s ? [{ s, workoutId: null }] : [];
        });
  const out: SessionCheckFact[] = [];
  for (const { s, workoutId } of targets) {
    const view = s ? await plannedSessionCheck(userId, s.id, s) : await workoutSessionCheck(userId, workoutId!);
    for (const p of view?.parts ?? []) {
      if (!p.steps.length) continue;
      const time = timeRow(p.steps, { done: s?.done?.durationSeconds ?? null, planned: s?.planned.durationSeconds ?? null });
      out.push({
        sessionId: s?.id ?? null,
        name: p.name,
        sport: p.sport,
        ...(p.test && { test: true as const }),
        metrics: metricRows(p.sport, p.steps).map((r) => ({ metric: r.label, value: r.value, plan: r.plan, mark: r.mark })),
        time: time && { value: time.value, plan: time.plan, mark: time.mark },
      });
    }
  }
  return out;
}

/** `checkId`: the coach_proposals row the facts are for, so its own earlier read of the patterns does not count as told. */
export async function coachFacts(userId: string, trigger: CoachTrigger, now: Date = new Date(), checkId?: number): Promise<CoachFacts> {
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
  const check = await checkFacts(userId, trigger, sessions);
  // A pattern changes only with a ride or run: a miss check, or one about lifts
  // alone, reads none and runs no step checks for them.
  const patterns = check.length
    ? await Promise.all([currentPatterns(userId, today), toldPatterns(userId, checkId)])
    : null;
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
    check,
    offPlan: patterns ? newPatterns(patterns[0], patterns[1]) : [],
    patternKeys: patterns ? patterns[0].map((p) => p.key) : null,
  };
}
