/**
 * The progression engine's suggestions for a program, read for one user
 * (docs/specs/smart-incrementation.md). Server-only: the workout screen reads
 * it through `getProgressiveSuggestions`, the coach chat's strength card
 * directly (docs/plans/coach-gaps.md, package 5).
 */

import { db } from "@/db";
import { exercises, programExercises, programSets, programs, users, workoutSessions, workoutSets } from "@/db/schema";
import { liveProgramExercises, liveProgramSets, livePrograms } from "@/lib/plan-live";
import { parseUserGoals } from "@/lib/utils/goals";
import { buildSuggestion, CONSENSUS_WINDOW, effectiveAdvance, toAdvance, toScope, type ProgramSetData, type SessionHistory } from "@/lib/utils/progression";
import type { SetSuggestion } from "@/types/workout";
import { and, desc, eq, lte, sql } from "drizzle-orm";

/**
 * Calculate progressive overload suggestions for every set in a program.
 *
 * The window is the last CONSENSUS_WINDOW completed *sessions* per plan slot,
 * each carrying every working set logged in it. It used to be the last N rows
 * for one exercise + set number, which had two defects this query fixes:
 *
 *  - Each set of a 4x12 banked its own count, so the plan could ratchet to
 *    62.5 / 60 / 60 / 60 with no session ever having cleared. "Did the workout
 *    clear?" is a question about a session, and it was never asked.
 *  - A single global LIMIT across every set of every exercise starved the
 *    window on large programs: the sets of the most recent exercises consumed
 *    it and the rest got nothing. The DENSE_RANK partitions per slot, so each
 *    exercise gets its own five sessions regardless of how many there are.
 *
 * Two filters are load-bearing. **In-progress sessions are excluded**, which is
 * what makes an "easy" verdict affect the next workout rather than the current
 * one. **Tired sessions are no longer excluded here**: the blanket exclusion
 * froze progression and showed stale numbers for anyone who reported fatigue
 * honestly. The engine holds a Tired session's misses harmless instead, and
 * still counts its clears.
 */
export async function progressiveSuggestionsFor(
  userId: string,
  programId: number,
): Promise<Record<number, SetSuggestion>> {
  // The four reads below do not depend on each other, so they run together.
  //
  // Step 1: get all program sets for this program with exercise metadata.
  // Ownership gate: the join on programs reads the blueprint only for a live
  // program the caller owns. Without it, any programId leaks another user's
  // plan; with it, a program of another user reads no rows and returns {}.
  const blueprint = db
    .select({
      programSetId: programSets.id,
      programExerciseId: programExercises.id,
      setNumber: programSets.setNumber,
      targetReps: programSets.targetReps,
      weightKg: programSets.weightKg,
      repRangeMin: programSets.repRangeMin,
      repRangeMax: programSets.repRangeMax,
      durationSeconds: programSets.durationSeconds,
      distanceMeters: programSets.distanceMeters,
      setType: programSets.setType,
      // The effort cap — axis 3. Selected at last: it has existed and been
      // rendered in set summaries for a year, and no progression code has
      // ever read it, so D-1's gate had nothing to gate on (B-22).
      targetRir: programSets.targetRir,
      peakDurationSeconds: programSets.peakDurationSeconds,
      peakDistanceMeters: programSets.peakDistanceMeters,
      exerciseId: programExercises.exerciseId,
      overloadIncrementKg: programExercises.overloadIncrementKg,
      overloadIncrementReps: programExercises.overloadIncrementReps,
      progressionScope: programExercises.progressionScope,
      progressionRequiredHits: programExercises.progressionRequiredHits,
      progressionAdvance: programExercises.progressionAdvance,
      progressionRegress: programExercises.progressionRegress,
      progressionBackoffPct: programExercises.progressionBackoffPct,
      progressionBackoffAfter: programExercises.progressionBackoffAfter,
      progressionReadiness: programExercises.progressionReadiness,
      progressionConfigAt: programExercises.progressionConfigAt,
      movementPattern: exercises.movementPattern,
      // The smallest step this equipment can load — an increment it cannot
      // make is a number the lifter has to round themselves (A3).
      equipment: exercises.equipment,
      weightStack: programExercises.weightStack,
      // Resolve override ?? default in JS below (Drizzle returns both columns).
      exerciseTypeOverride: programExercises.exerciseType,
      exerciseTypeDefault: exercises.exerciseType,
      exerciseName: exercises.name,
      exerciseIsTimed: exercises.isTimed,
      exerciseCategory: exercises.category,
    })
    .from(programSets)
    .innerJoin(
      programExercises,
      eq(programSets.programExerciseId, programExercises.id),
    )
    .innerJoin(exercises, eq(programExercises.exerciseId, exercises.id))
    .innerJoin(programs, eq(programs.id, programExercises.programId))
    .where(
      and(
        eq(programExercises.programId, programId),
        eq(programs.userId, userId),
        livePrograms,
        liveProgramExercises,
        liveProgramSets,
      ),
    );

  // Step 3: rank each slot's completed sessions independently, then keep the
  // most recent CONSENSUS_WINDOW of them. DENSE_RANK over session start time
  // gives every session its own rank (session id breaks ties), so two
  // sessions on the same day consume two slots of the window — the window
  // counts sessions, not days.
  //
  // Warm-ups are excluded on the row's own snapshotted set_type rather than
  // by joining back to program_sets, because today's plan does not describe a
  // session from three weeks ago. Rows whose slot could not be resolved are
  // dropped by the inner join, as are rows logged against a slot whose
  // exercise has since been swapped — those belong to the previous exercise
  // and would otherwise be read as this one's history.
  const ranked = db
    .select({
      programExerciseId: workoutSets.programExerciseId,
      setNumber: workoutSets.setNumber,
      actualReps: workoutSets.actualReps,
      targetReps: workoutSets.targetReps,
      weightKg: workoutSets.weightKg,
      durationSeconds: workoutSets.durationSeconds,
      distanceMeters: workoutSets.distanceMeters,
      rpe: workoutSets.rpe,
      rir: workoutSets.rir,
      wasEasy: workoutSets.wasEasy,
      prescribedWorkingSets: workoutSets.prescribedWorkingSets,
      sessionId: workoutSessions.id,
      feeling: workoutSessions.feeling,
      date: workoutSessions.date,
      startTime: workoutSessions.startTime,
      endTime: workoutSessions.endTime,
      sessionRank: sql<number>`DENSE_RANK() OVER (
        PARTITION BY ${workoutSets.programExerciseId}
        ORDER BY ${workoutSessions.startTime} DESC, ${workoutSessions.id} DESC
      )`.as("session_rank"),
    })
    .from(workoutSets)
    .innerJoin(workoutSessions, eq(workoutSets.sessionId, workoutSessions.id))
    // plan-read: includes deleted (logged history, and only live slots ask for it)
    .innerJoin(
      programExercises,
      eq(programExercises.id, workoutSets.programExerciseId),
    )
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.programId, programId),
        eq(workoutSessions.isCompleted, true),
        eq(programExercises.programId, programId),
        eq(programExercises.exerciseId, workoutSets.exerciseId),
        eq(workoutSets.setType, "working"),
      ),
    )
    .as("ranked");

  const [programData, userProfile, activeSession, history] = await Promise.all([
    blueprint,
    // Step 2: the user profile and the current session's readiness
    db
      .select({ experienceLevel: users.experienceLevel, goals: users.goals })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1)
      .then((r) => r[0] ?? null),
    db
      .select({ readiness: workoutSessions.readiness })
      .from(workoutSessions)
      .where(
        and(
          eq(workoutSessions.userId, userId),
          eq(workoutSessions.programId, programId),
          eq(workoutSessions.isCompleted, false),
        ),
      )
      .orderBy(desc(workoutSessions.startTime))
      .limit(1)
      .then((r) => r[0] ?? null),
    db
      .select()
      .from(ranked)
      .where(lte(ranked.sessionRank, CONSENSUS_WINDOW))
      .orderBy(ranked.sessionRank, ranked.setNumber),
  ]);

  if (programData.length === 0) {
    return {};
  }

  const readiness = activeSession?.readiness ?? null;
  // Today, as the plain date the sessions are stored in. The engine takes it
  // as an argument rather than reading the clock, so it stays a pure function
  // and a test fixture can sit three months after its own history.
  const today = new Date().toISOString().slice(0, 10);

  // buildSuggestion only special-cases an "endurance" goal (smaller increments);
  // derive it from the user's goals array (endurance wins, else the first goal).
  const userGoals = parseUserGoals(userProfile?.goals);
  const profile = userProfile
    ? {
        experienceLevel: userProfile.experienceLevel,
        goal: userGoals.includes("endurance") ? "endurance" : (userGoals[0] ?? null),
      }
    : null;

  // Step 4: fold the rows into one window of sessions per slot. Rows arrive
  // in rank order and, within a session, in set order, so appending in place
  // keeps both orderings without a second sort.
  const windows = new Map<number, SessionHistory[]>();
  const openSessions = new Map<string, SessionHistory>();
  for (const row of history) {
    const slotId = row.programExerciseId;
    if (slotId == null) continue;
    const key = `${slotId}-${row.sessionId}`;
    let session = openSessions.get(key);
    if (!session) {
      session = {
        date: row.date,
        feeling: row.feeling,
        sets: [],
        prescribedWorkingSets: row.prescribedWorkingSets,
        startedAt: new Date(row.startTime).toISOString(),
      };
      openSessions.set(key, session);
      const list = windows.get(slotId);
      if (list) list.push(session);
      else windows.set(slotId, [session]);
    }
    // Rows of one session normally agree. They disagree only when the plan
    // changed mid-session, and the larger count is the safe reading: it can
    // make a session unknown, which is inert, where the smaller could make a
    // short session read as a clear.
    if (
      row.prescribedWorkingSets != null &&
      (session.prescribedWorkingSets == null ||
        row.prescribedWorkingSets > session.prescribedWorkingSets)
    ) {
      session.prescribedWorkingSets = row.prescribedWorkingSets;
    }
    session.sets.push({
      setNumber: row.setNumber,
      actualReps: row.actualReps,
      targetReps: row.targetReps,
      weightKg: row.weightKg,
      durationSeconds: row.durationSeconds,
      distanceMeters: row.distanceMeters,
      rpe: row.rpe,
      rir: row.rir,
      wasEasy: row.wasEasy,
    });
  }

  // Step 5: build suggestion for each program set using the pure helper.
  // Every working set of a slot is judged against the same window and the
  // same scope, so under scope "all" one advance moves the whole exercise.
  const suggestions: Record<number, SetSuggestion> = {};

  // D-8: the set the scope names decides clearing *and* effort, so the cap
  // the engine judges against is that set's, not each set's own. Resolve it
  // once per slot from the slot's working sets, in set order.
  const workingBySlot = new Map<number, typeof programData>();
  for (const ps of programData) {
    if (ps.setType && ps.setType !== "working") continue;
    const list = workingBySlot.get(ps.programExerciseId);
    if (list) list.push(ps);
    else workingBySlot.set(ps.programExerciseId, [ps]);
  }
  for (const list of workingBySlot.values()) {
    list.sort((a, b) => a.setNumber - b.setNumber);
  }

  for (const ps of programData) {
    // Any set marked anything other than "working" is excluded from
    // progression entirely.
    //
    // A set already logged in the active session is deliberately *not*
    // skipped: its row still shows "Last:", the dots and the settled chip,
    // all read from this suggestion (SI-47, SI-48).
    if (ps.setType && ps.setType !== "working") continue;

    const sessions = windows.get(ps.programExerciseId) ?? [];

    const working = workingBySlot.get(ps.programExerciseId) ?? [];
    const scope = toScope(ps.progressionScope);
    const capSet =
      scope === "first"
        ? working[0]
        : scope === "set"
          ? ps
          : working[working.length - 1];

    const psData: ProgramSetData = {
      programSetId: ps.programSetId,
      setNumber: ps.setNumber,
      repRangeMin: ps.repRangeMin,
      repRangeMax: ps.repRangeMax,
      targetReps: ps.targetReps,
      durationSeconds: ps.durationSeconds,
      distanceMeters: ps.distanceMeters,
      setType: ps.setType,
      exerciseId: ps.exerciseId,
      overloadIncrementKg: ps.overloadIncrementKg,
      overloadIncrementReps: ps.overloadIncrementReps,
      scope: ps.progressionScope,
      requiredHits: ps.progressionRequiredHits,
      // The same snap the settings sheet shows, so the sheet describes the
      // scheme that actually runs.
      advance: effectiveAdvance(toAdvance(ps.progressionAdvance), {
        isTimed: ps.exerciseIsTimed,
        isRunning: ps.exerciseCategory === "cardio" && !ps.exerciseIsTimed,
      }),
      regress: ps.progressionRegress,
      backoffPct: ps.progressionBackoffPct,
      backoffAfter: ps.progressionBackoffAfter,
      readiness: ps.progressionReadiness,
      effortCap: capSet?.targetRir ?? null,
      // Each logged row is judged against its own set's target, so one
      // session reads the same for every set of the slot.
      slotTargets: Object.fromEntries(working.map((w) => [w.setNumber, w.targetReps])),
      // Only consulted when a session missed above the plan.
      plannedWeights: Object.fromEntries(
        working.map((w) => [w.setNumber, w.weightKg != null ? Number(w.weightKg) : null]),
      ),
      // E-13. Compared with the time each session was started, not its date
      // or its end: a correction made during a session or later that day must
      // hold that session inert too. The engine holds anything older inert rather than
      // re-judging it under a rule that did not apply at the time.
      configChangedAt: ps.progressionConfigAt ? ps.progressionConfigAt.toISOString() : null,
      peakDurationSeconds: ps.peakDurationSeconds,
      peakDistanceMeters: ps.peakDistanceMeters,
      movementPattern: ps.movementPattern,
      exerciseType: ps.exerciseTypeOverride ?? ps.exerciseTypeDefault,
      equipment: ps.equipment,
      weightStack: ps.weightStack,
      exerciseName: ps.exerciseName,
    };
    const suggestion = buildSuggestion(sessions, psData, profile, readiness, today);
    if (suggestion) {
      suggestions[ps.programSetId] = suggestion;
    }
  }

  return suggestions;
}
