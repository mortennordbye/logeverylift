/**
 * The coach chat's program edit card: swap, add, remove or reorder the
 * exercises of a program, replace one exercise's set list, change its
 * progression settings or note, or rename the program. Server-only. The
 * propose tool (`propose_program_edit`) checks the edit with a dry run of the
 * shared write and builds the card from the program before and after it;
 * Apply runs the same edit for real (apply.ts). Endurance steps are never
 * edited here (D4): the chat's input has no step fields, and a set list or an
 * exercise swap on a swim, bike or run exercise is refused.
 */

import { db } from "@/db";
import { exercises, programExercises, programSets, programs } from "@/db/schema";
import { assistantContext } from "@/lib/mcp/revisions";
import { listedPrograms, liveProgramExercises, liveProgramSets } from "@/lib/plan-live";
import { PlanConflictError, PlanNotFoundError, PlanStateError, renameProgram, snapshotProgram, type PlanWriteContext } from "@/lib/plan-revisions";
import { setsSchema, slotFieldsShape, writeProgramExercise, type ProgramExerciseEdit } from "@/lib/program-exercise-write";
import { comingSessions } from "@/lib/strength-fix";
import { NO_OVERRIDE, limitContext, type LimitContext } from "@/lib/training-limits";
import { COACH_CHAT_CLIENT_ID } from "@/lib/utils/coach";
import type { ChatCardLines } from "@/lib/utils/coach-chat";
import { programEditCard } from "@/lib/utils/program-edit-lines";
import { and, eq, isNotNull } from "drizzle-orm";
import { z } from "zod";

const ids = z.number().int().positive();
const n = z.number().nullable().optional();

/**
 * One set as the chat writes it: the fields get_program shows, rest as
 * restSeconds. No step fields and no set id (D4). The ranges are checked by
 * the shared write's `setsSchema` after `toSetInputs`.
 */
const chatSet = z
  .object({
    setNumber: z.number(),
    setType: z.enum(["working", "warmup"]).optional(),
    targetReps: n,
    repRangeMin: n,
    repRangeMax: n,
    targetRir: n,
    weightKg: n,
    restSeconds: z.number().optional(),
    durationSeconds: n,
    distanceMeters: n,
  })
  .strict();
type ChatSet = z.infer<typeof chatSet>;

const {
  notes,
  orderIndex,
  progressionAdvance,
  progressionScope,
  progressionRegress,
  progressionBackoffPct,
  progressionBackoffAfter,
  progressionReadiness,
  overloadIncrementKg,
  overloadIncrementReps,
  progressionRequiredHits,
} = slotFieldsShape;
/** The progression settings the chat may set: no retired mode and no apply to plan. */
const progression = {
  progressionAdvance,
  progressionScope,
  progressionRegress,
  progressionBackoffPct,
  progressionBackoffAfter,
  progressionReadiness,
  overloadIncrementKg,
  overloadIncrementReps,
  progressionRequiredHits,
};
const sets = z.array(chatSet).max(50).optional();

/** One edit of a program. Strict: a key it does not know (a step field, an override) fails by name. */
export const programEditSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("add"), exerciseId: ids, orderIndex, notes, sets, ...progression }).strict(),
  z.object({ operation: z.literal("update"), programExerciseId: ids, exerciseId: ids.optional(), notes, sets, ...progression }).strict(),
  z.object({ operation: z.literal("remove"), programExerciseId: ids }).strict(),
  z.object({ operation: z.literal("reorder"), order: z.array(ids).min(1).max(100) }).strict(),
  z.object({ operation: z.literal("rename"), name: z.string().trim().min(1).max(100) }).strict(),
]);
export type ProgramEdit = z.infer<typeof programEditSchema>;

/** What the chat stores on a program edit card: its input, never the result. */
export type ProgramEditInput = { programId: number; expectedVersion: number; edit: ProgramEdit };

/** What the card never does, said when the model sends a field for it. */
export const PROGRAM_EDIT_REFUSES =
  "The program card edits strength exercises and the program's name. It never writes swim, bike or run steps, a test, a step field, apply to plan, the retired progressionMode or a training limit override.";

const D4_REFUSAL =
  "The chat does not edit swim, bike or run steps, or swap a swim, bike or run exercise. Edit the steps in the app, or ask the athlete to.";

/** A chat set list as the shared write takes it. Throws PlanStateError on a list the write's schema refuses. */
function toSetInputs(list: ChatSet[]) {
  const r = setsSchema.safeParse(list.map(({ restSeconds, ...s }) => ({ ...s, ...(restSeconds !== undefined && { restTimeSeconds: restSeconds }) })));
  if (!r.success) throw new PlanStateError(`sets: ${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  return r.data;
}

/** The shared write's edit for a chat edit. */
function exerciseEdit(programId: number, edit: Exclude<ProgramEdit, { operation: "rename" }>): ProgramExerciseEdit {
  if (edit.operation === "remove") return edit;
  if (edit.operation === "reorder") return { ...edit, programId };
  const sets = edit.sets && toSetInputs(edit.sets);
  if (edit.operation === "add") return { ...edit, programId, sets };
  return { ...edit, sets };
}

/** A swim, bike or run exercise. */
async function isStepExercise(exerciseId: number) {
  const [e] = await db.select({ id: exercises.id }).from(exercises).where(and(eq(exercises.id, exerciseId), isNotNull(exercises.discipline)));
  return !!e;
}

/**
 * Why the chat may not make this edit, or null: the program is not one of the
 * athlete's listed programs, the slot is not in it, or the edit writes
 * endurance steps (D4). Checked at propose and again at Apply.
 */
export async function programEditRefusal(userId: string, programId: number, edit: ProgramEdit): Promise<string | null> {
  const [p] = await db.select({ id: programs.id }).from(programs).where(and(eq(programs.id, programId), eq(programs.userId, userId), listedPrograms));
  if (!p) return "No such program. Read get_program for the programId.";
  if (edit.operation === "add") return edit.sets?.length && (await isStepExercise(edit.exerciseId)) ? D4_REFUSAL : null;
  if (edit.operation !== "update" && edit.operation !== "remove") return null;
  const [slot] = await db
    .select({ exerciseId: programExercises.exerciseId, programId: programExercises.programId })
    .from(programExercises)
    .where(and(eq(programExercises.id, edit.programExerciseId), liveProgramExercises));
  if (!slot || slot.programId !== programId) return "No such exercise in this program. Read get_program for the programExerciseId.";
  if (edit.operation === "remove") return null;
  const swap = edit.exerciseId !== undefined && edit.exerciseId !== slot.exerciseId;
  if (!swap && edit.sets === undefined) return null;
  const [step] = await db
    .select({ id: programSets.id })
    .from(programSets)
    .where(and(eq(programSets.programExerciseId, edit.programExerciseId), isNotNull(programSets.stepKind), liveProgramSets))
    .limit(1);
  if (step || (await isStepExercise(slot.exerciseId)) || (swap && (await isStepExercise(edit.exerciseId!)))) return D4_REFUSAL;
  return null;
}

/**
 * Write a chat program edit, or with `dryRun` check it and roll it back: the
 * engine guard, the open workout refusal and the training limits with no
 * override, all on the version the coach read. Returns the program before
 * and after (null after a real rename). Throws what the shared write throws,
 * and a refusal of `programEditRefusal`: PlanStateError, or at Apply
 * PlanNotFoundError for a program or slot that is gone.
 */
export async function writeProgramEdit(ctx: PlanWriteContext, input: ProgramEditInput, opts: { lc: LimitContext; dryRun?: boolean }) {
  const refused = await programEditRefusal(ctx.userId, input.programId, input.edit);
  // At Apply a program or slot that is gone reads as the other cards' "no longer in your plan".
  if (refused && !opts.dryRun && refused !== D4_REFUSAL) throw new PlanNotFoundError({ type: "program", id: input.programId });
  if (refused) throw new PlanStateError(refused);
  const { edit, programId, expectedVersion } = input;
  if (edit.operation === "rename") {
    if (!opts.dryRun) {
      await renameProgram(ctx, programId, edit.name, expectedVersion);
      return null;
    }
    const [{ version }] = await db.select({ version: programs.version }).from(programs).where(and(eq(programs.id, programId), listedPrograms));
    if (version !== expectedVersion) throw new PlanConflictError({ type: "program", id: programId }, version, expectedVersion);
    const before = await snapshotProgram(db, programId);
    return { before, after: { ...before, program: { ...before.program, name: edit.name } } };
  }
  const r = await writeProgramExercise(ctx, exerciseEdit(programId, edit), {
    expectedVersion,
    lc: opts.lc,
    override: NO_OVERRIDE,
    dryRun: opts.dryRun,
    guardEngine: true,
    refuseOpenWorkout: true,
  });
  return { before: r.before, after: r.after };
}

/**
 * Check a program edit and build its card, writing nothing. An error goes
 * back to the model, never to the athlete as a card. Throws the write's
 * refusals (the caller turns them into text with `refusalText`).
 */
export async function programEditProposal(userId: string, input: ProgramEditInput, reason: string, today: string): Promise<{ title: string; lines: ChatCardLines } | { error: string }> {
  const r = await writeProgramEdit(assistantContext(userId, COACH_CHAT_CLIENT_ID, reason), input, { lc: await limitContext(userId), dryRun: true });
  const { edit } = input;
  // A swap clears the slot's learned weight stack, which Undo does not bring back.
  const slot = edit.operation === "update" && edit.exerciseId !== undefined ? { id: edit.programExerciseId, to: edit.exerciseId } : null;
  const old = slot && r!.before.exercises.find((e) => e.id === slot.id);
  return programEditCard(r!.before, r!.after, {
    coming: await comingSessions(userId, input.programId, today),
    swapClearsStack: !!old && old.exerciseId !== slot!.to && old.weightStack != null,
  });
}
