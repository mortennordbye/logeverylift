/**
 * The strength correction's reads and its write (docs/plans/coach-gaps.md,
 * package 5). Server-only. The coach chat's card (`propose_strength_fix`, then
 * Apply) and MCP `edit_program_exercise` operation `patch` both write through
 * `writeStrengthFix`, so a patch is planned, stamped and stored the same way.
 * The plan of the rows is pure, in src/lib/utils/strength-fix.ts.
 */

import { db } from "@/db";
import { exercises, plannedSessions, programExercises, programSets, programs, workoutSessions, workoutSets } from "@/db/schema";
import { listInjuries } from "@/lib/athlete-profile";
import { listedPrograms, liveProgramExercises, liveProgramSets, livePlannedSessions } from "@/lib/plan-live";
import { PlanNotFoundError, PlanStateError, moveOpenSessionRows, planWrite, slotProgram, versionKey, type PlanWriteContext, type Tx } from "@/lib/plan-revisions";
import { progressiveSuggestionsFor } from "@/lib/progressive-suggestions";
import { programLimitScope, withLimits, type LimitContext, type LimitOverride } from "@/lib/training-limits";
import type { ChatCardLines } from "@/lib/utils/coach-chat";
import { dateLabel } from "@/lib/utils/date-label";
import {
  STRENGTH_BREAK_DAYS,
  engineLine,
  engineRefusal,
  loggedLine,
  planStrengthFix,
  scopeLine,
  staysLine,
  strengthFixTitle,
  undoWarning,
  type FixPlan,
  type FixSlot,
  type LoggedSession,
  type StrengthPatch,
} from "@/lib/utils/strength-fix";
import type { SetSuggestion } from "@/types/workout";
import { and, asc, desc, eq, gte, isNull } from "drizzle-orm";

type Executor = typeof db | Tx;


/** One live slot of the user's live program, as a correction reads it. Null when it is not theirs. */
async function readSlot(ex: Executor, userId: string, programExerciseId: number) {
  const [row] = await ex
    .select({
      programId: programs.id,
      programName: programs.name,
      version: programs.version,
      exerciseName: exercises.name,
      equipment: exercises.equipment,
      isTimed: exercises.isTimed,
      category: exercises.category,
      discipline: exercises.discipline,
      weightStack: programExercises.weightStack,
      advance: programExercises.progressionAdvance,
      scope: programExercises.progressionScope,
      requiredHits: programExercises.progressionRequiredHits,
      regress: programExercises.progressionRegress,
      backoffPct: programExercises.progressionBackoffPct,
      backoffAfter: programExercises.progressionBackoffAfter,
      readiness: programExercises.progressionReadiness,
      incrementKg: programExercises.overloadIncrementKg,
    })
    .from(programExercises)
    .innerJoin(programs, eq(programs.id, programExercises.programId))
    .innerJoin(exercises, eq(exercises.id, programExercises.exerciseId))
    .where(and(eq(programExercises.id, programExerciseId), eq(programs.userId, userId), liveProgramExercises, listedPrograms));
  if (!row) return null;
  const sets = await ex
    .select({
      id: programSets.id,
      setNumber: programSets.setNumber,
      setType: programSets.setType,
      targetReps: programSets.targetReps,
      repRangeMin: programSets.repRangeMin,
      repRangeMax: programSets.repRangeMax,
      targetRir: programSets.targetRir,
      weightKg: programSets.weightKg,
      restTimeSeconds: programSets.restTimeSeconds,
      stepKind: programSets.stepKind,
      durationSeconds: programSets.durationSeconds,
      distanceMeters: programSets.distanceMeters,
    })
    .from(programSets)
    .where(and(eq(programSets.programExerciseId, programExerciseId), liveProgramSets))
    .orderBy(asc(programSets.setNumber), asc(programSets.id));
  const slot: FixSlot = {
    exerciseName: row.exerciseName,
    equipment: row.equipment,
    weightStack: row.weightStack,
    strength:
      !row.isTimed &&
      row.category !== "cardio" &&
      row.discipline == null &&
      sets.every((s) => s.stepKind == null && s.durationSeconds == null && s.distanceMeters == null),
    progression: {
      advance: row.advance,
      scope: row.scope,
      requiredHits: row.requiredHits,
      regress: row.regress,
      backoffPct: row.backoffPct,
      backoffAfter: row.backoffAfter,
      readiness: row.readiness,
      incrementKg: row.incrementKg == null ? null : Number(row.incrementKg),
    },
    sets: sets.map((s) => ({
      id: s.id,
      setNumber: s.setNumber,
      setType: s.setType,
      targetReps: s.targetReps,
      repRangeMin: s.repRangeMin,
      repRangeMax: s.repRangeMax,
      targetRir: s.targetRir,
      weightKg: s.weightKg == null ? null : Number(s.weightKg),
      restTimeSeconds: s.restTimeSeconds,
    })),
  };
  return { programId: row.programId, programName: row.programName, version: row.version, slot };
}

/** The slot's last `limit` finished sessions, newest first, with their working sets. No notes. */
async function loggedSessions(ex: Executor, userId: string, programExerciseId: number, limit: number): Promise<LoggedSession[]> {
  const rows = await ex
    .select({ sessionId: workoutSessions.id, date: workoutSessions.date, reps: workoutSets.actualReps, weightKg: workoutSets.weightKg, rir: workoutSets.rir })
    .from(workoutSets)
    .innerJoin(workoutSessions, eq(workoutSessions.id, workoutSets.sessionId))
    // plan-read: includes deleted (logged history). Rows from before an exercise swap belong to the old exercise, as in the engine.
    .innerJoin(programExercises, eq(programExercises.id, workoutSets.programExerciseId))
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.isCompleted, true),
        eq(workoutSets.programExerciseId, programExerciseId),
        eq(programExercises.exerciseId, workoutSets.exerciseId),
        eq(workoutSets.setType, "working"),
      ),
    )
    .orderBy(desc(workoutSessions.startTime), desc(workoutSessions.id), asc(workoutSets.setNumber))
    .limit(limit * 20);
  const out: (LoggedSession & { id: number })[] = [];
  for (const r of rows) {
    let s = out.at(-1);
    if (s?.id !== r.sessionId) {
      if (out.length === limit) break;
      s = { id: r.sessionId, date: r.date, sets: [] };
      out.push(s);
    }
    s.sets.push({ reps: r.reps, weightKg: Number(r.weightKg ?? 0), rir: r.rir });
  }
  return out.map(({ date, sets }) => ({ date, sets }));
}

/** The heaviest working weight of the given sessions: the engine's retry reaches back to the one before the last. */
const heaviest = (sessions: LoggedSession[]) => (sessions.length ? Math.max(...sessions.flatMap((s) => s.sets.map((x) => x.weightKg))) : null);

/**
 * The engine's next step for every working set, and the one the card shows:
 * the set its scope reads (the last under "last", else the first).
 */
async function engineSteps(userId: string, programId: number, slot: FixSlot): Promise<{ step: SetSuggestion | null; all: (SetSuggestion | null)[] }> {
  const working = slot.sets.filter((s) => s.setType === "working").sort((a, b) => a.setNumber - b.setNumber);
  if (!working.length) return { step: null, all: [] };
  const byId = await progressiveSuggestionsFor(userId, programId);
  const all = working.map((s) => byId[s.id] ?? null);
  return { step: slot.progression.scope === "last" ? all[all.length - 1] : all[0], all };
}

/** The refusal for removing a set that a workout in progress has logged: its rows would share a number with the set moved onto it. */
async function removeRefusal(ex: Executor, userId: string, plan: FixPlan): Promise<string | null> {
  if (plan.remove == null) return null;
  const [row] = await ex
    .select({ id: workoutSets.id })
    .from(workoutSets)
    .innerJoin(workoutSessions, eq(workoutSessions.id, workoutSets.sessionId))
    .where(and(eq(workoutSessions.userId, userId), eq(workoutSessions.isCompleted, false), eq(workoutSets.programSetId, plan.remove)))
    .limit(1);
  return row ? "A workout in progress has this set logged. Remove the set after the workout is finished." : null;
}

/** The coming sessions that run the program: the first one's date and how many more. */
export async function comingSessions(userId: string, programId: number, today: string) {
  const [rows, doneToday] = await Promise.all([
    db
      .select({ date: plannedSessions.date })
      .from(plannedSessions)
      .where(
        and(
          eq(plannedSessions.userId, userId),
          eq(plannedSessions.programId, programId),
          eq(plannedSessions.status, "planned"),
          gte(plannedSessions.date, today),
          livePlannedSessions,
        ),
      )
      .orderBy(asc(plannedSessions.date)),
    db
      .select({ id: workoutSessions.id })
      .from(workoutSessions)
      .where(and(eq(workoutSessions.userId, userId), eq(workoutSessions.programId, programId), eq(workoutSessions.date, today), eq(workoutSessions.isCompleted, true)))
      .limit(1),
  ]);
  // A session of today that is already done does not run the change.
  const dates = rows.map((r) => r.date!).filter((d) => !(d === today && doneToday.length > 0));
  return dates.length ? { dateText: dateLabel(dates[0], "EEE d MMM"), more: dates.length - 1 } : null;
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * Check a correction and build its card, writing nothing: the plan of the
 * rows, the engine's own next step, the data behind it (logged sets and RIR,
 * active injuries, a break), the scope line and what Undo keeps. An error goes
 * back to the model, never to the athlete as a card.
 */
export async function strengthFixProposal(userId: string, programExerciseId: number, patch: StrengthPatch, today: string) {
  const read = await readSlot(db, userId, programExerciseId);
  if (!read) return { error: "No such exercise in the athlete's programs. Read get_program for the programExerciseId." } as const;
  const history = await loggedSessions(db, userId, programExerciseId, 3);
  const plan = planStrengthFix(read.slot, patch, heaviest(history.slice(0, 2)));
  if ("error" in plan) return { error: plan.error } as const;
  const { step, all } = await engineSteps(userId, read.programId, read.slot);
  const refused = engineRefusal(plan, all, read.slot.exerciseName) ?? (await removeRefusal(db, userId, plan));
  if (refused) return { error: refused } as const;

  const [injuries, coming] = await Promise.all([listInjuries(userId, false), comingSessions(userId, read.programId, today)]);
  const data = [engineLine(step), ...history.map((h) => loggedLine(h, dateLabel(h.date, "EEE d MMM")))];
  for (const i of injuries.filter((x) => x.status === "active").slice(0, 2)) {
    data.push(`Active injury · ${i.area}${i.side ? ` (${i.side})` : ""}${i.startedOn ? `, since ${dateLabel(i.startedOn, "EEE d MMM")}` : ""}`);
  }
  const gap = history[0] ? daysBetween(history[0].date, today) : null;
  if (gap != null && gap >= STRENGTH_BREAK_DAYS) data.push(`A break · ${gap} days since the last session`);
  const stays = staysLine(plan);
  if (stays) data.push(stays);

  // The card's lines in the shared shape of the chat cards (ChatCardLines): the changes are its steps.
  const warning = undoWarning(plan);
  const lines: ChatCardLines = { scope: scopeLine(read.programName, coming), steps: plan.lines, data, ...(warning && { warning }) };
  return {
    change: { programId: read.programId, programExerciseId, expectedVersion: read.version, patch },
    title: strengthFixTitle(read.slot.exerciseName, plan),
    lines,
  } as const;
}

/** Write a planned patch: the set fields, the new or removed last set with the sets after it, and the slot row. */
async function writePlan(tx: Tx, userId: string, programExerciseId: number, plan: FixPlan) {
  for (const { id, fields } of plan.updates) {
    const { weightKg, ...rest } = fields;
    await tx
      .update(programSets)
      .set({ ...rest, ...(weightKg !== undefined && { weightKg: weightKg == null ? null : weightKg.toString() }) })
      .where(eq(programSets.id, id));
  }
  // The sets after the last working set move one place, and the rows logged
  // against them in an open workout move with them, as the MCP set write does.
  for (const s of plan.shifts) {
    await tx.update(programSets).set({ setNumber: s.setNumber }).where(eq(programSets.id, s.id));
    await moveOpenSessionRows(tx, userId, s.id, s.setNumber);
  }
  if (plan.add) {
    // A copy of the last working set as it is after the updates above.
    const [src] = await tx.select().from(programSets).where(and(eq(programSets.id, plan.add.copyOf), isNull(programSets.deletedAt)));
    const { id: _id, ...copy } = src;
    void _id;
    await tx.insert(programSets).values({ ...copy, programExerciseId, setNumber: plan.add.setNumber, deletedAt: null });
  }
  if (plan.remove != null) {
    await tx.update(programSets).set({ deletedAt: new Date() }).where(eq(programSets.id, plan.remove));
  }
  const slot = { ...plan.slot, ...(plan.stamp && { progressionConfigAt: new Date() }) };
  if (Object.keys(slot).length) await tx.update(programExercises).set(slot).where(eq(programExercises.id, programExerciseId));
}

export type StrengthFixWrite = { programExerciseId: number; patch: StrengthPatch; expectedVersion?: number };

/**
 * Write one correction as one revision of its program. Planned again from the
 * rows as they are now, inside the write. `guard`: refuse when the engine now
 * moves the same way, as the card's check does (the chat's Apply). Throws
 * PlanNotFoundError, PlanConflictError, PlanStateError (the reason) or
 * LimitRefusedError.
 */
export async function writeStrengthFix(
  ctx: PlanWriteContext,
  input: StrengthFixWrite,
  limits: { lc: LimitContext; override: LimitOverride },
  opts: { guard?: boolean } = {},
) {
  const programId = await slotProgram(db, input.programExerciseId, ctx.userId);
  if (programId == null) throw new PlanNotFoundError({ type: "program", id: 0 });
  const scope = await programLimitScope(db, ctx.userId, programId);
  // Read before the write: the engine reads with its own connection.
  const before = opts.guard ? await readSlot(db, ctx.userId, input.programExerciseId) : null;
  const steps = before ? (await engineSteps(ctx.userId, programId, before.slot)).all : [];
  const { result, versions } = await planWrite(ctx, async (w) => {
    await w.touch({ type: "program", id: programId }, { expectedVersion: input.expectedVersion });
    const read = await readSlot(w.tx, ctx.userId, input.programExerciseId);
    if (!read) throw new PlanNotFoundError({ type: "program", id: programId });
    const last = await loggedSessions(w.tx, ctx.userId, input.programExerciseId, 2);
    const plan = planStrengthFix(read.slot, input.patch, heaviest(last));
    if ("error" in plan) throw new PlanStateError(plan.error);
    if (opts.guard) {
      const refused = engineRefusal(plan, steps, read.slot.exerciseName);
      if (refused) throw new PlanStateError(refused);
    }
    const busy = await removeRefusal(w.tx, ctx.userId, plan);
    if (busy) throw new PlanStateError(busy);
    const { check, unusedOverrides } = await withLimits(w, limits.lc, scope, limits.override, () => writePlan(w.tx, ctx.userId, input.programExerciseId, plan));
    return { plan, check, unusedOverrides };
  });
  return { ...result, programId, programVersion: versions.get(versionKey({ type: "program", id: programId })) };
}
