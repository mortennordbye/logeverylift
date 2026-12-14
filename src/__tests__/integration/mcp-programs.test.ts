import { db } from "@/db";
import { getAssistantChanges, undoPlanChangeSet } from "@/lib/actions/plan-revisions";
import { programExercises, programSets } from "@/db/schema";
import { registerProgramTools } from "@/lib/mcp/tools/programs";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { beforeEach, describe, expect, it } from "vitest";
import { createExercise, createProgram, createUser } from "./factories";
import { asUser } from "./setup";

type Handler = (args: Record<string, unknown>) => Promise<{
  content: { text: string }[];
  isError?: boolean;
}>;

/**
 * The program tools as one token's holder reaches them. The input is parsed
 * with the tool's own schema first, as the MCP SDK does before it calls the
 * handler, so a key the schema drops is dropped here too.
 */
function toolsFor(userId: string) {
  const tools = new Map<string, { schema: z.ZodTypeAny; handler: Handler }>();
  registerProgramTools(
    {
      registerTool: (name: string, config: { inputSchema: z.ZodRawShape }, handler: Handler) =>
        tools.set(name, { schema: z.object(config.inputSchema), handler }),
    } as unknown as McpServer,
    userId,
  );
  return async (name: string, args: Record<string, unknown>) => {
    const tool = tools.get(name)!;
    const parsed = tool.schema.safeParse(args);
    if (!parsed.success) return { isError: true, raw: parsed.error.message };
    const result = await tool.handler(parsed.data as Record<string, unknown>);
    return { ...result, raw: result.content[0].text };
  };
}

let me: string;
let other: string;

beforeEach(async () => {
  me = (await createUser()).id;
  other = (await createUser()).id;
});

const setsOf = (programExerciseId: number) =>
  db
    .select()
    .from(programSets)
    .where(eq(programSets.programExerciseId, programExerciseId))
    .orderBy(asc(programSets.setNumber));

describe("edit_program_exercise update with sets", () => {
  it("stores every planned-set field the tool accepts", async () => {
    const lift = await createExercise();
    const { slots } = await createProgram(me, [{ exerciseId: lift.id, sets: [{}] }]);
    const call = toolsFor(me);

    const result = await call("edit_program_exercise", {
      operation: "update",
      programExerciseId: slots[0].programExerciseId,
      reason: "Test",
      expectedVersion: 1,
      sets: [
        {
          setNumber: 1,
          targetReps: 10,
          repRangeMin: 8,
          repRangeMax: 12,
          targetRir: 2,
          targetHeartRateZone: 4,
          sessionRole: "work",
          startDelaySeconds: 10,
        },
      ],
    });

    expect(result.isError).toBeFalsy();
    const [set] = await setsOf(slots[0].programExerciseId);
    expect(set).toMatchObject({
      repRangeMin: 8,
      repRangeMax: 12,
      targetRir: 2,
      targetHeartRateZone: 4,
      sessionRole: "work",
      startDelaySeconds: 10,
    });
  });

  it("fails on an unknown set field and changes nothing", async () => {
    const lift = await createExercise();
    const { slots } = await createProgram(me, [{ exerciseId: lift.id, sets: [{ targetReps: 5 }] }]);
    const call = toolsFor(me);

    const result = await call("edit_program_exercise", {
      operation: "update",
      programExerciseId: slots[0].programExerciseId,
      reason: "Test",
      expectedVersion: 1,
      sets: [{ setNumber: 1, targetReps: 10, targetRpe: 8 }],
    });

    expect(result.isError).toBe(true);
    expect(result.raw).toContain("targetRpe");
    const [set] = await setsOf(slots[0].programExerciseId);
    expect(set.targetReps).toBe(5);
  });

  it("refuses a rep range whose min is above its max", async () => {
    const lift = await createExercise();
    const { slots } = await createProgram(me, [{ exerciseId: lift.id, sets: [{}] }]);
    const result = await toolsFor(me)("edit_program_exercise", {
      operation: "update",
      programExerciseId: slots[0].programExerciseId,
      reason: "Test",
      expectedVersion: 1,
      sets: [{ setNumber: 1, repRangeMin: 12, repRangeMax: 8 }],
    });
    expect(result.isError).toBe(true);
  });
});

describe("edit_program_exercise update with an exerciseId", () => {
  it("refuses another user's custom exercise and keeps the slot's exercise", async () => {
    const lift = await createExercise();
    const theirs = await createExercise({ userId: other });
    const { slots } = await createProgram(me, [{ exerciseId: lift.id, sets: [{}] }]);

    const result = await toolsFor(me)("edit_program_exercise", {
      operation: "update",
      programExerciseId: slots[0].programExerciseId,
      reason: "Test",
      expectedVersion: 1,
      exerciseId: theirs.id,
    });

    expect(result.isError).toBe(true);
    const [slot] = await db
      .select({ exerciseId: programExercises.exerciseId })
      .from(programExercises)
      .where(eq(programExercises.id, slots[0].programExerciseId));
    expect(slot.exerciseId).toBe(lift.id);
  });

  it("accepts a system exercise and the user's own custom exercise", async () => {
    const lift = await createExercise();
    const system = await createExercise();
    const mine = await createExercise({ userId: me });
    const { slots } = await createProgram(me, [{ exerciseId: lift.id, sets: [{}] }]);
    const call = toolsFor(me);
    const id = slots[0].programExerciseId;

    for (const [i, exerciseId] of [system.id, mine.id].entries()) {
      const result = await call("edit_program_exercise", {
        operation: "update",
        programExerciseId: id,
        exerciseId,
        reason: "Test",
        expectedVersion: i + 1,
      });
      expect(result.isError).toBeFalsy();
      const [slot] = await db
        .select({ exerciseId: programExercises.exerciseId })
        .from(programExercises)
        .where(eq(programExercises.id, id));
      expect(slot.exerciseId).toBe(exerciseId);
    }
  });
});

describe("edit_program_exercise on a set the weekly sync owns", () => {
  // A "work" set with a peak anchor: the sync sets its zone and rest by phase.
  async function workSet() {
    const run = await createExercise({ category: "cardio", discipline: "run" });
    const { program, slots } = await createProgram(me, [
      {
        exerciseId: run.id,
        sets: [{ durationSeconds: 300, peakDurationSeconds: 300, sessionRole: "work", targetHeartRateZone: 4, restTimeSeconds: 120, targetReps: null }],
      },
    ]);
    return { programId: program.id, programExerciseId: slots[0].programExerciseId, setId: slots[0].setIds[0] };
  }
  const update = (w: Awaited<ReturnType<typeof workSet>>, set: Record<string, unknown>) =>
    toolsFor(me)("edit_program_exercise", {
      operation: "update",
      programExerciseId: w.programExerciseId,
      sets: [{ id: w.setId, setNumber: 1, durationSeconds: 300, ...set }],
      reason: "Test",
      expectedVersion: 1,
    });

  it("refuses a different zone or rest and changes nothing", async () => {
    const w = await workSet();
    const zone = await update(w, { targetHeartRateZone: 3 });
    expect(zone.isError).toBe(true);
    expect(zone.raw).toContain("send sessionRole: null");
    expect((await update(w, { restTimeSeconds: 60 })).isError).toBe(true);
    const [set] = await setsOf(w.programExerciseId);
    expect(set).toMatchObject({ targetHeartRateZone: 4, restTimeSeconds: 120, sessionRole: "work" });
  });

  it("keeps the sync's zone and rest when the set list leaves them out", async () => {
    const w = await workSet();
    const result = await update(w, { durationSeconds: 360 });
    expect(result.isError, result.raw).toBeFalsy();
    const [set] = await setsOf(w.programExerciseId);
    expect(set).toMatchObject({ durationSeconds: 360, targetHeartRateZone: 4, restTimeSeconds: 120 });
  });

  it("applies them once sessionRole null takes the set out of the sync's control", async () => {
    const w = await workSet();
    const result = await update(w, { sessionRole: null, targetHeartRateZone: 2, restTimeSeconds: 30 });
    expect(result.isError, result.raw).toBeFalsy();
    const [set] = await setsOf(w.programExerciseId);
    expect(set).toMatchObject({ sessionRole: null, targetHeartRateZone: 2, restTimeSeconds: 30 });
  });
});

const slotRows = (programId: number) =>
  db
    .select()
    .from(programExercises)
    .where(eq(programExercises.programId, programId))
    .orderBy(asc(programExercises.id));

/** Undo the user's latest assistant change set, as the Changes page does. */
async function undoLatest() {
  asUser(me);
  const feed = await getAssistantChanges();
  expect(feed.success).toBe(true);
  const changeSetId = feed.success ? feed.data[0].changeSetId : "";
  const undone = await undoPlanChangeSet({ changeSetId });
  expect(undone.success).toBe(true);
}

describe("edit_program_exercise remove", () => {
  it("soft deletes the slot and its sets, and Undo brings them back", async () => {
    const lift = await createExercise();
    const press = await createExercise();
    const { program, slots } = await createProgram(me, [
      { exerciseId: lift.id, sets: [{}, {}] },
      { exerciseId: press.id, sets: [{}] },
    ]);
    const id = slots[0].programExerciseId;

    const result = await toolsFor(me)("edit_program_exercise", { operation: "remove", programExerciseId: id, reason: "Test", expectedVersion: 1 });
    expect(result.isError, result.raw).toBeFalsy();
    expect(JSON.parse(result.raw)).toEqual({ removed: true, programExerciseId: id, programVersion: 2 });
    const [gone] = (await slotRows(program.id)).filter((s) => s.id === id);
    expect(gone.deletedAt).not.toBeNull();
    expect((await setsOf(id)).every((s) => s.deletedAt != null)).toBe(true);

    await undoLatest();
    const back = await slotRows(program.id);
    expect(back.map((s) => [s.id, s.orderIndex, s.deletedAt])).toEqual([
      [id, 0, null],
      [slots[1].programExerciseId, 1, null],
    ]);
    expect((await setsOf(id)).map((s) => [s.id, s.deletedAt])).toEqual(slots[0].setIds.map((setId) => [setId, null]));
  });

  it("refuses another user's slot and a stale version, and removes nothing", async () => {
    const lift = await createExercise();
    const { program, slots } = await createProgram(me, [{ exerciseId: lift.id, sets: [{}] }]);
    const id = slots[0].programExerciseId;

    const theirs = await toolsFor(other)("edit_program_exercise", { operation: "remove", programExerciseId: id, reason: "Test", expectedVersion: 1 });
    expect(theirs.isError).toBe(true);
    expect(theirs.raw).toBe("Error: Exercise slot not found");
    const stale = await toolsFor(me)("edit_program_exercise", { operation: "remove", programExerciseId: id, reason: "Test", expectedVersion: 7 });
    expect(stale.isError).toBe(true);
    expect(stale.raw).toContain("Conflict");
    const [slot] = await slotRows(program.id);
    expect(slot.deletedAt).toBeNull();
  });
});

describe("edit_program_exercise add with orderIndex", () => {
  it("appends at the end without one", async () => {
    const [a, b, c] = [await createExercise(), await createExercise(), await createExercise()];
    const { program } = await createProgram(me, [
      { exerciseId: a.id, sets: [{}] },
      { exerciseId: b.id, sets: [{}] },
    ]);
    const result = await toolsFor(me)("edit_program_exercise", {
      operation: "add",
      programId: program.id,
      exerciseId: c.id,
      reason: "Test",
      expectedVersion: 1,
      sets: [{ setNumber: 1, targetReps: 5, weightKg: 60 }],
    });
    expect(result.isError, result.raw).toBeFalsy();
    expect(JSON.parse(result.raw)).toMatchObject({ exerciseId: c.id, orderIndex: 2, programVersion: 2 });
  });

  it("stores the given orderIndex on the new slot", async () => {
    const [a, b, c] = [await createExercise(), await createExercise(), await createExercise()];
    const { program } = await createProgram(me, [
      { exerciseId: a.id, sets: [{}] },
      { exerciseId: b.id, sets: [{}] },
    ]);
    const result = await toolsFor(me)("edit_program_exercise", {
      operation: "add",
      programId: program.id,
      exerciseId: c.id,
      orderIndex: 0,
      reason: "Test",
      expectedVersion: 1,
    });
    expect(result.isError, result.raw).toBeFalsy();
    const rows = await slotRows(program.id);
    expect(rows.map((s) => [s.exerciseId, s.orderIndex])).toEqual([
      [a.id, 0],
      [b.id, 1],
      [c.id, 0],
    ]);
  });
});

describe("edit_program_exercise update of the exercise", () => {
  it("clears the learned weight stack when the exercise changes, and keeps it otherwise", async () => {
    const cable = await createExercise();
    const other = await createExercise();
    const { slots } = await createProgram(me, [{ exerciseId: cable.id, sets: [{}] }]);
    const id = slots[0].programExerciseId;
    await db.update(programExercises).set({ weightStack: "kg4_5" }).where(eq(programExercises.id, id));
    const call = toolsFor(me);
    const stackOf = async () => (await db.select({ s: programExercises.weightStack }).from(programExercises).where(eq(programExercises.id, id)))[0].s;

    const same = await call("edit_program_exercise", { operation: "update", programExerciseId: id, exerciseId: cable.id, notes: "Slow", reason: "Test", expectedVersion: 1 });
    expect(same.isError, same.raw).toBeFalsy();
    expect(await stackOf()).toBe("kg4_5");

    const swap = await call("edit_program_exercise", { operation: "update", programExerciseId: id, exerciseId: other.id, reason: "Test", expectedVersion: 2 });
    expect(swap.isError, swap.raw).toBeFalsy();
    expect(JSON.parse(swap.raw)).toMatchObject({ updated: true, programExerciseId: id, programVersion: 3 });
    expect(await stackOf()).toBeNull();
  });
});
