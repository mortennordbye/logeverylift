"use server";

/**
 * Programs Server Actions
 *
 * CRUD operations for workout programs, their exercise slots, and planned sets.
 */

import { db } from "@/db";
import { exercises, programExercises, programSets, programs, workoutSessions, workoutSets } from "@/db/schema";
import { periodizationShare } from "@/lib/periodization-sync";
import { liveProgramExercises, liveProgramSets, livePrograms, listedPrograms } from "@/lib/plan-live";
import {
  OpenWorkoutError,
  PlanNotFoundError,
  deletePrograms,
  flushSetWrites,
  planWrite,
  setProgram,
  slotProgram,
  softDeleteSlot,
  type Tx,
} from "@/lib/plan-revisions";
import type { PlanWriter } from "@/db/schema";
import { exerciseTypeFromPattern, programOverrideForRole } from "@/lib/utils/exercise-type";
import { reanchoredPeaks } from "@/lib/utils/periodization";
import { warmupRamp } from "@/lib/utils/plates";
import { judgingRuleChanged, type ProgressionAdvance } from "@/lib/utils/progression";
import { ForbiddenError, assertOwner, requireSession } from "@/lib/utils/session";
import { FORGOTTEN_STACK } from "@/lib/utils/weight-stacks";
import {
  addExerciseToProgramSchema,
  addProgramSetSchema,
  addWarmupSetsSchema,
  applyProgressionToPlanSchema,
  createProgramSchema,
  deleteProgramSetSchema,
  importProgramSchema,
  removeExerciseFromProgramSchema,
  reorderProgramExercisesSchema,
  reorderProgramSetsSchema,
  setProgramExerciseApplyToPlanSchema,
  setProgramExerciseProgressionSchema,
  setProgramExerciseSetDefaultsSchema,
  setProgramExerciseSuppressEffortPromptSchema,
  setProgramExerciseTypeSchema,
  updateProgramExerciseNotesSchema,
  updateProgramSchema,
  updateProgramSetSchema,
} from "@/lib/validators/workout";
import type {
  ActionResult,
  ExportedProgram,
  ExportedPrograms,
  Program,
  ProgramExercise,
  ProgramSet,
  ProgramWithExercises,
} from "@/types/workout";
import { setSlotOrder } from "@/lib/program-exercise-write";
import { StepRowsError, settleStepRows } from "@/lib/program-steps-db";
import { stepFieldsOf } from "@/lib/utils/program-steps";
import { and, asc, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";

// ─────────────────────────────────────────────────────────────────────────────
// Writes through the revision layer (docs/plans/revisions.md, 2.2)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Run a write to one exercise slot inside the revision layer, so it makes a
 * revision of its program. Null when the slot is not the caller's live slot.
 */
async function writeSlot<T>(
  userId: string,
  programExerciseId: number,
  fn: (tx: Tx, programId: number) => Promise<T>,
  writer: PlanWriter = "user",
): Promise<{ programId: number; result: T } | null> {
  const programId = await slotProgram(db, programExerciseId, userId);
  if (programId == null) return null;
  const { result } = await planWrite({ userId, writer }, async (w) => {
    await w.touch({ type: "program", id: programId });
    const out = await fn(w.tx, programId);
    await settleStepRows(w.tx, programExerciseId);
    return out;
  });
  return { programId, result };
}

/** The same for a write to a whole program. Null when it is not the caller's live program. */
async function writeProgram<T>(
  userId: string,
  programId: number,
  fn: (tx: Tx) => Promise<T>,
): Promise<{ result: T } | null> {
  try {
    const { result } = await planWrite({ userId, writer: "user" }, async (w) => {
      await w.touch({ type: "program", id: programId });
      return fn(w.tx);
    });
    return { result };
  } catch (e) {
    if (e instanceof PlanNotFoundError) return null;
    throw e;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Programs
// ─────────────────────────────────────────────────────────────────────────────

export async function getPrograms(): Promise<ActionResult<Program[]>> {
  const auth = await requireSession();
  try {
    const rows = await db
      .select()
      .from(programs)
      .where(and(eq(programs.userId, auth.user.id), listedPrograms))
      .orderBy(asc(programs.name));
    return { success: true, data: rows };
  } catch (err) {
    console.error("[getPrograms] failed", err);
    return { success: false, error: "Failed to load programs" };
  }
}

export async function getProgramWithExercises(
  programId: number,
): Promise<ActionResult<ProgramWithExercises>> {
  const auth = await requireSession();
  try {
    const program = await db.query.programs.findFirst({
      where: and(
        eq(programs.id, programId),
        eq(programs.userId, auth.user.id),
        livePrograms,
      ),
      with: {
        programExercises: {
          where: (pe, { isNull }) => isNull(pe.deletedAt),
          orderBy: (pe, { asc }) => [asc(pe.orderIndex)],
          with: {
            exercise: true,
            programSets: {
              where: (ps, { isNull }) => isNull(ps.deletedAt),
              orderBy: (ps, { asc }) => [asc(ps.setNumber)],
            },
          },
        },
      },
    });

    if (!program) {
      return { success: false, error: "Program not found" };
    }

    return { success: true, data: program as ProgramWithExercises };
  } catch (err) {
    console.error("[getProgramWithExercises] failed", err);
    return { success: false, error: "Failed to load program" };
  }
}

export async function getProgramsWithExercises(
  ids: number[],
): Promise<Record<number, ProgramWithExercises>> {
  if (ids.length === 0) return {};
  const auth = await requireSession();
  try {
    const rows = await db.query.programs.findMany({
      where: and(
        inArray(programs.id, ids),
        eq(programs.userId, auth.user.id),
        livePrograms,
      ),
      with: {
        programExercises: {
          where: (pe, { isNull }) => isNull(pe.deletedAt),
          orderBy: (pe, { asc }) => [asc(pe.orderIndex)],
          with: {
            exercise: true,
            programSets: {
              where: (ps, { isNull }) => isNull(ps.deletedAt),
              orderBy: (ps, { asc }) => [asc(ps.setNumber)],
            },
          },
        },
      },
    });
    return Object.fromEntries(rows.map((p) => [p.id, p as ProgramWithExercises]));
  } catch {
    return {};
  }
}

export async function createProgram(
  data: unknown,
): Promise<ActionResult<Program>> {
  const auth = await requireSession();

  const validation = createProgramSchema.safeParse(data);
  if (!validation.success) {
    return { success: false, error: "Invalid input" };
  }

  try {
    const { result: program } = await planWrite({ userId: auth.user.id, writer: "user" }, async (w) => {
      const [row] = await w.tx
        .insert(programs)
        .values({ ...validation.data, userId: auth.user.id })
        .returning();
      w.create({ type: "program", id: row.id });
      return row;
    });

    revalidatePath("/programs");
    return { success: true, data: program };
  } catch (err) {
    console.error("[createProgram] failed", err);
    return { success: false, error: "Failed to create program" };
  }
}

export async function updateProgram(
  data: unknown,
): Promise<ActionResult<void>> {
  const auth = await requireSession();

  const validation = updateProgramSchema.safeParse(data);
  if (!validation.success) {
    return { success: false, error: "Invalid input" };
  }

  try {
    const done = await writeProgram(auth.user.id, validation.data.id, (tx) =>
      tx.update(programs).set({ name: validation.data.name }).where(eq(programs.id, validation.data.id)),
    );
    if (!done) return { success: false, error: "Program not found" };

    revalidatePath("/programs");
    return { success: true, data: undefined };
  } catch (err) {
    console.error("[updateProgram] failed", err);
    return { success: false, error: "Failed to update program" };
  }
}

/**
 * Delete programs (softly: docs/plans/revisions.md, 2.3). They stay
 * restorable from Recently deleted, and logged sessions keep their link.
 * Refused while a workout in progress uses one of them.
 */
export async function deleteManyPrograms(
  programIds: number[],
): Promise<ActionResult<void>> {
  if (programIds.length === 0) return { success: true, data: undefined };
  const auth = await requireSession();
  try {
    const owned = await db
      .select({ id: programs.id })
      .from(programs)
      .where(and(inArray(programs.id, programIds), eq(programs.userId, auth.user.id), livePrograms));
    if (owned.length > 0) {
      await deletePrograms({ userId: auth.user.id, writer: "user" }, owned.map((p) => p.id));
    }
    revalidatePath("/programs");
    return { success: true, data: undefined };
  } catch (err) {
    if (err instanceof OpenWorkoutError) return { success: false, error: err.message };
    console.error("[deleteManyPrograms] failed", err);
    return { success: false, error: "Failed to delete" };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Program Exercises
// ─────────────────────────────────────────────────────────────────────────────

export async function addExerciseToProgram(
  data: unknown,
): Promise<ActionResult<ProgramExercise>> {
  const auth = await requireSession();
  return addProgramExercise(auth.user.id, data, true);
}

/**
 * `addExerciseToProgram` for the Add exercise screen of a workout: the same
 * write, with no revalidation. A Server Action that revalidates makes the
 * router drop every page it holds, the workout page the screen steps back to
 * included, which then showed its skeleton while it was fetched again. The
 * screen hands the new row to the workout list instead, and the workout
 * refreshes from the server once it shows (`addToWorkoutList` in
 * src/lib/utils/added-rows.ts, WorkoutSessionClient). That refresh drops every
 * other page the router holds, so none shows the program without the exercise.
 */
export async function addExerciseToWorkout(
  data: unknown,
): Promise<ActionResult<ProgramExercise>> {
  const auth = await requireSession();
  return addProgramExercise(auth.user.id, data, false);
}

async function addProgramExercise(
  userId: string,
  data: unknown,
  revalidate: boolean,
): Promise<ActionResult<ProgramExercise>> {
  try {
    const validation = addExerciseToProgramSchema.safeParse(data);
    if (!validation.success) {
      return { success: false, error: "Invalid input" };
    }
    const programId = validation.data.programId;

    const done = await writeProgram(userId, programId, async (tx) => {
      // Place at end if no orderIndex given
      if (validation.data.orderIndex === undefined) {
        const existing = await tx
          .select({ id: programExercises.id })
          .from(programExercises)
          .where(and(eq(programExercises.programId, programId), liveProgramExercises));
        validation.data.orderIndex = existing.length;
      }
      const [pe] = await tx
        .insert(programExercises)
        .values(validation.data as typeof programExercises.$inferInsert)
        .returning();
      return pe;
    });
    if (!done) return { success: false, error: "Program not found" };

    if (revalidate) {
      revalidatePath(`/programs/${programId}`);
      revalidatePath(`/programs/${programId}/workout`);
    }
    return { success: true, data: done.result };
  } catch (err) {
    console.error(revalidate ? "[addExerciseToProgram] failed" : "[addExerciseToWorkout] failed", err);
    return { success: false, error: "Failed to add exercise" };
  }
}

export async function removeExerciseFromProgram(
  programExerciseId: number,
  programId: number,
): Promise<ActionResult<void>> {
  const auth = await requireSession();
  const validation = removeExerciseFromProgramSchema.safeParse({
    programExerciseId,
    programId,
  });
  if (!validation.success) return { success: false, error: "Invalid input" };
  try {
    // Soft: logged sets keep their link, and the program's history can bring
    // the slot back with the same ids (docs/plans/revisions.md, 2.3).
    const done = await writeProgram(auth.user.id, validation.data.programId, async (tx) => {
      const [slot] = await tx
        .select({ id: programExercises.id })
        .from(programExercises)
        .where(
          and(
            eq(programExercises.id, validation.data.programExerciseId),
            eq(programExercises.programId, validation.data.programId),
            liveProgramExercises,
          ),
        );
      if (slot) await softDeleteSlot(tx, slot.id);
    });
    if (!done) return { success: false, error: "Program not found" };
    revalidatePath(`/programs/${validation.data.programId}`);
    return { success: true, data: undefined };
  } catch (err) {
    console.error("[removeExerciseFromProgram] failed", err);
    return { success: false, error: "Failed to remove exercise" };
  }
}

export async function updateProgramExerciseIncrement(
  programExerciseId: number,
  incrementKg: number | null,
): Promise<ActionResult<void>> {
  const auth = await requireSession();
  if (incrementKg != null && (incrementKg < 0 || incrementKg > 100)) {
    return { success: false, error: "Increment must be between 0 and 100 kg" };
  }
  try {
    const done = await writeSlot(auth.user.id, programExerciseId, (tx) =>
      tx
        .update(programExercises)
        // Null hands the step back to the automatic ladder.
        .set({ overloadIncrementKg: incrementKg == null ? null : incrementKg.toString() })
        .where(eq(programExercises.id, programExerciseId)),
    );
    if (!done) return { success: false, error: "Not found" };
    revalidatePath(`/programs/${done.programId}/workout/exercises/${programExerciseId}`);
    revalidatePath(`/programs/${done.programId}/exercises/${programExerciseId}`);
    return { success: true, data: undefined };
  } catch (err) {
    if (err instanceof StepRowsError) return { success: false, error: err.message };
    console.error("[updateProgramExerciseIncrement] failed", err);
    return { success: false, error: "Failed to update increment" };
  }
}

const clearWeightStackSchema = z.object({ programExerciseId: z.number().int().positive() });

/** Forget a learned stack pattern. The next custom weight teaches a new one. */
export async function clearWeightStack(data: unknown): Promise<ActionResult<void>> {
  const auth = await requireSession();
  const parsed = clearWeightStackSchema.safeParse(data);
  if (!parsed.success) {
    return {
      success: false,
      error: "Invalid input",
      fieldErrors: parsed.error.flatten().fieldErrors,
    };
  }
  const { programExerciseId } = parsed.data;
  try {
    const done = await writeSlot(auth.user.id, programExerciseId, (tx) =>
      tx
        .update(programExercises)
        .set({ weightStack: FORGOTTEN_STACK })
        .where(eq(programExercises.id, programExerciseId)),
    );
    assertOwner(done ? { userId: auth.user.id } : undefined, auth.user.id);
    revalidatePath(`/programs/${done!.programId}/workout/exercises/${programExerciseId}`);
    revalidatePath(`/programs/${done!.programId}/exercises/${programExerciseId}`);
    return { success: true, data: undefined };
  } catch (e) {
    if (e instanceof ForbiddenError) return { success: false, error: e.message };
    console.error("[clearWeightStack] failed", { programExerciseId }, e);
    return { success: false, error: "Failed to forget the stack" };
  }
}

/**
 * Set (or clear) the per-program exercise-type override. Pass null to clear it
 * and inherit the exercise's intrinsic type.
 */
export async function setProgramExerciseType(
  data: unknown,
): Promise<ActionResult<void>> {
  const auth = await requireSession();
  const validation = setProgramExerciseTypeSchema.safeParse(data);
  if (!validation.success) {
    return {
      success: false,
      error: "Invalid input",
      fieldErrors: validation.error.flatten().fieldErrors,
    };
  }
  const { programExerciseId, exerciseType } = validation.data;
  try {
    const done = await writeSlot(auth.user.id, programExerciseId, (tx) =>
      tx
        .update(programExercises)
        .set({ exerciseType })
        .where(eq(programExercises.id, programExerciseId)),
    );
    if (!done) {
      return { success: false, error: "Not found" };
    }
    revalidatePath(`/programs/${done.programId}/workout/exercises/${programExerciseId}`);
    revalidatePath(`/programs/${done.programId}/exercises/${programExerciseId}`);
    revalidatePath(`/programs/${done.programId}`);
    return { success: true, data: undefined };
  } catch (err) {
    console.error("[setProgramExerciseType] failed", err);
    return { success: false, error: "Failed to update exercise type" };
  }
}

/**
 * Set (or clear) the setup notes on a program exercise. Blank stores null.
 */
export async function updateProgramExerciseNotes(
  data: unknown,
): Promise<ActionResult<void>> {
  const auth = await requireSession();
  const validation = updateProgramExerciseNotesSchema.safeParse(data);
  if (!validation.success) {
    return {
      success: false,
      error: "Invalid input",
      fieldErrors: validation.error.flatten().fieldErrors,
    };
  }
  const { programExerciseId, notes } = validation.data;
  try {
    const done = await writeSlot(auth.user.id, programExerciseId, (tx) =>
      tx
        .update(programExercises)
        .set({ notes: notes === "" ? null : notes })
        .where(eq(programExercises.id, programExerciseId)),
    );
    if (!done) {
      return { success: false, error: "Not found" };
    }
    revalidatePath(`/programs/${done.programId}/workout/exercises/${programExerciseId}`);
    revalidatePath(`/programs/${done.programId}/exercises/${programExerciseId}`);
    revalidatePath(`/programs/${done.programId}`);
    return { success: true, data: undefined };
  } catch (err) {
    console.error("[updateProgramExerciseNotes] failed", err);
    return { success: false, error: "Failed to update notes" };
  }
}

/**
 * Opt in (or out of) rewriting the planned sets when a suggestion is accepted.
 */
export async function setProgramExerciseApplyToPlan(
  data: unknown,
): Promise<ActionResult<void>> {
  const auth = await requireSession();
  const validation = setProgramExerciseApplyToPlanSchema.safeParse(data);
  if (!validation.success) {
    return {
      success: false,
      error: "Invalid input",
      fieldErrors: validation.error.flatten().fieldErrors,
    };
  }
  const { programExerciseId, applyToPlan } = validation.data;
  try {
    const done = await writeSlot(auth.user.id, programExerciseId, (tx) =>
      tx
        .update(programExercises)
        .set({ progressionApplyToPlan: applyToPlan })
        .where(eq(programExercises.id, programExerciseId)),
    );
    if (!done) {
      return { success: false, error: "Not found" };
    }
    revalidatePath(`/programs/${done.programId}/workout/exercises/${programExerciseId}`);
    revalidatePath(`/programs/${done.programId}/exercises/${programExerciseId}`);
    return { success: true, data: undefined };
  } catch (err) {
    console.error("[setProgramExerciseApplyToPlan] failed", err);
    return { success: false, error: "Failed to update plan setting" };
  }
}

/**
 * Opt out (or back in) of the post-set effort prompt for this exercise slot.
 */
export async function setProgramExerciseSuppressEffortPrompt(
  data: unknown,
): Promise<ActionResult<void>> {
  const auth = await requireSession();
  const validation = setProgramExerciseSuppressEffortPromptSchema.safeParse(data);
  if (!validation.success) {
    return {
      success: false,
      error: "Invalid input",
      fieldErrors: validation.error.flatten().fieldErrors,
    };
  }
  const { programExerciseId, suppressEffortPrompt } = validation.data;
  try {
    const done = await writeSlot(auth.user.id, programExerciseId, (tx) =>
      tx
        .update(programExercises)
        .set({ progressionSuppressEffortPrompt: suppressEffortPrompt })
        .where(eq(programExercises.id, programExerciseId)),
    );
    if (!done) {
      return { success: false, error: "Not found" };
    }
    revalidatePath(`/programs/${done.programId}/workout/exercises/${programExerciseId}`);
    revalidatePath(`/programs/${done.programId}/exercises/${programExerciseId}`);
    return { success: true, data: undefined };
  } catch (err) {
    console.error("[setProgramExerciseSuppressEffortPrompt] failed", err);
    return { success: false, error: "Failed to update effort prompt setting" };
  }
}

/**
 * Write accepted progression suggestions into the planned sets, so the next
 * session opens at the new numbers.
 *
 * Only runs when the slot has opted in — the client gates on the same flag, but
 * a stale tab must not be able to move someone's plan after they switched it
 * off. Warm-up sets are filtered out server-side for the same reason: they
 * never carry a suggestion, so a request naming one is not something the UI
 * could have produced.
 */
export async function applyProgressionToPlan(
  data: unknown,
): Promise<ActionResult<void>> {
  const auth = await requireSession();
  const validation = applyProgressionToPlanSchema.safeParse(data);
  if (!validation.success) {
    return {
      success: false,
      error: "Invalid input",
      fieldErrors: validation.error.flatten().fieldErrors,
    };
  }
  const { programExerciseId, updates } = validation.data;

  try {
    const [slot] = await db
      .select({
        userId: programs.userId,
        programId: programs.id,
        applyToPlan: programExercises.progressionApplyToPlan,
      })
      .from(programExercises)
      .innerJoin(programs, eq(programs.id, programExercises.programId))
      .where(and(eq(programExercises.id, programExerciseId), liveProgramExercises, livePrograms))
      .limit(1);
    if (!slot || slot.userId !== auth.user.id) {
      return { success: false, error: "Not found" };
    }
    // Opted out since the page rendered — leaving the plan alone *is* the
    // requested state, so this is a success, not an error the user must act on.
    if (!slot.applyToPlan) return { success: true, data: undefined };

    // Every id must be a working set of this slot. Anything else is dropped
    // rather than trusted, so a tampered payload can't reach another program.
    const owned = await db
      .select({ id: programSets.id })
      .from(programSets)
      .where(
        and(
          eq(programSets.programExerciseId, programExerciseId),
          inArray(
            programSets.id,
            updates.map((u) => u.programSetId),
          ),
          eq(programSets.setType, "working"),
          liveProgramSets,
        ),
      );
    const ownedIds = new Set(owned.map((r) => r.id));
    const applicable = updates.filter((u) => ownedIds.has(u.programSetId));
    if (applicable.length === 0) {
      console.error("[applyProgressionToPlan] no applicable sets", {
        programExerciseId,
      });
      return { success: false, error: "Nothing to apply" };
    }

    // Writer "progression": the engine owns these numbers (audit section 8),
    // so a restore keeps them unless the user or an assistant moved them later.
    await writeSlot(
      auth.user.id,
      programExerciseId,
      async (tx) => {
        for (const u of applicable) {
          await tx
            .update(programSets)
            .set({
              // decimal(6,2): fix the scale here so float noise from the
              // increment rounding (32.500000000000004) never reaches the column.
              ...(u.weightKg !== undefined
                ? { weightKg: u.weightKg.toFixed(2) }
                : {}),
              ...(u.targetReps !== undefined ? { targetReps: u.targetReps } : {}),
              ...(u.durationSeconds !== undefined
                ? { durationSeconds: u.durationSeconds }
                : {}),
              ...(u.distanceMeters !== undefined
                ? { distanceMeters: u.distanceMeters }
                : {}),
            })
            .where(eq(programSets.id, u.programSetId));
        }
      },
      "progression",
    );

    // Deliberately not revalidating the live workout route: the caller already
    // holds the same values as a session override, so refreshing it mid-set
    // would re-render the list the lifter is touching for no visible change.
    // The plan views are what need to be correct next time they are opened.
    revalidatePath(`/programs/${slot.programId}/exercises/${programExerciseId}`);
    revalidatePath(`/programs/${slot.programId}`);
    return { success: true, data: undefined };
  } catch (err) {
    console.error("[applyProgressionToPlan] failed", { programExerciseId }, err);
    return { success: false, error: "Failed to update the plan" };
  }
}

export async function updateProgramExerciseIncrementReps(
  programExerciseId: number,
  incrementReps: number,
): Promise<ActionResult<void>> {
  const auth = await requireSession();
  if (!Number.isInteger(incrementReps) || incrementReps < 0 || incrementReps > 100) {
    return { success: false, error: "Increment must be a whole number between 0 and 100" };
  }
  try {
    const done = await writeSlot(auth.user.id, programExerciseId, (tx) =>
      tx
        .update(programExercises)
        .set({ overloadIncrementReps: incrementReps })
        .where(eq(programExercises.id, programExerciseId)),
    );
    if (!done) return { success: false, error: "Not found" };
    revalidatePath(`/programs/${done.programId}/workout/exercises/${programExerciseId}`);
    revalidatePath(`/programs/${done.programId}/exercises/${programExerciseId}`);
    return { success: true, data: undefined };
  } catch (err) {
    if (err instanceof StepRowsError) return { success: false, error: err.message };
    console.error("[updateProgramExerciseIncrementReps] failed", err);
    return { success: false, error: "Failed to update increment" };
  }
}

/**
 * The mode value that corresponds to an advance.
 *
 * `progression_mode` is retired and nothing reads it, but it is kept populated
 * for one release (E-12): program sharing and export both still emit it, and a
 * client or an export written before the axes existed has nothing else to read.
 * It is written here so those wire formats never go stale rather than because
 * the engine cares.
 */
/**
 * The inverse, for reading a payload written before the axes existed. Kept
 * beside its twin so the two cannot drift; migration 0051 applies the same
 * table to the rows already in the database.
 */
const ADVANCE_FOR_LEGACY_MODE: Record<string, ProgressionAdvance> = {
  none: "none",
  manual: "manual",
  weight: "load",
  // D-4: smart is retired and becomes plain load progression. It never becomes
  // double progression — no set it left behind has a rep range, and inventing
  // one would change the prescription.
  smart: "load",
  reps: "reps",
  double: "double",
  time: "duration",
  distance: "distance",
};

const LEGACY_MODE_FOR_ADVANCE: Record<ProgressionAdvance, string> = {
  none: "none",
  manual: "manual",
  load: "weight",
  reps: "reps",
  double: "double",
  duration: "time",
  distance: "distance",
};

/**
 * Write one or more progression axes for an exercise.
 *
 * Every axis here changes how the window is *judged*, so the write stamps
 * `progressionConfigAt` and the engine drops sessions logged before it. Without
 * that, switching preset or scope re-scores five sessions of history under the
 * new rule and the dot count moves for reasons the lifter cannot see (E-13).
 * The increments and the plan opt-in deliberately do not stamp it: they change
 * what an advance writes, not what counts as a clear.
 */
export async function setProgramExerciseProgression(
  data: unknown,
): Promise<ActionResult<void>> {
  const auth = await requireSession();
  const validation = setProgramExerciseProgressionSchema.safeParse(data);
  if (!validation.success) {
    return {
      success: false,
      error: "Invalid input",
      fieldErrors: validation.error.flatten().fieldErrors,
    };
  }
  const { programExerciseId, ...axes } = validation.data;
  try {
    const [check] = await db
      .select({
        userId: programs.userId,
        progressionAdvance: programExercises.progressionAdvance,
        progressionScope: programExercises.progressionScope,
        progressionRequiredHits: programExercises.progressionRequiredHits,
      })
      .from(programExercises)
      .innerJoin(programs, eq(programs.id, programExercises.programId))
      .where(and(eq(programExercises.id, programExerciseId), liveProgramExercises, livePrograms))
      .limit(1);
    if (!check || check.userId !== auth.user.id) {
      return { success: false, error: "Not found" };
    }

    const updates: Record<string, unknown> = {};
    if (axes.advance !== undefined) {
      updates.progressionAdvance = axes.advance;
      updates.progressionMode = LEGACY_MODE_FOR_ADVANCE[axes.advance];
    }
    if (axes.scope !== undefined) updates.progressionScope = axes.scope;
    if (axes.requiredHits !== undefined)
      updates.progressionRequiredHits = axes.requiredHits;
    if (axes.regress !== undefined) updates.progressionRegress = axes.regress;
    if (axes.backoffPct !== undefined)
      updates.progressionBackoffPct = axes.backoffPct;
    if (axes.backoffAfter !== undefined)
      updates.progressionBackoffAfter = axes.backoffAfter;
    if (axes.readiness !== undefined)
      updates.progressionReadiness = axes.readiness;
    // E-13: only a write that changes how a session is judged restarts the
    // window. Re-tapping the lit preset, or moving readiness or back-off, must
    // not wipe the lifter's banked clears.
    if (judgingRuleChanged(check, updates)) {
      updates.progressionConfigAt = new Date();
    }

    const done = await writeSlot(auth.user.id, programExerciseId, (tx) =>
      tx.update(programExercises).set(updates).where(eq(programExercises.id, programExerciseId)),
    );
    if (done) {
      revalidatePath(`/programs/${done.programId}/workout/exercises/${programExerciseId}`);
      revalidatePath(`/programs/${done.programId}/exercises/${programExerciseId}`);
    }
    return { success: true, data: undefined };
  } catch (err) {
    console.error("[setProgramExerciseProgression] failed", err);
    return { success: false, error: "Failed to update progression" };
  }
}

/**
 * Set the rep target, the rep range and the effort cap across every working set
 * of a slot.
 *
 * All three live on `program_sets` because a top set and its back-offs can
 * carry different values, and SetEditView still edits them one set at a time.
 * The exercise sheet writes them together because picking a preset is a
 * statement about the exercise: "work 6 to 8 reps" is not a claim about set 2
 * alone. The rep target is here for the same reason and for one more: during a
 * workout this sheet is the *only* surface that can write a prescription, since
 * SetEditView's reps field records what was achieved there (SI-9a).
 *
 * The target is clamped into whatever range the set will carry after this
 * write. Without that the prescription lands outside the bounds it was just
 * given, which the set validator would reject on the next edit and the engine
 * would have to correct behind the lifter's back — and a target above a stored
 * `rep_range_max` parks a rep ladder above its own ceiling for good.
 */
export async function setProgramExerciseSetDefaults(
  data: unknown,
): Promise<ActionResult<void>> {
  const auth = await requireSession();
  const validation = setProgramExerciseSetDefaultsSchema.safeParse(data);
  if (!validation.success) {
    return {
      success: false,
      error: "Invalid input",
      fieldErrors: validation.error.flatten().fieldErrors,
    };
  }
  const { programExerciseId, repRangeMin, repRangeMax, targetRir, targetReps } =
    validation.data;
  try {
    const done = await writeSlot(auth.user.id, programExerciseId, async (tx) => {
    const working = await tx
      .select({
        id: programSets.id,
        targetReps: programSets.targetReps,
        repRangeMin: programSets.repRangeMin,
        repRangeMax: programSets.repRangeMax,
        targetRir: programSets.targetRir,
      })
      .from(programSets)
      .where(
        and(
          eq(programSets.programExerciseId, programExerciseId),
          eq(programSets.setType, "working"),
          liveProgramSets,
        ),
      );

    // Did any write actually move a value? Tapping the chip that is already lit
    // used to stamp the clock all the same, silently wiping every banked clear
    // older than today and taking a pending "+2.5kg" with it (SI-40a).
    let judgingRuleChanged = false;

    for (const set of working) {
      const updates: Record<string, unknown> = {};
      if (repRangeMin !== undefined) updates.repRangeMin = repRangeMin;
      if (repRangeMax !== undefined) updates.repRangeMax = repRangeMax;
      if (targetRir !== undefined) updates.targetRir = targetRir;
      if (targetReps !== undefined) updates.targetReps = targetReps;

      // The range this set will carry once the write lands, and the target that
      // has to live inside it. Reading the incoming values is what stops a
      // same-write pair landing outside each other; falling back to the stored
      // range is what stops a sheet-written target from freezing a rep ladder
      // above its ceiling.
      const min = repRangeMin !== undefined ? repRangeMin : set.repRangeMin;
      const max = repRangeMax !== undefined ? repRangeMax : set.repRangeMax;
      const next = targetReps !== undefined ? targetReps : set.targetReps;
      if (min != null && max != null && next != null && (next < min || next > max)) {
        updates.targetReps = Math.min(Math.max(next, min), max);
      }
      if (Object.keys(updates).length === 0) continue;

      // A rep-target move is the one change the log can answer retroactively:
      // the engine re-judges past sessions against the new number rather than
      // discarding them (SI-9a), so it does not touch the clock. Everything
      // else here changes how a session is read in ways the log cannot.
      if (
        (updates.repRangeMin !== undefined && updates.repRangeMin !== set.repRangeMin) ||
        (updates.repRangeMax !== undefined && updates.repRangeMax !== set.repRangeMax) ||
        (updates.targetRir !== undefined && updates.targetRir !== set.targetRir)
      ) {
        judgingRuleChanged = true;
      }

      await tx.update(programSets).set(updates).where(eq(programSets.id, set.id));
    }

    // E-13: a session logged under a rule that has since changed cannot answer
    // today's question. Stamped only when a rule actually moved.
    if (judgingRuleChanged) {
      await tx
        .update(programExercises)
        .set({ progressionConfigAt: new Date() })
        .where(eq(programExercises.id, programExerciseId));
    }
    });
    if (!done) {
      return { success: false, error: "Not found" };
    }

    revalidatePath(`/programs/${done.programId}/workout/exercises/${programExerciseId}`);
    revalidatePath(`/programs/${done.programId}/exercises/${programExerciseId}`);
    return { success: true, data: undefined };
  } catch (err) {
    console.error("[setProgramExerciseSetDefaults] failed", err);
    return { success: false, error: "Failed to update the sets" };
  }
}

export async function reorderProgramExercises(
  programId: number,
  orderedIds: number[],
): Promise<ActionResult<void>> {
  const auth = await requireSession();
  const validation = reorderProgramExercisesSchema.safeParse({
    programId,
    orderedIds,
  });
  if (!validation.success) return { success: false, error: "Invalid input" };
  try {
    // One transaction: a failure part-way through would otherwise leave two
    // exercises sharing an index, and the order the user sees after a reload
    // would be neither the old one nor the new one.
    const done = await writeProgram(auth.user.id, validation.data.programId, (tx) =>
      setSlotOrder(tx, validation.data.programId, validation.data.orderedIds),
    );
    if (!done) return { success: false, error: "Program not found" };
    revalidatePath(`/programs/${validation.data.programId}`);
    return { success: true, data: undefined };
  } catch (err) {
    console.error("[reorderProgramExercises] failed", err);
    return { success: false, error: "Failed to reorder exercises" };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Program Sets
// ─────────────────────────────────────────────────────────────────────────────

export async function addProgramSet(
  data: unknown,
): Promise<ActionResult<ProgramSet>> {
  const auth = await requireSession();
  try {
    const validation = addProgramSetSchema.safeParse(data);
    if (!validation.success) {
      return { success: false, error: "Invalid input" };
    }

    const done = await writeSlot(auth.user.id, validation.data.programExerciseId, async (tx) => {
    // A new working set joins the exercise's scheme: it takes the effort cap
    // and rep range the slot's last working set carries. Under scope "all" the
    // cap is read from the last working set, so a set added without one would
    // switch the cap off and turn the preset into Custom.
    const values = { ...validation.data };
    if (values.setType === "working") {
      const [last] = await tx
        .select({
          targetRir: programSets.targetRir,
          repRangeMin: programSets.repRangeMin,
          repRangeMax: programSets.repRangeMax,
        })
        .from(programSets)
        .where(
          and(
            eq(programSets.programExerciseId, values.programExerciseId),
            eq(programSets.setType, "working"),
            liveProgramSets,
          ),
        )
        .orderBy(desc(programSets.setNumber))
        .limit(1);
      if (last) {
        values.targetRir ??= last.targetRir ?? undefined;
        // Only a range the new target sits inside, or the set would be stored
        // outside its own bounds.
        const fits =
          values.targetReps == null ||
          (last.repRangeMin != null &&
            last.repRangeMax != null &&
            values.targetReps >= last.repRangeMin &&
            values.targetReps <= last.repRangeMax);
        if (values.repRangeMin == null && values.repRangeMax == null && fits) {
          values.repRangeMin = last.repRangeMin ?? undefined;
          values.repRangeMax = last.repRangeMax ?? undefined;
        }
      }
    }

    const [ps] = await tx
      .insert(programSets)
      .values(values as typeof programSets.$inferInsert)
      .returning();
    return ps;
    });
    if (!done) return { success: false, error: "Not found" };

    revalidatePath(`/programs/${done.programId}/workout/exercises/${validation.data.programExerciseId}`);
    revalidatePath(`/programs/${done.programId}/exercises/${validation.data.programExerciseId}`);
    revalidatePath(`/programs/${done.programId}/workout`);

    return { success: true, data: done.result };
  } catch (err) {
    if (err instanceof StepRowsError) return { success: false, error: err.message };
    console.error("[addProgramSet] failed", err);
    return { success: false, error: "Failed to add set" };
  }
}

export async function updateProgramSet(
  data: unknown,
): Promise<ActionResult<ProgramSet>> {
  const auth = await requireSession();
  try {
    const validation = updateProgramSetSchema.safeParse(data);
    if (!validation.success) {
      return { success: false, error: "Invalid input" };
    }

    const { id, anchor, baseVersion, ...rest } = validation.data;

    // Ownership via programSet → programExercise → program. A set deleted from
    // the plan since the write was made is found here too when the write comes
    // from the finish flush, so the flush can report it as a conflict.
    const [check] = await db
      .select({
        userId: programs.userId,
        programId: programs.id,
        programExerciseId: programExercises.id,
        peakDistanceMeters: programSets.peakDistanceMeters,
        peakDurationSeconds: programSets.peakDurationSeconds,
        setDeleted: programSets.deletedAt,
        slotDeleted: programExercises.deletedAt,
      })
      // plan-read: includes deleted (a flushed write to a removed set is a conflict, not "not found")
      .from(programSets)
      .innerJoin(programExercises, eq(programExercises.id, programSets.programExerciseId))
      .innerJoin(programs, eq(programs.id, programExercises.programId))
      .where(and(eq(programSets.id, id), livePrograms))
      .limit(1);
    if (!check || check.userId !== auth.user.id) {
      return { success: false, error: "Not found" };
    }
    const removed = check.setDeleted != null || check.slotDeleted != null;
    if (removed && baseVersion === undefined) return { success: false, error: "Not found" };
    // Strip undefined values so partial updates don't overwrite existing fields
    const updates = Object.fromEntries(
      Object.entries(rest).filter(([, v]) => v !== undefined),
    ) as Partial<typeof programSets.$inferInsert>;
    // PZ-36: a number typed on a periodized set is this week's, so its peak is
    // re-derived from it rather than left for the next sync to overwrite it
    // with. Only a set that is already periodized can be re-anchored.
    if (!removed && anchor && (check.peakDistanceMeters != null || check.peakDurationSeconds != null)) {
      // The share runs a due weekly sync, which may rewrite this row, so the
      // stored values are read again after it: compared with the pre-sync
      // ones, an untouched value would be written back over the new week's.
      const share = await periodizationShare(check.programId, auth.user.id);
      const [stored] = await db
        .select({
          distanceMeters: programSets.distanceMeters,
          durationSeconds: programSets.durationSeconds,
          peakDistanceMeters: programSets.peakDistanceMeters,
          peakDurationSeconds: programSets.peakDurationSeconds,
        })
        .from(programSets)
        .where(and(eq(programSets.id, id), liveProgramSets));
      const peaks = reanchoredPeaks(
        stored,
        {
          distanceMeters:
            updates.distanceMeters !== undefined ? updates.distanceMeters : stored.distanceMeters,
          durationSeconds:
            updates.durationSeconds !== undefined ? updates.durationSeconds : stored.durationSeconds,
        },
        anchor,
        share,
      );
      if (peaks) Object.assign(updates, peaks);
    }
    const { result } = await planWrite({ userId: auth.user.id, writer: "user" }, async (w) => {
      await w.touch({ type: "program", id: check.programId });
      if (baseVersion !== undefined) {
        // A flush queued by a bundle from before flushWorkoutPlan: the same
        // rules, one set at a time.
        const flushed = await flushSetWrites(w, check.programId, baseVersion, [{ programSetId: id, fields: rest }]);
        if (flushed.revisionId != null) return { kind: "conflict", revisionId: flushed.revisionId } as const;
        // plan-read: includes deleted (returns the row as it stands, removed or not)
        const [ps] = await w.tx.select().from(programSets).where(eq(programSets.id, id));
        return { kind: "applied", ps } as const;
      }
      const [ps] = await w.tx.update(programSets).set(updates).where(eq(programSets.id, id)).returning();
      // A bike slot may have become steps: return the row as it is now.
      if (!(await settleStepRows(w.tx, check.programExerciseId))) return { kind: "applied", ps } as const;
      // plan-read: includes deleted (re-reads the row this write just changed)
      const [after] = await w.tx.select().from(programSets).where(eq(programSets.id, id));
      return { kind: "applied", ps: after } as const;
    });
    if (result.kind === "conflict") {
      return {
        success: false,
        error: "The plan changed since this workout started, so this change was not applied",
        conflict: { programId: check.programId, revisionId: result.revisionId },
      };
    }

    revalidatePath(`/programs/${check.programId}/exercises/${check.programExerciseId}`);
    revalidatePath(`/programs/${check.programId}/workout/exercises/${check.programExerciseId}`);

    return { success: true, data: result.ps };
  } catch (err) {
    if (err instanceof StepRowsError) return { success: false, error: err.message };
    console.error("[updateProgramSet] failed", err);
    return { success: false, error: "Failed to update set" };
  }
}

const flushWorkoutPlanSchema = z.object({
  programId: z.number().int().positive(),
  // The program version the workout started on. Absent for a workout started
  // by an older bundle: the overrides then apply as plain edits.
  baseVersion: z.number().int().positive().optional(),
  sets: z
    .array(
      z.object({
        id: z.number().int().positive(),
        targetReps: z.number().int().min(0).max(1000),
        weightKg: z.number().min(0).max(9999),
        durationSeconds: z.number().int().min(0).optional(),
      }),
    )
    .max(200),
});

/**
 * The finish flush: every set override of a finished workout back to the
 * plan, in one transaction and one revision (docs/plans/revisions.md, 2.7).
 * A set an assistant changed since the workout started keeps the newer value;
 * those come back as `conflicts` and are stored as one "Not applied" entry in
 * the program's history. The lifter's own edits during the workout never
 * count against them.
 */
export async function flushWorkoutPlan(
  data: unknown,
): Promise<ActionResult<{ applied: number; conflicts: number }>> {
  const auth = await requireSession();
  const parsed = flushWorkoutPlanSchema.safeParse(data);
  if (!parsed.success) {
    return { success: false, error: "Invalid input", fieldErrors: parsed.error.flatten().fieldErrors };
  }
  const { programId, baseVersion, sets } = parsed.data;
  try {
    const { result } = await planWrite({ userId: auth.user.id, writer: "user" }, async (w) => {
      const version = await w.touch({ type: "program", id: programId });
      return flushSetWrites(
        w,
        programId,
        baseVersion ?? version,
        sets.map((s) => ({
          programSetId: s.id,
          fields: {
            targetReps: s.targetReps,
            weightKg: s.weightKg,
            ...(s.durationSeconds != null ? { durationSeconds: s.durationSeconds } : {}),
          },
        })),
      );
    });
    revalidatePath(`/programs/${programId}`);
    return { success: true, data: { applied: result.applied.length, conflicts: result.conflicts } };
  } catch (e) {
    if (e instanceof PlanNotFoundError) return { success: false, error: e.message };
    console.error("[flushWorkoutPlan] failed", { programId }, e);
    return { success: false, error: "Failed to save the plan changes" };
  }
}

export async function deleteProgramSet(
  programSetId: number,
  programId: number,
  programExerciseId: number,
): Promise<ActionResult<void>> {
  const auth = await requireSession();
  const validation = deleteProgramSetSchema.safeParse({ programSetId });
  if (!validation.success) return { success: false, error: "Invalid input" };
  try {
    // Ownership of the set itself via programSet → programExercise → program.
    // Checking only the caller-supplied programId would let a caller name
    // their own program and delete any other user's set.
    const owner = await setProgram(db, validation.data.programSetId, auth.user.id);
    if (!owner) return { success: false, error: "Program not found" };
    // Soft: a set deleted mid-workout keeps the rows logged against it linked,
    // and the program's history can bring it back (docs/plans/revisions.md, 2.3).
    await writeProgram(auth.user.id, owner.programId, async (tx) => {
      const [gone] = await tx
        .update(programSets)
        .set({ deletedAt: new Date() })
        .where(eq(programSets.id, validation.data.programSetId))
        .returning({ programExerciseId: programSets.programExerciseId });
      if (gone) await settleStepRows(tx, gone.programExerciseId);
    });
    revalidatePath(`/programs/${programId}/workout/exercises/${programExerciseId}`);
    revalidatePath(`/programs/${programId}/workout`);
    return { success: true, data: undefined };
  } catch (err) {
    if (err instanceof StepRowsError) return { success: false, error: err.message };
    console.error("[deleteProgramSet] failed", err);
    return { success: false, error: "Failed to delete set" };
  }
}

export async function reorderProgramSets(
  programExerciseId: number,
  orderedIds: number[],
): Promise<ActionResult<void>> {
  const auth = await requireSession();
  const validation = reorderProgramSetsSchema.safeParse({
    programExerciseId,
    orderedIds,
  });
  if (!validation.success) return { success: false, error: "Invalid input" };
  try {
    const done = await writeSlot(auth.user.id, validation.data.programExerciseId, async (tx) => {
      // Workouts still in progress for this user. Their logged rows record the
      // position each set was logged at, and the set list sends positions in
      // the new order from here on, so the rows move with their sets. Finished
      // sessions are history and keep the order they were done in.
      const openSessions = tx
        .select({ id: workoutSessions.id })
        .from(workoutSessions)
        .where(and(eq(workoutSessions.userId, auth.user.id), eq(workoutSessions.isCompleted, false)));
      for (const [index, id] of validation.data.orderedIds.entries()) {
        await tx
          .update(programSets)
          .set({ setNumber: index + 1 })
          .where(
            and(
              eq(programSets.id, id),
              eq(programSets.programExerciseId, validation.data.programExerciseId),
            ),
          );
        await tx
          .update(workoutSets)
          .set({ setNumber: index + 1 })
          .where(and(eq(workoutSets.programSetId, id), inArray(workoutSets.sessionId, openSessions)));
      }
    });
    if (!done) return { success: false, error: "Not found" };
    revalidatePath(
      `/programs/${done.programId}/workout/exercises/${validation.data.programExerciseId}`,
    );
    revalidatePath(
      `/programs/${done.programId}/exercises/${validation.data.programExerciseId}`,
    );
    return { success: true, data: undefined };
  } catch (err) {
    console.error("[reorderProgramSets] failed", err);
    return { success: false, error: "Failed to reorder sets" };
  }
}

/** Rest after each generated warm-up set. */
const WARMUP_REST_SECONDS = 60;

/**
 * Puts a warm-up ramp (see warmupRamp) in front of a barbell exercise's sets,
 * worked out from the first working set's weight: today's, when the client
 * sends it, else the plan's. Every existing set moves
 * down by the number of warm-ups, and so do the rows already logged against
 * them in workouts still in progress, the same way reorderProgramSets moves
 * them: the list sends positions in the new order from here on.
 */
export async function addWarmupSets(
  data: unknown,
): Promise<ActionResult<ProgramSet[]>> {
  const auth = await requireSession();
  const validation = addWarmupSetsSchema.safeParse(data);
  if (!validation.success) return { success: false, error: "Invalid input" };
  const { programExerciseId, workingKg } = validation.data;
  try {
    const programId = await slotProgram(db, programExerciseId, auth.user.id);
    if (programId == null) return { success: false, error: "Not found" };
    const { result } = await planWrite({ userId: auth.user.id, writer: "user" }, async (w): Promise<
      { error: string } | { programId: number; inserted: ProgramSet[] }
    > => {
      const tx = w.tx;
      // Locks the program, so a double tap can't add the ramp twice: the
      // second call waits here, then sees the first one's warm-ups.
      await w.touch({ type: "program", id: programId });
      const [pe] = await tx
        .select({
          programId: programExercises.programId,
          userId: programs.userId,
          equipment: exercises.equipment,
        })
        .from(programExercises)
        .innerJoin(programs, and(eq(programs.id, programExercises.programId), livePrograms))
        .innerJoin(exercises, eq(exercises.id, programExercises.exerciseId))
        .where(and(eq(programExercises.id, programExerciseId), liveProgramExercises));
      if (!pe || pe.userId !== auth.user.id) return { error: "Not found" };
      if (pe.equipment !== "barbell") return { error: "Warm-ups are for barbell exercises" };

      const existing = await tx
        .select()
        .from(programSets)
        .where(and(eq(programSets.programExerciseId, programExerciseId), liveProgramSets))
        .orderBy(asc(programSets.setNumber), asc(programSets.id));
      if (existing.some((s) => s.setType === "warmup")) {
        return { error: "This exercise already has warm-up sets" };
      }
      const first = existing[0];
      const ramp = first ? warmupRamp(workingKg ?? Number(first.weightKg ?? 0)) : [];
      if (ramp.length === 0) return { error: "Set a working weight above the bar first" };

      const openSessions = tx
        .select({ id: workoutSessions.id })
        .from(workoutSessions)
        .where(and(eq(workoutSessions.userId, auth.user.id), eq(workoutSessions.isCompleted, false)));
      for (const [index, set] of existing.entries()) {
        const setNumber = ramp.length + index + 1;
        await tx.update(programSets).set({ setNumber }).where(eq(programSets.id, set.id));
        await tx
          .update(workoutSets)
          .set({ setNumber })
          .where(and(eq(workoutSets.programSetId, set.id), inArray(workoutSets.sessionId, openSessions)));
      }
      const inserted = await tx
        .insert(programSets)
        .values(
          ramp.map((step, index) => ({
            programExerciseId,
            setNumber: index + 1,
            targetReps: step.reps,
            weightKg: String(step.weightKg),
            restTimeSeconds: WARMUP_REST_SECONDS,
            setType: "warmup",
          })),
        )
        .returning();
      return { programId: pe.programId, inserted };
    });
    if ("error" in result) return { success: false, error: result.error };

    revalidatePath(`/programs/${result.programId}/workout/exercises/${programExerciseId}`);
    revalidatePath(`/programs/${result.programId}/exercises/${programExerciseId}`);
    revalidatePath(`/programs/${result.programId}/workout`);
    return { success: true, data: result.inserted };
  } catch (err) {
    console.error("[addWarmupSets] failed", err);
    return { success: false, error: "Failed to add warm-up sets" };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Program Import / Export
// ─────────────────────────────────────────────────────────────────────────────

export async function exportProgram(
  programId: number,
): Promise<ActionResult<ExportedProgram>> {
  const auth = await requireSession();

  const result = await getProgramWithExercises(programId);
  if (!result.success) return result;

  const program = result.data;
  if (program.userId !== auth.user.id) {
    return { success: false, error: "Program not found" };
  }

  const payload: ExportedProgram = {
    version: 1,
    exportedAt: new Date().toISOString(),
    program: {
      name: program.name,
      exercises: program.programExercises.map((pe, i) => ({
        idx: pe.orderIndex ?? i,
        notes: pe.notes ?? null,
        incKg: Number(pe.overloadIncrementKg ?? 2.5),
        incReps: pe.overloadIncrementReps ?? 0,
        // `mode` is still emitted so an export opened by a client that
        // predates the axes still restores a scheme rather than defaulting to
        // manual. It goes when the column does, a release later.
        mode: pe.progressionMode ?? "manual",
        hits: pe.progressionRequiredHits ?? null,
        adv: pe.progressionAdvance,
        scope: pe.progressionScope,
        regress: pe.progressionRegress,
        backPct: pe.progressionBackoffPct,
        backAfter: pe.progressionBackoffAfter,
        readiness: pe.progressionReadiness,
        applyToPlan: pe.progressionApplyToPlan ?? false,
        suppressEffortPrompt: pe.progressionSuppressEffortPrompt ?? false,
        ...(pe.poolLengthM != null && { poolM: pe.poolLengthM }),
        ...(pe.rideTest != null && { rideTest: pe.rideTest }),
        exercise: {
          name: pe.exercise.name,
          category: pe.exercise.category,
          area: pe.exercise.bodyArea ?? null,
          muscle: pe.exercise.muscleGroup ?? null,
          equipment: pe.exercise.equipment ?? null,
          pattern: pe.exercise.movementPattern ?? null,
          // Resolved role (per-program override wins) so a re-import reproduces it.
          type: pe.exerciseType ?? pe.exercise.exerciseType ?? null,
        },
        sets: pe.programSets.map((s) => ({
          n: s.setNumber,
          reps: s.targetReps ?? null,
          kg: s.weightKg != null ? Number(s.weightKg) : null,
          durSec: s.durationSeconds ?? null,
          distM: s.distanceMeters ?? null,
          rest: s.restTimeSeconds ?? 0,
          type: s.setType ?? "working",
          rir: s.targetRir ?? null,
          startDelay: s.startDelaySeconds ?? null,
          repMin: s.repRangeMin ?? null,
          repMax: s.repRangeMax ?? null,
          ...(s.stepKind != null && { step: stepFieldsOf(s) }),
        })),
      })),
    },
  };

  return { success: true, data: payload };
}

export async function exportAllPrograms(): Promise<ActionResult<ExportedPrograms>> {
  const auth = await requireSession();
  const userId = auth.user.id;

  try {
    const userPrograms = await db.query.programs.findMany({
      where: and(eq(programs.userId, userId), listedPrograms),
      with: {
        programExercises: {
          where: liveProgramExercises,
          orderBy: [asc(programExercises.orderIndex)],
          with: {
            exercise: true,
            programSets: { where: liveProgramSets, orderBy: [asc(programSets.setNumber)] },
          },
        },
      },
    });

    return {
      success: true,
      data: {
        version: 1,
        exportedAt: new Date().toISOString(),
        programs: userPrograms.map((p) => ({
          name: p.name,
          exercises: p.programExercises.map((pe, i) => ({
            idx: pe.orderIndex ?? i,
            notes: pe.notes ?? null,
            incKg: Number(pe.overloadIncrementKg ?? 2.5),
            incReps: pe.overloadIncrementReps ?? 0,
            mode: pe.progressionMode ?? "manual",
            hits: pe.progressionRequiredHits ?? null,
            adv: pe.progressionAdvance,
            scope: pe.progressionScope,
            regress: pe.progressionRegress,
            backPct: pe.progressionBackoffPct,
            backAfter: pe.progressionBackoffAfter,
            readiness: pe.progressionReadiness,
            applyToPlan: pe.progressionApplyToPlan ?? false,
            suppressEffortPrompt: pe.progressionSuppressEffortPrompt ?? false,
            ...(pe.poolLengthM != null && { poolM: pe.poolLengthM }),
            ...(pe.rideTest != null && { rideTest: pe.rideTest }),
            exercise: {
              name: pe.exercise.name,
              category: pe.exercise.category,
              area: pe.exercise.bodyArea ?? null,
              muscle: pe.exercise.muscleGroup ?? null,
              equipment: pe.exercise.equipment ?? null,
              pattern: pe.exercise.movementPattern ?? null,
              // Resolved role (per-program override wins) so a re-import reproduces it.
              type: pe.exerciseType ?? pe.exercise.exerciseType ?? null,
            },
            sets: pe.programSets.map((s) => ({
              n: s.setNumber,
              reps: s.targetReps ?? null,
              kg: s.weightKg != null ? Number(s.weightKg) : null,
              durSec: s.durationSeconds ?? null,
              distM: s.distanceMeters ?? null,
              rest: s.restTimeSeconds ?? 0,
              type: s.setType ?? "working",
              rir: s.targetRir ?? null,
              startDelay: s.startDelaySeconds ?? null,
              repMin: s.repRangeMin ?? null,
              repMax: s.repRangeMax ?? null,
              ...(s.stepKind != null && { step: stepFieldsOf(s) }),
            })),
          })),
        })),
      },
    };
  } catch (err) {
    console.error("exportAllPrograms failed:", err);
    return { success: false, error: "Failed to export programs" };
  }
}

export async function importProgram(
  data: unknown,
): Promise<ActionResult<{ count: number; programNames: string[]; skippedExercises: string[] }>> {
  const auth = await requireSession();

  const parsed = importProgramSchema.safeParse(data);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const detail = firstIssue
      ? `${firstIssue.path.join(".") || "root"}: ${firstIssue.message}`
      : null;
    return {
      success: false,
      error: detail
        ? `Invalid program data — ${detail}`
        : "Invalid program data. Make sure you copied the full response from the AI.",
    };
  }

  // Normalise to array regardless of single vs multi format
  const programList = "programs" in parsed.data ? parsed.data.programs : [parsed.data.program];

  // Collect all unique exercise names across all programs
  const allSlots = programList.flatMap((p) => p.exercises);
  const names = [...new Set(allSlots.map((e) => e.exercise.name))];
  // name → { id, defaultType }. defaultType is the exercise's intrinsic type;
  // it's compared against the slot's role to decide the per-program override.
  const exerciseMap = new Map<string, { id: number; defaultType: string | null }>();

  if (names.length > 0) {
    const matched = await db
      .select({ id: exercises.id, name: exercises.name, exerciseType: exercises.exerciseType })
      .from(exercises)
      .where(
        and(
          inArray(exercises.name, names),
          or(isNull(exercises.userId), eq(exercises.userId, auth.user.id)),
        ),
      );
    for (const ex of matched) {
      exerciseMap.set(ex.name, { id: ex.id, defaultType: ex.exerciseType });
    }
  }

  // Create any unrecognised exercises as custom (only if not already in library)
  for (const slot of allSlots) {
    const exName = slot.exercise.name;
    if (exerciseMap.has(exName)) continue;

    const rows = await db
      .insert(exercises)
      .values({
        name: exName,
        category: slot.exercise.category,
        isCustom: true,
        userId: auth.user.id,
        bodyArea: slot.exercise.area ?? undefined,
        muscleGroup: slot.exercise.muscle ?? undefined,
        equipment: slot.exercise.equipment ?? undefined,
        movementPattern: slot.exercise.pattern ?? undefined,
        exerciseType:
          slot.exercise.type ??
          exerciseTypeFromPattern(slot.exercise.pattern) ??
          undefined,
      })
      .onConflictDoNothing()
      .returning({ id: exercises.id, exerciseType: exercises.exerciseType });

    if (rows.length > 0) {
      exerciseMap.set(exName, { id: rows[0].id, defaultType: rows[0].exerciseType });
    } else {
      // Race condition: another request inserted it first
      const [existing] = await db
        .select({ id: exercises.id, exerciseType: exercises.exerciseType })
        .from(exercises)
        .where(and(
          eq(exercises.name, exName),
          or(isNull(exercises.userId), eq(exercises.userId, auth.user.id)),
        ))
        .limit(1);
      if (existing) exerciseMap.set(exName, { id: existing.id, defaultType: existing.exerciseType });
    }
  }

  // Import each program in a transaction
  const programNames: string[] = [];
  const skippedExercises: string[] = [];
  try {
    for (const programData of programList) {
      await planWrite({ userId: auth.user.id, writer: "user" }, async (w) => {
        const tx = w.tx;
        const [program] = await tx
          .insert(programs)
          .values({ name: programData.name, userId: auth.user.id })
          .returning({ id: programs.id });
        w.create({ type: "program", id: program.id });

        for (const slot of programData.exercises) {
          const entry = exerciseMap.get(slot.exercise.name);
          if (!entry) {
            if (!skippedExercises.includes(slot.exercise.name)) {
              skippedExercises.push(slot.exercise.name);
            }
            continue;
          }

          // The slot's type is the exercise's role in THIS program. Persist it as
          // a program-level override only when it differs from the exercise's
          // intrinsic default — otherwise inherit (null). New exercises whose
          // default we just set from this same type therefore get no override.
          const overrideType = programOverrideForRole(slot.exercise.type, entry.defaultType);

          const [pe] = await tx
            .insert(programExercises)
            .values({
              programId: program.id,
              exerciseId: entry.id,
              orderIndex: slot.idx,
              notes: slot.notes ?? undefined,
              overloadIncrementKg: slot.incKg.toString(),
              overloadIncrementReps: slot.incReps,
              // The axis wins when the payload carries one, and the retired
              // column is written from it so the two do not disagree — a share
              // or an export of this program still emits the mode, and a
              // pre-axes client reads nothing else.
              progressionMode:
                slot.adv != null ? LEGACY_MODE_FOR_ADVANCE[slot.adv] : slot.mode,
              progressionRequiredHits: slot.hits ?? null,
              // An export predating the axes carries only `mode`, so it is
              // mapped through the same table as migration 0051 rather than
              // arriving on the defaults. Section 10 of the progression plan.
              progressionAdvance: slot.adv ?? ADVANCE_FOR_LEGACY_MODE[slot.mode],
              ...(slot.scope != null ? { progressionScope: slot.scope } : {}),
              ...(slot.regress != null ? { progressionRegress: slot.regress } : {}),
              ...(slot.backPct != null ? { progressionBackoffPct: slot.backPct } : {}),
              ...(slot.backAfter != null
                ? { progressionBackoffAfter: slot.backAfter }
                : {}),
              ...(slot.readiness != null
                ? { progressionReadiness: slot.readiness }
                : {}),
              progressionApplyToPlan: slot.applyToPlan ?? false,
              progressionSuppressEffortPrompt: slot.suppressEffortPrompt ?? false,
              exerciseType: overrideType,
              ...(slot.poolM != null ? { poolLengthM: slot.poolM } : {}),
              ...(slot.rideTest != null ? { rideTest: slot.rideTest } : {}),
            })
            .returning({ id: programExercises.id });

          if (slot.sets.length > 0) {
            await tx.insert(programSets).values(
              slot.sets.map((s) => ({
                programExerciseId: pe.id,
                setNumber: s.n,
                targetReps: s.reps ?? undefined,
                weightKg: s.kg != null ? s.kg.toString() : undefined,
                durationSeconds: s.durSec ?? undefined,
                distanceMeters: s.distM ?? undefined,
                restTimeSeconds: s.rest,
                setType: s.type,
                targetRir: s.rir ?? undefined,
                startDelaySeconds: s.startDelay ?? undefined,
                // Half a range is not a range: the engine needs both bounds,
                // so a truncated pair is dropped rather than half-restored.
                ...(s.repMin != null && s.repMax != null
                  ? { repRangeMin: s.repMin, repRangeMax: s.repMax }
                  : {}),
                ...(s.step ?? {}),
              })),
            );
            await settleStepRows(tx, pe.id);
          }
        }
      });
      programNames.push(programData.name);
    }

    revalidatePath("/programs");
    return { success: true, data: { count: programNames.length, programNames, skippedExercises } };
  } catch (err) {
    if (err instanceof StepRowsError) return { success: false, error: err.message };
    console.error("[importProgram] failed", err);
    return { success: false, error: "Failed to import program" };
  }
}
