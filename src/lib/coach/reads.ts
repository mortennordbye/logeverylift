/**
 * Reads the coach uses: the MCP tools (src/lib/mcp/tools) and the in-app
 * coach chat (docs/plans/coach-chat-and-swap.md, B1) call the same functions,
 * so both see the same numbers. Server-only. Each takes the user id from its
 * caller's session, never from the model.
 */

import { db } from "@/db";
import { exerciseNotes, exercises, programs, trainingCycles, workoutSessions, workoutSets } from "@/db/schema";
import { enduranceEnabledFor } from "@/lib/endurance";
import { lapCadence, summaryCadence } from "@/lib/garmin/cadence";
import { verdict } from "@/lib/garmin/charts/activity";
import { getActivitiesData, getActivityDetail } from "@/lib/garmin/queries";
import { liveCycles, liveProgramExercises, liveProgramSets, livePrograms, liveSlotProgram } from "@/lib/plan-live";
import { startDueScheduledCycle } from "@/lib/plan-revisions";
import { countTouchedFuture, listPlanned } from "@/lib/planned-sessions";
import { readinessSwapFor } from "@/lib/readiness-swap";
import { moveSuggestion } from "@/lib/session-answers";
import { sessionCompliance, thresholdValues } from "@/lib/session-compliance";
import { raceForCycle } from "@/lib/seasons";
import { appSessionLoads, type SessionLoadRow } from "@/lib/training-load";
import { heavyLegsNotes, syncLimitWarnings } from "@/lib/training-limits";
import { userToday } from "@/lib/user-settings";
import { toDateStr } from "@/lib/utils/cycle-position";
import { addDaysStr } from "@/lib/utils/planned-sessions";
import { consistency, mondayOf } from "@/lib/utils/session-compliance";
import { workoutPlannedLoad } from "@/lib/utils/step-results";
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";

const roundLoad = (p: { load: number; partial: boolean }) => ({ value: Math.round(p.load), partial: p.partial });

/** The planned load of a session: the sum of its structured exercises. */
const plannedLoadOf = (loads: { load: number; partial: boolean }[]) => ({ load: loads.reduce((a, l) => a + l.load, 0), partial: loads.some((l) => l.partial) });

/** The load of a logged session for the planned session's sport (all sports when it has none). */
function doneLoad(rows: SessionLoadRow[], sessionId: number, sport: string | null) {
  const mine = rows.filter((r) => r.id === sessionId && (sport === null || r.sport === sport));
  if (!mine.length) return null;
  const known = mine.filter((r) => r.load !== null);
  return known.length
    ? { value: Math.round(known.reduce((a, r) => a + r.load!, 0)), method: known.map((r) => r.method).join("+") }
    : { value: null, method: "none", reason: mine[0].reason ?? null };
}

/**
 * The planned sessions of a date range with their compliance facts, load,
 * move suggestion, readiness swap and heavy-legs notes, as list_planned_sessions
 * returns them. The caller checks the range.
 */
export async function plannedSessionsDetail(userId: string, from: string, to: string, cycleId?: number) {
  const sessions = await listPlanned(userId, from, to, cycleId);
  const facts = new Map((await sessionCompliance(userId, from, to, { cycleId })).map((s) => [s.id, s]));
  // Load (docs/plans/endurance-app.md, 7): planned from the program's step targets, done from what was logged.
  // Endurance switch only (review fix 7); by the linked sessions' ids, so one logged on another day counts (review fix 8).
  const endurance = await enduranceEnabledFor(userId);
  const linked = [...facts.values()].flatMap((f) => (f.loggedSessionId != null ? [f.loggedSessionId] : []));
  const [anchors, logged] = endurance ? await Promise.all([thresholdValues(userId), appSessionLoads(userId, null, null, { sessionIds: linked })]) : [{}, []];
  // D3 and D4 (docs/plans/limits-strength-readiness.md): the same rule and suggestion the app shows.
  const swap = endurance ? await readinessSwapFor(userId) : null;
  const legs = endurance ? await heavyLegsNotes(userId, from, to) : [];
  const out = [];
  for (const s of sessions) {
    const f = s.id != null ? facts.get(s.id) : undefined;
    if (!f) {
      out.push(s);
      continue;
    }
    const suggestion = await moveSuggestion(userId, f);
    out.push({
      ...s,
      sport: f.sport,
      priority: f.priority,
      storedPriority: f.storedPriority,
      hard: f.hard,
      workoutSummary: f.workoutSummary,
      brickParentId: f.brickParentId,
      planned: f.planned,
      done: f.done,
      state: f.state,
      matchedBy: f.matchedBy,
      ratio: f.ratio,
      band: f.band,
      missedReason: f.missedReason,
      illnessId: f.illnessId,
      ...(endurance && f.programWorkouts.length > 0 && { plannedLoad: roundLoad(plannedLoadOf(f.programWorkouts.map((p) => workoutPlannedLoad(p.workout, anchors)))) }),
      ...(endurance && f.loggedSessionId != null && { load: doneLoad(logged, f.loggedSessionId, f.sport) }),
      ...(suggestion && { suggestedMoveTo: suggestion }),
      ...(swap?.sessionId === f.id && {
        readinessSwap: { why: swap.flag.text, numbers: swap.flag.numbers, becomes: swap.workout, minutes: swap.minutes, text: swap.text, apply: "manage_planned_session operation='apply_readiness_swap'" },
      }),
      ...(legs.some((l) => l.liftId === f.id) && {
        heavyLegsBeforeKey: legs.filter((l) => l.liftId === f.id).map((l) => ({ keySessionId: l.keyId, key: l.keyLabel, keyDate: l.keyDate, daysBefore: l.daysBefore })),
      }),
      ...(legs.some((l) => l.keyId === f.id) && {
        heavyLegsBeforeKeyOf: legs.filter((l) => l.keyId === f.id).map((l) => ({ liftSessionId: l.liftId, lift: l.liftLabel, liftDate: l.liftDate, daysBefore: l.daysBefore })),
      }),
    });
  }
  return { sessions: out };
}

/** Planned versus done over `weeks` weeks, with the bands and the counts per sport, as get_compliance returns them. */
export async function complianceSummary(userId: string, weeks: number) {
  const today = toDateStr(await userToday(userId));
  const from = addDaysStr(mondayOf(today), -7 * weeks);
  const sessions = await sessionCompliance(userId, from, addDaysStr(mondayOf(today), 6));
  const c = consistency(
    sessions.map((s) => ({ date: s.date, done: s.state === "done", skipped: s.status === "skipped", statusOn: s.statusOn })),
    today,
    weeks,
  );
  const bands: Record<string, number> = {};
  for (const s of sessions) if (s.band) bands[s.band] = (bands[s.band] ?? 0) + 1;
  const bySport: Record<string, { planned: number; done: number }> = {};
  for (const s of sessions) {
    if (s.date >= today && s.state !== "done") continue;
    const k = s.sport ?? "strength";
    bySport[k] ??= { planned: 0, done: 0 };
    bySport[k].planned++;
    if (s.state === "done") bySport[k].done++;
  }
  return { ...c, bands, bySport, evidence: "IOC 2022 (study) for the 80% predictor; per-week counting is inference" };
}

/** One training cycle with its slots, race, touched sessions and limit warnings, as get_training_cycle returns it. Null when it is not the user's. */
export async function trainingCycleDetail(userId: string, cycleId: number) {
  await startDueScheduledCycle(userId);
  const cycle = await db.query.trainingCycles.findFirst({
    where: and(
      eq(trainingCycles.id, cycleId),
      eq(trainingCycles.userId, userId),
      liveCycles,
    ),
    with: { slots: { with: { program: true } } },
  });
  if (!cycle) return null;
  // The race the cycle reads: its season's A race, or its own (D8).
  const race = await raceForCycle(userId, cycle);
  // Dated sessions from today on that the user or an assistant changed:
  // a template edit leaves these alone (docs/plans/sessions.md, T7).
  const touchedFutureSessions = await countTouchedFuture(userId, cycle.id);
  // T4: what this week's sync broke, stored on its revision (docs/plans/limits-strength-readiness.md, 6).
  const limitWarnings = cycle.status === "active" ? await syncLimitWarnings(userId, cycle.id, cycle.lastSyncedWeek) : [];
  return { ...cycle, race, slots: cycle.slots.map(liveSlotProgram), touchedFutureSessions, ...(limitWarnings.length && { limitWarnings }) };
}

const r1 = (n: number | null | undefined) => (typeof n === "number" ? Math.round(n * 10) / 10 : null);

/** The user's recent Garmin activities, newest first, as list_garmin_activities returns them. */
export async function garminActivityList(userId: string, limit: number) {
  const a = await getActivitiesData(userId, limit ?? 20);
  return a.list.map((x) => ({
    id: x.id,
    date: new Date(x.start).toISOString().slice(0, 10),
    sport: x.sport,
    name: x.name,
    durationMin: x.durationS ? Math.round(x.durationS / 60) : null,
    distanceKm: x.distanceM ? r1(x.distanceM / 1000) : null,
    load: r1(x.load),
    avgHr: x.avgHr,
    avgCadence: x.avgCadence,
    }));
}

/** One Garmin activity in detail, as get_garmin_activity returns it: laps with power, best efforts, and the fuel logged for it. Null when it is not the user's. */
export async function garminActivityDetail(userId: string, id: number) {
  const d = await getActivityDetail(userId, id);
  if (!d) return null;
  const m = d.metrics;
  return {
    id: d.id,
    date: new Date(d.start).toISOString().slice(0, 10),
    sport: d.sport,
    name: d.name,
    verdict: verdict(d),
    durationMin: typeof d.summary.duration === "number" ? Math.round(d.summary.duration / 60) : null,
    distanceKm: typeof d.summary.distance === "number" ? r1(d.summary.distance / 1000) : null,
    avgHr: d.summary.averageHR ?? null,
    avgCadence: summaryCadence(d.sport, d.summary),
    load: m ? { value: m.load, method: m.loadMethod } : null,
    intensitySeconds: m?.bands ?? null,
    decoupling: m?.decoupling ?? null,
    bestEfforts: m?.efforts ? { powerW: m.efforts.power, runSpeedMps: m.efforts.speed, vo2Estimate: m.efforts.vo2?.value ?? null } : null,
    laps: d.laps.map((l, i) => ({
      n: i + 1,
      timeS: l.totalTimerTime ?? null,
      distanceM: l.totalDistance ?? null,
      avgHr: l.avgHeartRate ?? null,
      avgPower: l.avgPower ?? null,
      avgCadence: lapCadence(d.sport, l),
    })),
    fuel: d.fuel,
  };
}

/** One live program of the user's with its ordered exercise slots and planned sets, as get_program returns it. Null when it is not theirs. */
export async function programDetail(userId: string, programId: number) {
  const program = await db.query.programs.findFirst({
    where: and(eq(programs.id, programId), eq(programs.userId, userId), livePrograms),
    with: {
      programExercises: {
        where: liveProgramExercises,
        orderBy: (pe, { asc }) => [asc(pe.orderIndex)],
        with: {
          exercise: true,
          programSets: { where: liveProgramSets, orderBy: (ps, { asc }) => [asc(ps.setNumber)] },
        },
      },
    },
  });
  return program ?? null;
}

/** What `searchExercises` filters on: part of the name (any case) and the library's own fields. */
export type ExerciseSearch = {
  query?: string;
  category?: (typeof exercises.$inferSelect)["category"];
  discipline?: NonNullable<(typeof exercises.$inferSelect)["discipline"]>;
  muscleGroup?: NonNullable<(typeof exercises.$inferSelect)["muscleGroup"]>;
  equipment?: NonNullable<(typeof exercises.$inferSelect)["equipment"]>;
  limit: number;
};

/**
 * Exercises the user can put in a program, as search_exercises returns them:
 * the built-in ones and their own custom ones, never another user's. An exact
 * name first, then the shortest names (closest matches).
 */
export async function searchExercises(userId: string, f: ExerciseSearch) {
  return db
    .select()
    .from(exercises)
    .where(
      and(
        or(isNull(exercises.userId), eq(exercises.userId, userId)),
        f.query ? sql`strpos(lower(${exercises.name}), lower(${f.query})) > 0` : undefined,
        f.category ? eq(exercises.category, f.category) : undefined,
        f.discipline ? eq(exercises.discipline, f.discipline) : undefined,
        f.muscleGroup ? eq(exercises.muscleGroup, f.muscleGroup) : undefined,
        f.equipment ? eq(exercises.equipment, f.equipment) : undefined,
      ),
    )
    .orderBy(sql`(lower(${exercises.name}) = lower(${f.query ?? ""})) desc`, sql`length(${exercises.name})`, asc(exercises.name))
    .limit(f.limit);
}

/**
 * The user's sessions of one exercise, newest first, as exercise_history
 * returns them: matched on part of the name among exercises they have logged,
 * or the candidates when several match and none exactly. Null when none
 * matches. The free-text notes (each session's, each set's and the user's
 * standing note on the exercise) are read only with `notes`: MCP returns
 * them, the coach chat never reads them.
 */
export async function exerciseHistory(userId: string, exercise: string, limit: number, opts: { notes: boolean }) {
  const candidates = await db
    .selectDistinct({ id: exercises.id, name: exercises.name })
    .from(workoutSets)
    .innerJoin(workoutSessions, eq(workoutSets.sessionId, workoutSessions.id))
    .innerJoin(exercises, eq(workoutSets.exerciseId, exercises.id))
    .where(and(eq(workoutSessions.userId, userId), eq(workoutSessions.isCompleted, true), sql`strpos(lower(${exercises.name}), lower(${exercise})) > 0`))
    .limit(25);
  if (candidates.length === 0) return null;

  const exact = candidates.filter((c) => c.name.toLowerCase() === exercise.toLowerCase());
  const chosen = exact.length === 1 ? exact : candidates;
  if (chosen.length > 1) return { candidates: chosen.map((c) => c.name) };
  const [{ id: exerciseId, name }] = chosen;

  const sessions: { id: number; date: string; notes?: string | null }[] = await db
    .selectDistinct({ id: workoutSessions.id, date: workoutSessions.date, ...(opts.notes && { notes: workoutSessions.notes }) })
    .from(workoutSessions)
    .innerJoin(workoutSets, eq(workoutSets.sessionId, workoutSessions.id))
    .where(and(eq(workoutSessions.userId, userId), eq(workoutSessions.isCompleted, true), eq(workoutSets.exerciseId, exerciseId)))
    .orderBy(desc(workoutSessions.date), desc(workoutSessions.id))
    .limit(limit);

  // Scoped to the sessions above, which are already the user's own.
  type SetRow = Pick<typeof workoutSets.$inferSelect, "sessionId" | "setNumber" | "setType" | "weightKg" | "durationSeconds" | "distanceMeters" | "heartRateZone" | "rir" | "rpe" | "isFailed">;
  const sets: (SetRow & { reps: number | null; notes?: string | null })[] = sessions.length
    ? await db
        .select({
          sessionId: workoutSets.sessionId,
          setNumber: workoutSets.setNumber,
          setType: workoutSets.setType,
          reps: workoutSets.actualReps,
          weightKg: workoutSets.weightKg,
          durationSeconds: workoutSets.durationSeconds,
          distanceMeters: workoutSets.distanceMeters,
          heartRateZone: workoutSets.heartRateZone,
          rir: workoutSets.rir,
          rpe: workoutSets.rpe,
          isFailed: workoutSets.isFailed,
          ...(opts.notes && { notes: workoutSets.notes }),
        })
        .from(workoutSets)
        .where(and(inArray(workoutSets.sessionId, sessions.map((s) => s.id)), eq(workoutSets.exerciseId, exerciseId)))
        .orderBy(asc(workoutSets.setNumber), asc(workoutSets.id))
    : [];

  const [note] = opts.notes
    ? await db.select({ note: exerciseNotes.note }).from(exerciseNotes).where(and(eq(exerciseNotes.userId, userId), eq(exerciseNotes.exerciseId, exerciseId)))
    : [];

  return {
    exercise: name,
    ...(opts.notes && { note: note?.note ?? null }),
    sessions: sessions.map((s) => ({
      date: s.date,
      ...(opts.notes && { notes: s.notes ?? null }),
      sets: sets
        .filter((x) => x.sessionId === s.id)
        .map((x) => ({
          setNumber: x.setNumber,
          setType: x.setType,
          reps: x.reps,
          weightKg: Number(x.weightKg),
          durationSeconds: x.durationSeconds,
          distanceMeters: x.distanceMeters,
          heartRateZone: x.heartRateZone,
          rir: x.rir,
          rpe: x.rpe,
          isFailed: x.isFailed,
          ...(opts.notes && { notes: x.notes ?? null }),
        })),
    })),
  };
}
