import { db } from "@/db";
import { planRevisions, programExercises, programSets, programs, trainingCycleSlots, trainingCycles } from "@/db/schema";
import { refusalText } from "@/lib/coach/apply";
import { assistantContext } from "@/lib/mcp/revisions";
import { OpenWorkoutError, PlanConflictError, PlanNotFoundError, PlanStateError } from "@/lib/plan-revisions";
import {
  ENGINE_GUARD_REFUSAL,
  writeProgramExercise,
  type ProgramExerciseEdit,
  type ProgramExerciseWriteOptions,
} from "@/lib/program-exercise-write";
import { NO_OVERRIDE, limitContext } from "@/lib/training-limits";
import { toDateStr } from "@/lib/utils/cycle-position";
import { and, asc, eq, isNull } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createExercise, createProgram, createSession, createUser } from "./factories";

/**
 * The shared program exercise write (src/lib/program-exercise-write.ts) as the
 * coach chat calls it: a dry run, the open workout refusal and the engine
 * guard. MCP's use of it is covered in mcp-programs.test.ts and the others.
 */

let me: string;
let lift: number;
let programId: number;
let slotId: number;

beforeEach(async () => {
  me = (await createUser()).id;
  lift = (await createExercise({ name: "Back squat" })).id;
  const { program, slots } = await createProgram(me, [{ exerciseId: lift, sets: [{}, {}, {}] }]);
  programId = program.id;
  slotId = slots[0].programExerciseId;
});

const write = async (edit: ProgramExerciseEdit, opts: Partial<ProgramExerciseWriteOptions> = {}) =>
  writeProgramExercise(assistantContext(me, "chat", "Test"), edit, { expectedVersion: 1, lc: await limitContext(me), override: NO_OVERRIDE, ...opts });

/** The error a write throws, or null. */
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);

const revisionCount = async () => (await db.select().from(planRevisions).where(eq(planRevisions.userId, me))).length;
const version = async () => (await db.select({ v: programs.version }).from(programs).where(eq(programs.id, programId)))[0].v;
const liveSlots = () =>
  db.select().from(programExercises).where(and(eq(programExercises.programId, programId), isNull(programExercises.deletedAt))).orderBy(asc(programExercises.id));
const liveSets = () =>
  db.select().from(programSets).where(and(eq(programSets.programExerciseId, slotId), isNull(programSets.deletedAt))).orderBy(asc(programSets.setNumber));
const configAt = async () => (await db.select({ at: programExercises.progressionConfigAt }).from(programExercises).where(eq(programExercises.id, slotId)))[0].at;

/** Three working sets of 8, each at the weight given. */
const threeSets = (...kg: number[]) => kg.map((weightKg, i) => ({ setNumber: i + 1, targetReps: 8, weightKg, restTimeSeconds: 90 }));

describe("a dry run", () => {
  it("returns the program before and after an add, and stores nothing", async () => {
    const press = (await createExercise({ name: "Front squat" })).id;
    const r = await write({ operation: "add", programId, exerciseId: press, sets: threeSets(60, 60, 60) }, { dryRun: true });
    expect(r.programVersion).toBeUndefined();
    expect(r.before.exercises.map((e) => e.exerciseName)).toEqual(["Back squat"]);
    expect(r.after.exercises.map((e) => e.exerciseName)).toEqual(["Back squat", "Front squat"]);
    expect(r.after.exercises[1].sets).toHaveLength(3);
    expect(r.check).not.toBeNull();
    expect(await liveSlots()).toHaveLength(1);
    expect(await revisionCount()).toBe(0);
    expect(await version()).toBe(1);
  });

  it("returns the program without a removed slot, and stores nothing", async () => {
    const r = await write({ operation: "remove", programExerciseId: slotId }, { dryRun: true });
    expect(r.after.exercises).toHaveLength(0);
    expect(await liveSlots()).toHaveLength(1);
    expect(await liveSets()).toHaveLength(3);
    expect(await revisionCount()).toBe(0);
  });

  it("does not run the due weekly sync on a set list, and stores nothing", async () => {
    const [cycle] = await db
      .insert(trainingCycles)
      .values({ userId: me, name: "Block", durationWeeks: 8, status: "active", startDate: toDateStr(new Date()) })
      .returning();
    await db.insert(trainingCycleSlots).values({ trainingCycleId: cycle.id, programId, dayOfWeek: 1 });

    const r = await write({ operation: "update", programExerciseId: slotId, sets: threeSets(80, 80, 80).concat({ setNumber: 4, targetReps: 8, weightKg: 80, restTimeSeconds: 90 }) }, { dryRun: true });
    expect(r.after.exercises[0].sets).toHaveLength(4);
    expect(await liveSets()).toHaveLength(3);
    const [row] = await db.select().from(trainingCycles).where(eq(trainingCycles.id, cycle.id));
    expect(row.lastSyncedWeek).toBeNull();
    expect(await revisionCount()).toBe(0);
  });

  it("returns the program in the new order, and stores nothing", async () => {
    const second = (await createExercise({ name: "Leg press" })).id;
    const added = await write({ operation: "add", programId, exerciseId: second });
    const r = await write({ operation: "reorder", programId, order: [added.programExerciseId!, slotId] }, { dryRun: true, expectedVersion: 2 });
    expect(r.before.exercises.map((e) => e.exerciseName)).toEqual(["Back squat", "Leg press"]);
    expect(r.after.exercises.map((e) => e.exerciseName)).toEqual(["Leg press", "Back squat"]);
    expect((await liveSlots()).map((s) => s.orderIndex)).toEqual([0, 1]);
    expect(await version()).toBe(2);
  });

  it("still throws a refusal", async () => {
    const e = await refusal(write({ operation: "update", programExerciseId: slotId, sets: [{ id: 999999, setNumber: 1 }] }, { dryRun: true }));
    expect(e).toBeInstanceOf(PlanStateError);
  });
});

describe("a real write", () => {
  it("returns the snapshots and the new version", async () => {
    const r = await write({ operation: "update", programExerciseId: slotId, notes: "Belt on" });
    expect(r.programVersion).toBe(2);
    expect(r.before.exercises[0].notes).toBeNull();
    expect(r.after.exercises[0].notes).toBe("Belt on");
    expect(await version()).toBe(2);
  });

  it("throws typed errors", async () => {
    const other = (await createUser()).id;
    const theirs = await refusal(
      writeProgramExercise(assistantContext(other, "chat", "Test"), { operation: "remove", programExerciseId: slotId }, { lc: await limitContext(other), override: NO_OVERRIDE }),
    );
    expect(theirs).toBeInstanceOf(PlanNotFoundError);
    expect((theirs as Error).message).toBe("Exercise slot not found");
    expect(await refusal(write({ operation: "remove", programExerciseId: slotId }, { expectedVersion: 5 }))).toBeInstanceOf(PlanConflictError);
    // A step on a strength exercise breaks a step rule: a refusal with its reason.
    const steps = await refusal(write({ operation: "add", programId, exerciseId: lift, sets: [{ setNumber: 1, stepKind: "work", durationSeconds: 600 }] }));
    expect(steps).toBeInstanceOf(PlanStateError);
    expect((steps as Error).message).toMatch(/only a swim, bike or run exercise can hold steps/);
    expect(await liveSlots()).toHaveLength(1);
  });
});

describe("refuseOpenWorkout", () => {
  it("refuses a remove and a swap while a workout is in progress, and allows other edits", async () => {
    await createSession(me, programId);
    const press = (await createExercise()).id;
    const opts = { refuseOpenWorkout: true };
    const removed = await refusal(write({ operation: "remove", programExerciseId: slotId }, opts));
    expect(removed).toBeInstanceOf(OpenWorkoutError);
    expect(refusalText(removed)).toContain("workout is in progress");
    expect(await refusal(write({ operation: "update", programExerciseId: slotId, exerciseId: press }, opts))).toBeInstanceOf(OpenWorkoutError);
    expect((await liveSlots())[0]).toMatchObject({ exerciseId: lift, deletedAt: null });

    const notes = await write({ operation: "update", programExerciseId: slotId, exerciseId: lift, notes: "Slow" }, opts);
    expect(notes.programVersion).toBe(2);
  });

  it("is off unless asked, as for MCP", async () => {
    await createSession(me, programId);
    const r = await write({ operation: "remove", programExerciseId: slotId });
    expect(r.programVersion).toBe(2);
  });
});

describe("guardEngine", () => {
  const guard = { guardEngine: true };

  it("refuses a set list that only moves the working weight, and changes nothing", async () => {
    const e = await refusal(write({ operation: "update", programExerciseId: slotId, sets: threeSets(70, 70, 70) }, guard));
    expect(e).toBeInstanceOf(PlanStateError);
    expect((e as Error).message).toBe(ENGINE_GUARD_REFUSAL);
    expect((await liveSets()).map((s) => Number(s.weightKg))).toEqual([80, 80, 80]);
    expect(await revisionCount()).toBe(0);
  });

  it("refuses new reps on every working set too", async () => {
    const sets = threeSets(80, 80, 80).map((s) => ({ ...s, targetReps: 5 }));
    expect(await refusal(write({ operation: "update", programExerciseId: slotId, sets }, guard))).toBeInstanceOf(PlanStateError);
  });

  it("allows a pyramid on the same sets and restarts the engine's window", async () => {
    expect(await configAt()).toBeNull();
    await write({ operation: "update", programExerciseId: slotId, sets: threeSets(70, 80, 90) }, guard);
    expect((await liveSets()).map((s) => Number(s.weightKg))).toEqual([70, 80, 90]);
    expect(await configAt()).not.toBeNull();
  });

  it("allows more sets and restarts the engine's window", async () => {
    await write({ operation: "update", programExerciseId: slotId, sets: threeSets(80, 80, 80, 80) }, guard);
    expect(await liveSets()).toHaveLength(4);
    expect(await configAt()).not.toBeNull();
  });

  it("leaves a change that keeps the working weight and reps alone", async () => {
    const sets = threeSets(80, 80, 80).map((s) => ({ ...s, restTimeSeconds: 120 }));
    await write({ operation: "update", programExerciseId: slotId, sets }, guard);
    expect((await liveSets()).map((s) => s.restTimeSeconds)).toEqual([120, 120, 120]);
    expect(await configAt()).toBeNull();
  });

  it("allows new weights with a swap: the new exercise has its own history", async () => {
    const front = (await createExercise()).id;
    await write({ operation: "update", programExerciseId: slotId, exerciseId: front, sets: threeSets(60, 60, 60) }, guard);
    expect((await liveSets()).map((s) => Number(s.weightKg))).toEqual([60, 60, 60]);
  });

  it("is off unless asked, as for MCP", async () => {
    await write({ operation: "update", programExerciseId: slotId, sets: threeSets(70, 70, 70) });
    expect((await liveSets()).map((s) => Number(s.weightKg))).toEqual([70, 70, 70]);
    expect(await configAt()).toBeNull();
  });
});
