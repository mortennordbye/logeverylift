/**
 * The write of one program exercise slot: add, update (fields and the full
 * set list) or remove, or the order of a program's slots. Server-only. MCP `edit_program_exercise` writes
 * through it, and the coach chat's program card will too, so a change from
 * either is checked, stored and refused the same way.
 *
 * The caller checks its own arguments and turns a step tree or a test
 * template into `sets`; this file owns ownership, the training limits, the set
 * diff and the step rules. Errors are typed: PlanNotFoundError (its message
 * names what is missing), PlanConflictError, PlanStateError (a refusal the
 * user or model can act on), LimitRefusedError and OpenWorkoutError.
 */

import { db } from "@/db";
import { exercises, programExercises, programSets, programs } from "@/db/schema";
import { periodizationShare } from "@/lib/periodization-sync";
import { liveProgramExercises, liveProgramSets, livePrograms } from "@/lib/plan-live";
import {
  OpenWorkoutError,
  PlanNotFoundError,
  PlanStateError,
  moveOpenSessionRows,
  openWorkoutOn,
  planWrite,
  snapshotProgram,
  softDeleteSlot,
  versionKey,
  type PlanWriteContext,
  type PlanWriteSession,
  type Tx,
} from "@/lib/plan-revisions";
import { StepRowsError, assertNewWorkSteps, heldStepKeys, settleStepRows } from "@/lib/program-steps-db";
import { programLimitScope, withLimits, type LimitContext, type LimitOverride } from "@/lib/training-limits";
import { reanchoredPeaks } from "@/lib/utils/periodization";
import { matchSets, type ProgramSnapshot } from "@/lib/utils/plan-revisions";
import {
  MAX_BACKOFF_AFTER,
  MAX_BACKOFF_PCT,
  MAX_REQUIRED_HITS,
  MIN_BACKOFF_AFTER,
  MIN_BACKOFF_PCT,
  MIN_REQUIRED_HITS,
  PROGRESSION_ADVANCES,
  PROGRESSION_READINESSES,
  PROGRESSION_REGRESSES,
  PROGRESSION_SCOPES,
  judgingRuleChanged,
  type ProgressionAdvance,
} from "@/lib/utils/progression";
import type { LimitCheck, LimitRule } from "@/lib/utils/training-limits";
import { inclinePercentSchema, programStepFieldsSchema, type Workout } from "@/lib/utils/workout-steps";
import { REP_RANGE_MESSAGE, repRangeIsWellFormed } from "@/lib/validators/workout";
import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";
import { z } from "zod";

/**
 * The retired mode values. Still accepted so an agent mid-conversation does not
 * start failing, and mapped onto the advance axis on the way in; nothing reads
 * the column any more. Do not add to this list — new schemes are axis values.
 */
export const PROGRESSION_MODES = [
  "none",
  "manual",
  "weight",
  "smart",
  "double",
  "reps",
  "time",
  "distance",
] as const;

const ADVANCE_FOR_LEGACY_MODE: Record<
  (typeof PROGRESSION_MODES)[number],
  ProgressionAdvance
> = {
  none: "none",
  manual: "manual",
  weight: "load",
  // D-4: smart is retired as a scheme and becomes plain load progression.
  smart: "load",
  double: "double",
  reps: "reps",
  time: "duration",
  distance: "distance",
};

// Planned-set shape shared by the add/update paths of edit_program_exercise.
// Strict: a key the shape does not know fails the call by name. Zod's default
// strips it, and the model was told a write worked when part of it was lost.
// The ranges match the app's own set validators (validators/workout.ts).
export const setShape = z
  .object({
    // The stored set this entry updates. Without it, the entry updates the
    // stored set at the same setNumber (docs/plans/revisions.md, 2.3).
    id: z.number().int().positive().optional(),
    setNumber: z.number().int().positive(),
    targetReps: z.number().int().positive().nullable().optional(),
    repRangeMin: z.number().int().positive().max(1000).nullable().optional(),
    repRangeMax: z.number().int().positive().max(1000).nullable().optional(),
    targetRir: z.number().int().min(0).max(5).nullable().optional(),
    weightKg: z.number().nonnegative().max(9999).nullable().optional(),
    durationSeconds: z.number().int().positive().nullable().optional(),
    distanceMeters: z.number().int().positive().nullable().optional(),
    inclinePercent: inclinePercentSchema.nullable().optional(),
    targetHeartRateZone: z.number().int().min(1).max(5).nullable().optional(),
    sessionRole: z.enum(["work"]).nullable().optional(),
    startDelaySeconds: z.number().int().min(0).max(60).nullable().optional(),
    restTimeSeconds: z.number().int().nonnegative().optional(),
    setType: z.enum(["working", "warmup"]).optional(),
  })
  // Endurance step fields (docs/plans/one-program-model.md); the rules across
  // steps are checked on the whole exercise after the write.
  .extend(programStepFieldsSchema.shape)
  .strict()
  .refine(repRangeIsWellFormed, { message: REP_RANGE_MESSAGE, path: ["repRangeMin"] });

export type SetInput = z.infer<typeof setShape>;

/** The slot fields add and update take, besides the exercise and the sets. */
export const slotFieldsShape = {
  orderIndex: z.number().int().nonnegative().optional(),
  notes: z.string().max(1000).nullable().optional(),
  progressionMode: z.enum(PROGRESSION_MODES).optional(),
  progressionAdvance: z.enum(PROGRESSION_ADVANCES).optional(),
  progressionScope: z.enum(PROGRESSION_SCOPES).optional(),
  progressionRegress: z.enum(PROGRESSION_REGRESSES).optional(),
  progressionBackoffPct: z
    .number()
    .int()
    .min(MIN_BACKOFF_PCT)
    .max(MAX_BACKOFF_PCT)
    .optional(),
  progressionBackoffAfter: z
    .number()
    .int()
    .min(MIN_BACKOFF_AFTER)
    .max(MAX_BACKOFF_AFTER)
    .optional(),
  progressionReadiness: z.enum(PROGRESSION_READINESSES).optional(),
  // decimal(4,2) column: max is 99.99 — 100 would overflow and throw.
  overloadIncrementKg: z.number().min(0).max(99.99).nullable().optional(),
  overloadIncrementReps: z.number().int().min(0).max(100).optional(),
  // Sessions at target before a bump is suggested; null = shared default.
  progressionRequiredHits: z
    .number()
    .int()
    .min(MIN_REQUIRED_HITS)
    .max(MAX_REQUIRED_HITS)
    .nullable()
    .optional(),
  // When true, accepting a bump also rewrites this slot's planned sets.
  progressionApplyToPlan: z.boolean().optional(),
  // Swim slots: pool length in metres (25 yd = 22.86).
  poolLengthM: z.number().min(10).max(100).nullable().optional(),
};

/** A full set list: unique set numbers, and each stored set named once. */
export const setsSchema = z
  .array(setShape)
  .max(50)
  .refine(
    (arr) => new Set(arr.map((s) => s.setNumber)).size === arr.length,
    { message: "setNumber values must be unique within sets" },
  )
  .refine(
    (arr) => {
      const ids = arr.map((s) => s.id).filter((id) => id != null);
      return new Set(ids).size === ids.length;
    },
    { message: "set ids must be unique within sets" },
  );

export type SlotFields = z.infer<z.ZodObject<typeof slotFieldsShape>> & {
  /** The slot's ride or run test, from a step tree. Undefined leaves it. */
  rideTest?: Workout["test"] | null;
  /** The slot's full set list (see setsSchema). Undefined leaves the sets. */
  sets?: SetInput[];
};

export type ProgramExerciseEdit =
  | ({ operation: "add"; programId: number; exerciseId: number } & SlotFields)
  | ({ operation: "update"; programExerciseId: number; exerciseId?: number } & SlotFields)
  | { operation: "remove"; programExerciseId: number }
  /** `order`: the ids of every live slot of the program, in their new order. */
  | { operation: "reorder"; programId: number; order: number[] };

export type ProgramExerciseWriteOptions = {
  /** The program's version the change was based on. */
  expectedVersion?: number;
  lc: LimitContext;
  override: LimitOverride;
  /** Check the change and build its result, then roll it all back. */
  dryRun?: boolean;
  /** Refuse a remove or an exercise swap while a workout is in progress on the program. */
  refuseOpenWorkout?: boolean;
  /** Refuse a set list that only changes working weight or reps: that is the strength card's change. */
  guardEngine?: boolean;
};

export type ProgramExerciseWriteResult = {
  programId: number;
  /** The slot written: the new one on add. Null on reorder. */
  programExerciseId: number | null;
  /** The program's version after the write. Not set on a dry run. */
  programVersion?: number;
  /** The new slot row, on add. */
  added: typeof programExercises.$inferSelect | null;
  /** What the training limits found. Null on remove and reorder, which they do not check. */
  check: LimitCheck | null;
  unusedOverrides: LimitRule[];
  /** The program as the revision system stores it, before and after the write. */
  before: ProgramSnapshot;
  after: ProgramSnapshot;
};

/**
 * The refusal for a write to zone or rest on a set the weekly sync owns: a
 * "work" set with a peak anchor (docs/plans/ai-coach.md, 2.2).
 */
export const SYNC_OWNED_REFUSAL =
  "The weekly sync sets targetHeartRateZone and restTimeSeconds on this set from the block phase (it is a 'work' set with a peak anchor). To set them yourself, send sessionRole: null for this set: the sync then leaves its zone and rest alone, and still scales its distance or duration.";

/** The refusal for a set list that only corrects working weight or reps (guardEngine). */
export const ENGINE_GUARD_REFUSAL =
  "This set list only changes the working weight or reps. The progression engine owns those values: propose the change with propose_strength_fix, which restarts the engine's window. Use a set list for a new set scheme, such as a pyramid or more sets.";

/** A slot or an exercise the caller cannot reach; the message names which, as MCP says it. */
export class SlotNotFoundError extends PlanNotFoundError {
  constructor(message: "Exercise slot not found" | "Exercise not found") {
    super({ type: "program", id: 0 });
    this.message = message;
  }
}

/** Thrown at the end of a dry run's transaction so nothing of it is stored. */
class DryRunDone extends Error {
  constructor(readonly result: unknown) {
    super("dry run");
  }
}

function setValues(programExerciseId: number, s: SetInput) {
  return {
    programExerciseId,
    setNumber: s.setNumber,
    targetReps: s.targetReps ?? null,
    repRangeMin: s.repRangeMin ?? null,
    repRangeMax: s.repRangeMax ?? null,
    targetRir: s.targetRir ?? null,
    weightKg: s.weightKg != null ? s.weightKg.toString() : null,
    durationSeconds: s.durationSeconds ?? null,
    distanceMeters: s.distanceMeters ?? null,
    inclinePercent: s.inclinePercent ?? null,
    targetHeartRateZone: s.targetHeartRateZone ?? null,
    sessionRole: s.sessionRole ?? null,
    startDelaySeconds: s.startDelaySeconds ?? null,
    restTimeSeconds: s.restTimeSeconds ?? 0,
    setType: s.setType ?? "working",
    stepKind: s.stepKind ?? null,
    endsOnLap: s.endsOnLap ?? false,
    targets: s.targets ?? null,
    cadenceLow: s.cadenceLow ?? null,
    cadenceHigh: s.cadenceHigh ?? null,
    blockId: s.blockId ?? null,
    blockRound: s.blockRound ?? null,
    stroke: s.stroke ?? null,
    equipment: s.equipment ?? null,
    sendOffSeconds: s.sendOffSeconds ?? null,
    note: s.note ?? null,
    ramp: s.ramp ?? null,
    free: s.free ?? false,
    outdoorTarget: s.outdoorTarget ?? null,
    beltKmh: s.beltKmh ?? null,
  };
}

/** Returns the owning userId for a live program exercise, or null if not found. */
export async function programExerciseOwner(programExerciseId: number) {
  const [row] = await db
    .select({ userId: programs.userId, programId: programs.id })
    .from(programExercises)
    .innerJoin(programs, eq(programs.id, programExercises.programId))
    .where(and(eq(programExercises.id, programExerciseId), liveProgramExercises, livePrograms))
    .limit(1);
  return row ?? null;
}

/**
 * Number a program's slots 0, 1, 2... in the given order, in one transaction.
 * An id that is not a slot of the program is left alone.
 */
export async function setSlotOrder(tx: Tx, programId: number, orderedIds: number[]) {
  for (const [index, id] of orderedIds.entries()) {
    await tx
      .update(programExercises)
      .set({ orderIndex: index })
      .where(and(eq(programExercises.id, id), eq(programExercises.programId, programId)));
  }
}

/** The program's live slot ids in their order. */
const liveSlotIds = async (tx: Tx, programId: number) =>
  (
    await tx
      .select({ id: programExercises.id })
      .from(programExercises)
      .where(and(eq(programExercises.programId, programId), liveProgramExercises))
      .orderBy(asc(programExercises.orderIndex), asc(programExercises.id))
  ).map((s) => s.id);

/** Refuses an exercise that is neither built in nor the user's own. */
async function assertExerciseAccess(userId: string, exerciseId: number) {
  const [ex] = await db
    .select({ id: exercises.id })
    .from(exercises)
    .where(and(eq(exercises.id, exerciseId), or(isNull(exercises.userId), eq(exercises.userId, userId))))
    .limit(1);
  if (!ex) throw new SlotNotFoundError("Exercise not found");
}

type WorkingSet = { setType: string; weightKg: number | null; targetReps: number | null };

/**
 * How a new set list changes the working sets, for guardEngine: "weightReps"
 * when the list keeps its set types in order and the working sets take one
 * new weight and rep count (what the strength card writes), "scheme" when the
 * set types change or the working sets differ from each other (a pyramid), or
 * null when no working weight or reps change.
 */
export function workingSetChange(old: WorkingSet[], next: WorkingSet[]): "weightReps" | "scheme" | null {
  const types = (l: WorkingSet[]) => l.map((s) => s.setType).join(",");
  if (types(old) !== types(next)) return "scheme";
  const changed = next.some(
    (s, i) => s.setType === "working" && (s.weightKg !== old[i].weightKg || s.targetReps !== old[i].targetReps),
  );
  if (!changed) return null;
  const working = next.filter((s) => s.setType === "working");
  const uniform = working.every((s) => s.weightKg === working[0].weightKg && s.targetReps === working[0].targetReps);
  return uniform ? "weightReps" : "scheme";
}

/**
 * Run the write as one revision of its program, with its snapshot before and
 * after. On a dry run the transaction rolls back after the snapshot.
 */
async function programWrite<T>(
  ctx: PlanWriteContext,
  programId: number,
  opts: ProgramExerciseWriteOptions,
  fn: (w: PlanWriteSession) => Promise<T>,
): Promise<{ result: T; before: ProgramSnapshot; after: ProgramSnapshot; programVersion?: number }> {
  try {
    const { result, versions } = await planWrite(ctx, async (w) => {
      await w.touch({ type: "program", id: programId }, { expectedVersion: opts.expectedVersion });
      const before = await snapshotProgram(w.tx, programId);
      const result = await fn(w);
      const after = await snapshotProgram(w.tx, programId);
      if (opts.dryRun) throw new DryRunDone({ result, before, after });
      return { result, before, after };
    });
    return { ...result, programVersion: versions.get(versionKey({ type: "program", id: programId })) };
  } catch (e) {
    if (e instanceof DryRunDone) return e.result as { result: T; before: ProgramSnapshot; after: ProgramSnapshot };
    // A step rule the slot breaks after the write: a refusal the caller can show.
    if (e instanceof StepRowsError) throw new PlanStateError(e.message);
    throw e;
  }
}

/**
 * Write one change to a program's exercise slots as one revision of the
 * program. See the file comment for the errors it throws.
 */
export async function writeProgramExercise(
  ctx: PlanWriteContext,
  edit: ProgramExerciseEdit,
  opts: ProgramExerciseWriteOptions,
): Promise<ProgramExerciseWriteResult> {
  const userId = ctx.userId;

  if (edit.operation === "add") {
    const { programId, exerciseId } = edit;
    await assertExerciseAccess(userId, exerciseId);
    // Step input (sets with stepKind) takes the strict work step check.
    const stepInput = edit.sets?.some((s) => s.stepKind != null) ?? false;
    const scope = await programLimitScope(db, userId, programId);
    // Insert the slot and its sets atomically — a failed sets insert must
    // not leave a slot with no sets.
    const r = await programWrite(ctx, programId, opts, async (w) => {
      const tx = w.tx;
      return withLimits(w, opts.lc, scope, opts.override, async () => {
        // At the end, or at the given place with the slots from there one down.
        const existing = await liveSlotIds(tx, programId);
        const orderIndex = Math.min(edit.orderIndex ?? existing.length, existing.length);
        const [inserted] = await tx
          .insert(programExercises)
          .values({
            programId,
            exerciseId,
            orderIndex,
            notes: edit.notes ?? null,
            progressionMode: edit.progressionMode ?? "manual",
            // The axis wins when both are given; the mode is the fallback
            // for an agent working from the older tool description.
            progressionAdvance:
              edit.progressionAdvance ??
              ADVANCE_FOR_LEGACY_MODE[edit.progressionMode ?? "manual"],
            ...(edit.progressionScope != null
              ? { progressionScope: edit.progressionScope }
              : {}),
            ...(edit.progressionRegress != null
              ? { progressionRegress: edit.progressionRegress }
              : {}),
            ...(edit.progressionBackoffPct != null
              ? { progressionBackoffPct: edit.progressionBackoffPct }
              : {}),
            ...(edit.progressionBackoffAfter != null
              ? { progressionBackoffAfter: edit.progressionBackoffAfter }
              : {}),
            ...(edit.progressionReadiness != null
              ? { progressionReadiness: edit.progressionReadiness }
              : {}),
            overloadIncrementKg:
              edit.overloadIncrementKg != null
                ? edit.overloadIncrementKg.toString()
                : null,
            overloadIncrementReps: edit.overloadIncrementReps ?? 0,
            progressionRequiredHits: edit.progressionRequiredHits ?? null,
            progressionApplyToPlan: edit.progressionApplyToPlan ?? false,
            poolLengthM: edit.poolLengthM ?? null,
            ...(edit.rideTest !== undefined && { rideTest: edit.rideTest }),
          })
          .returning();
        if (orderIndex < existing.length) await setSlotOrder(tx, programId, existing.toSpliced(orderIndex, 0, inserted.id));
        if (edit.sets && edit.sets.length > 0) {
          await tx
            .insert(programSets)
            .values(edit.sets.map((s) => setValues(inserted.id, s)));
        }
        await settleStepRows(tx, inserted.id);
        // Every step of a new slot is new input (docs/plans/strict-targets.md, decision 3).
        if (stepInput) await assertNewWorkSteps(tx, inserted.id, new Set());
        return inserted;
      });
    });
    return {
      programId,
      programExerciseId: r.result.result.id,
      programVersion: r.programVersion,
      added: r.result.result,
      check: r.result.check,
      unusedOverrides: r.result.unusedOverrides,
      before: r.before,
      after: r.after,
    };
  }

  if (edit.operation === "remove") {
    const { programExerciseId } = edit;
    const owner = await programExerciseOwner(programExerciseId);
    if (!owner || owner.userId !== userId) throw new SlotNotFoundError("Exercise slot not found");
    // Soft: logged sets keep their link, and a restore brings it back.
    const r = await programWrite(ctx, owner.programId, opts, async (w) => {
      if (opts.refuseOpenWorkout && (await openWorkoutOn(w.tx, userId, [owner.programId]))) throw new OpenWorkoutError();
      await softDeleteSlot(w.tx, programExerciseId);
    });
    return { programId: owner.programId, programExerciseId, programVersion: r.programVersion, added: null, check: null, unusedOverrides: [], before: r.before, after: r.after };
  }

  if (edit.operation === "reorder") {
    const { programId, order } = edit;
    const r = await programWrite(ctx, programId, opts, async (w) => {
      const live = await liveSlotIds(w.tx, programId);
      const known = new Set(live);
      if (order.length !== live.length || new Set(order).size !== order.length || order.some((id) => !known.has(id))) {
        throw new PlanStateError(`order must name every exercise slot of the program once. Its programExerciseIds now, in order: ${live.join(", ")}`);
      }
      await setSlotOrder(w.tx, programId, order);
    });
    return { programId, programExerciseId: null, programVersion: r.programVersion, added: null, check: null, unusedOverrides: [], before: r.before, after: r.after };
  }

  // update
  const { programExerciseId } = edit;
  const owner = await programExerciseOwner(programExerciseId);
  if (!owner || owner.userId !== userId) throw new SlotNotFoundError("Exercise slot not found");
  const [current] = await db
    .select({
      exerciseId: programExercises.exerciseId,
      progressionAdvance: programExercises.progressionAdvance,
      progressionScope: programExercises.progressionScope,
      progressionRequiredHits: programExercises.progressionRequiredHits,
    })
    .from(programExercises)
    .where(and(eq(programExercises.id, programExerciseId), liveProgramExercises));

  // The same check as add: a slot may only point at a built-in
  // exercise or one of the user's own.
  const swap = edit.exerciseId !== undefined && edit.exerciseId !== current.exerciseId;
  if (swap) await assertExerciseAccess(userId, edit.exerciseId!);

  const peUpdates: Record<string, unknown> = {};
  if (edit.exerciseId !== undefined) {
    peUpdates.exerciseId = edit.exerciseId;
    // A learned stack describes the old exercise's machine.
    if (swap) peUpdates.weightStack = null;
  }
  if (edit.orderIndex !== undefined) peUpdates.orderIndex = edit.orderIndex;
  if (edit.notes !== undefined) peUpdates.notes = edit.notes;
  if (edit.progressionMode !== undefined) {
    peUpdates.progressionMode = edit.progressionMode;
    peUpdates.progressionAdvance =
      ADVANCE_FOR_LEGACY_MODE[edit.progressionMode];
  }
  // After the mode, so an agent that sends both gets the axis it asked
  // for rather than the one derived from the value it sent for parity.
  if (edit.progressionAdvance !== undefined)
    peUpdates.progressionAdvance = edit.progressionAdvance;
  if (edit.progressionScope !== undefined)
    peUpdates.progressionScope = edit.progressionScope;
  if (edit.progressionRegress !== undefined)
    peUpdates.progressionRegress = edit.progressionRegress;
  if (edit.progressionBackoffPct !== undefined)
    peUpdates.progressionBackoffPct = edit.progressionBackoffPct;
  if (edit.progressionBackoffAfter !== undefined)
    peUpdates.progressionBackoffAfter = edit.progressionBackoffAfter;
  if (edit.progressionReadiness !== undefined)
    peUpdates.progressionReadiness = edit.progressionReadiness;
  if (edit.overloadIncrementKg !== undefined)
    peUpdates.overloadIncrementKg =
      edit.overloadIncrementKg != null
        ? edit.overloadIncrementKg.toString()
        : null;
  if (edit.overloadIncrementReps !== undefined)
    peUpdates.overloadIncrementReps = edit.overloadIncrementReps;
  if (edit.progressionRequiredHits !== undefined)
    peUpdates.progressionRequiredHits = edit.progressionRequiredHits;
  if (edit.progressionApplyToPlan !== undefined)
    peUpdates.progressionApplyToPlan = edit.progressionApplyToPlan;
  if (edit.poolLengthM !== undefined) peUpdates.poolLengthM = edit.poolLengthM;
  if (edit.rideTest !== undefined) peUpdates.rideTest = edit.rideTest;
  // E-13, as in setProgramExerciseProgression: an agent changing how
  // sessions are judged restarts the window just as the sheet does.
  if (current && judgingRuleChanged(current, peUpdates)) {
    peUpdates.progressionConfigAt = new Date();
  }

  const sets = edit.sets;
  // Step input (sets with stepKind) takes the strict work step check. Plain
  // sets that the app turns into steps do not: that is the app's conversion,
  // as for an old program (docs/plans/strict-targets.md, decision 3).
  const stepInput = sets?.some((s) => s.stepKind != null) ?? false;
  // The steps held before the weekly sync below can rewrite their zones:
  // the model read them that way (get_program does not sync).
  const heldBeforeSync = stepInput ? await heldStepKeys(db, programExerciseId) : null;
  // Before the transaction: the share runs a due weekly sync, which
  // rewrites this slot's sets, and the replace below must read them after.
  // A dry run reads the share without the sync, which writes outside it.
  const share = sets !== undefined ? await periodizationShare(owner.programId, userId, { sync: !opts.dryRun }) : 1;

  // The slot edits and the set diff in one transaction, as one revision.
  const scope = await programLimitScope(db, userId, owner.programId);
  const r = await programWrite(ctx, owner.programId, opts, async (w) => {
    const tx = w.tx;
    if (opts.refuseOpenWorkout && swap && (await openWorkoutOn(tx, userId, [owner.programId]))) throw new OpenWorkoutError();
    return withLimits(w, opts.lc, scope, opts.override, async () => {
      if (Object.keys(peUpdates).length > 0) {
        await tx
          .update(programExercises)
          .set(peUpdates)
          .where(eq(programExercises.id, programExerciseId));
      }
      if (sets === undefined) {
        await settleStepRows(tx, programExerciseId);
        return;
      }
      // The steps held before this write: the strict check leaves
      // them as they are, so an old program still takes a small edit.
      const held = stepInput ? new Set([...(heldBeforeSync ?? []), ...(await heldStepKeys(tx, programExerciseId))]) : null;
      // Matched by id, then by set number, and updated in place, so ids
      // stay and logged rows keep their link (docs/plans/revisions.md,
      // 2.3). The anchors and the role carry over from the matched set,
      // re-derived the way an edit in the app re-derives them (PZ-36).
      const old = await tx
        .select({
          id: programSets.id,
          setNumber: programSets.setNumber,
          distanceMeters: programSets.distanceMeters,
          durationSeconds: programSets.durationSeconds,
          peakDistanceMeters: programSets.peakDistanceMeters,
          peakDurationSeconds: programSets.peakDurationSeconds,
          sessionRole: programSets.sessionRole,
          targetHeartRateZone: programSets.targetHeartRateZone,
          restTimeSeconds: programSets.restTimeSeconds,
          setType: programSets.setType,
          weightKg: programSets.weightKg,
          targetReps: programSets.targetReps,
        })
        .from(programSets)
        .where(and(eq(programSets.programExerciseId, programExerciseId), liveProgramSets));
      const match = matchSets(old, sets);
      if ("error" in match) {
        // Throw, so the slot edits above roll back with it and no
        // revision or version step is stored for a refused call.
        throw new PlanStateError(match.error);
      }
      // A swap starts the new exercise's own history, so its weights are free to set.
      if (opts.guardEngine && !swap) {
        const bySetNumber = <T extends { setNumber: number }>(l: T[]) => [...l].sort((a, b) => a.setNumber - b.setNumber);
        const change = workingSetChange(
          bySetNumber(old).map((s) => ({ setType: s.setType, weightKg: s.weightKg == null ? null : Number(s.weightKg), targetReps: s.targetReps })),
          bySetNumber(sets).map((s) => ({ setType: s.setType ?? "working", weightKg: s.weightKg ?? null, targetReps: s.targetReps ?? null })),
        );
        if (change === "weightReps") throw new PlanStateError(ENGINE_GUARD_REFUSAL);
        // A new set scheme: the sessions before it no longer say what the
        // engine should build from, as the strength card's stamp does.
        if (change === "scheme") {
          await tx.update(programExercises).set({ progressionConfigAt: new Date() }).where(eq(programExercises.id, programExerciseId));
        }
      }
      const oldById = new Map(old.map((o) => [o.id, o]));
      for (const { id, input: s } of match.updates) {
        const row = setValues(programExerciseId, s);
        const prev = oldById.get(id)!;
        const mode =
          row.distanceMeters != null ? "distance" : row.durationSeconds != null ? "duration" : null;
        const peaks = mode ? reanchoredPeaks(prev, row, mode, share) : null;
        // A role sent in the input wins; without one the old set's is kept.
        const sessionRole = s.sessionRole !== undefined ? row.sessionRole : prev.sessionRole;
        // Zone and rest on a "work" set with a peak anchor are the
        // weekly sync's (docs/plans/ai-coach.md, 2.2): a different value
        // is refused, an omitted one keeps the sync's.
        const syncOwned =
          sessionRole === "work" && (prev.peakDistanceMeters != null || prev.peakDurationSeconds != null);
        if (syncOwned) {
          if (
            (s.targetHeartRateZone !== undefined && s.targetHeartRateZone !== prev.targetHeartRateZone) ||
            (s.restTimeSeconds !== undefined && s.restTimeSeconds !== prev.restTimeSeconds)
          ) {
            throw new PlanStateError(`Set ${s.setNumber}: ${SYNC_OWNED_REFUSAL}`);
          }
          row.targetHeartRateZone = prev.targetHeartRateZone;
          row.restTimeSeconds = prev.restTimeSeconds;
        }
        await tx
          .update(programSets)
          // A round of a repeat block never ramps with the weekly
          // sync: its rounds must stay the same (one-program-model, 2).
          .set({ ...row, ...(row.blockId != null ? { peakDistanceMeters: null, peakDurationSeconds: null } : (peaks ?? {})), sessionRole })
          .where(eq(programSets.id, id));
        if (prev.setNumber !== row.setNumber) await moveOpenSessionRows(tx, userId, id, row.setNumber);
      }
      if (match.inserts.length > 0) {
        await tx
          .insert(programSets)
          .values(match.inserts.map((s) => setValues(programExerciseId, s)));
      }
      if (match.deletes.length > 0) {
        await tx
          .update(programSets)
          .set({ deletedAt: new Date() })
          .where(inArray(programSets.id, match.deletes));
      }
      await settleStepRows(tx, programExerciseId);
      if (held) await assertNewWorkSteps(tx, programExerciseId, held);
    });
  });
  return {
    programId: owner.programId,
    programExerciseId,
    programVersion: r.programVersion,
    added: null,
    check: r.result.check,
    unusedOverrides: r.result.unusedOverrides,
    before: r.before,
    after: r.after,
  };
}
