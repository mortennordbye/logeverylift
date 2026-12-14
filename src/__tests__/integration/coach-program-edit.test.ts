import { db } from "@/db";
import { plannedSessions, programExercises, programSets, programs, trainingCycleSlots, trainingCycles, users } from "@/db/schema";
import { getAssistantChanges, undoPlanChangeSet } from "@/lib/actions/plan-revisions";
import { applyCoachChange, refusalText } from "@/lib/coach/apply";
import { runChatTool, type ToolContext } from "@/lib/coach/chat-tools";
import { PROGRAM_EDIT_REFUSES } from "@/lib/coach/program-edit";
import { ENGINE_GUARD_REFUSAL } from "@/lib/program-exercise-write";
import { limitContext } from "@/lib/training-limits";
import { COACH_CHAT_CLIENT_ID } from "@/lib/utils/coach";
import type { ChatProposal } from "@/lib/utils/coach-chat";
import { and, asc, eq, isNull } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExercise, createProgram, createSession, createUser } from "./factories";
import { asUser } from "./setup";

/**
 * The coach chat's program edit card against a real database: the propose
 * tool (a dry run of the shared write), Apply as the coach chat, and Undo in
 * Changes, for each operation, with the refusals. The weights are made up.
 */

const TODAY = "2026-12-10";
let me: string;
let programId: number;
let squat: number;
let bench: number;
let legExt: number;
let front: number;
let slot: { squat: number; bench: number; legExt: number };

beforeEach(async () => {
  me = (await createUser({ timeZone: "UTC" })).id;
  asUser(me);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`));
  squat = (await createExercise({ name: "Back squat", equipment: "barbell" })).id;
  bench = (await createExercise({ name: "Bench press", equipment: "barbell" })).id;
  legExt = (await createExercise({ name: "Leg extension", equipment: "machine" })).id;
  front = (await createExercise({ name: "Front squat", equipment: "barbell" })).id;
  const three = (reps: number, kg: number, rest: number) => [1, 2, 3].map(() => ({ targetReps: reps, weightKg: String(kg), restTimeSeconds: rest }));
  const made = await createProgram(me, [
    { exerciseId: squat, sets: three(5, 100, 180) },
    { exerciseId: bench, sets: three(8, 60, 120) },
    { exerciseId: legExt, sets: three(12, 40, 60) },
  ]);
  programId = made.program.id;
  await db.update(programs).set({ name: "Strength A" }).where(eq(programs.id, programId));
  slot = { squat: made.slots[0].programExerciseId, bench: made.slots[1].programExerciseId, legExt: made.slots[2].programExerciseId };
});

afterEach(() => vi.useRealTimers());

const version = async (id = programId) => (await db.select({ v: programs.version }).from(programs).where(eq(programs.id, id)))[0].v;

/** Ask the chat's tool for a card, as the model would. */
async function propose(edit: Record<string, unknown>, extra: Record<string, unknown> = {}, ctx: ToolContext = { userId: me, today: TODAY, proposals: [] }) {
  const before = ctx.proposals.length;
  const out = (await runChatTool(ctx, "propose_program_edit", { programId, expectedVersion: await version(), edit, reason: "Made-up reason.", ...extra })) as Record<string, unknown>;
  return { out, card: ctx.proposals[before] as ChatProposal | undefined };
}

/** Tap Apply on a card, as the chat's Apply does. */
async function apply(card: ChatProposal) {
  await applyCoachChange(me, COACH_CHAT_CLIENT_ID, card.change, await limitContext(me));
}

/** Undo the coach chat's latest change set in Changes. */
async function undo() {
  const changes = await getAssistantChanges();
  if (!changes.success) throw new Error(changes.error);
  expect(changes.data[0].clientName).toBe("Coach chat");
  expect((await undoPlanChangeSet({ changeSetId: changes.data[0].changeSetId })).success).toBe(true);
}

/** The program as the athlete sees it: its name and each live slot's exercise and sets. */
async function plan() {
  const [p] = await db.select({ name: programs.name }).from(programs).where(eq(programs.id, programId));
  const slots = await db
    .select({ id: programExercises.id, exerciseId: programExercises.exerciseId, notes: programExercises.notes })
    .from(programExercises)
    .where(and(eq(programExercises.programId, programId), isNull(programExercises.deletedAt)))
    .orderBy(asc(programExercises.orderIndex), asc(programExercises.id));
  const out = [];
  for (const s of slots) {
    const sets = await db
      .select({ id: programSets.id, reps: programSets.targetReps, kg: programSets.weightKg, rest: programSets.restTimeSeconds })
      .from(programSets)
      .where(and(eq(programSets.programExerciseId, s.id), isNull(programSets.deletedAt)))
      .orderBy(asc(programSets.setNumber));
    out.push({ ...s, sets });
  }
  return { name: p.name, slots: out };
}

const sets = (...rows: [number, number, number][]) => rows.map(([targetReps, weightKg, restSeconds], i) => ({ setNumber: i + 1, targetReps, weightKg, restSeconds }));

describe("propose_program_edit, Apply and Undo", () => {
  it("swaps an exercise: the card shows the old and new sets, Apply writes it as the coach chat, Undo puts it back", async () => {
    const before = await plan();
    const { out, card } = await propose({ operation: "update", programExerciseId: slot.squat, exerciseId: front, sets: sets([5, 80, 180], [5, 80, 180], [5, 80, 180]) });
    expect(out.error).toBeUndefined();
    expect(card!.title).toBe("Strength A · Back squat becomes Front squat");
    expect(card!.lines).toEqual({
      scope: "Strength A, every session from now on",
      steps: [
        { lead: "Before", text: "3 × 5 · 100 kg · rest 3 min" },
        { lead: "After", text: "3 × 5 · 80 kg · rest 3 min" },
        { lead: "Place", text: "First exercise, as before" },
      ],
      warning: { label: "History", text: "stays for Back squat. Front squat starts its own progression." },
    });
    // The input is stored, never the result.
    expect(card!.change).toEqual({
      kind: "program_edit",
      programId,
      expectedVersion: 1,
      edit: { operation: "update", programExerciseId: slot.squat, exerciseId: front, sets: sets([5, 80, 180], [5, 80, 180], [5, 80, 180]) },
      reason: "Made-up reason.",
    });
    expect(await plan()).toEqual(before);
    expect(await version()).toBe(1);

    await apply(card!);
    const after = await plan();
    expect(after.slots[0]).toMatchObject({ id: slot.squat, exerciseId: front, sets: before.slots[0].sets.map((s) => ({ ...s, kg: "80.00" })) });
    expect(after.slots.slice(1)).toEqual(before.slots.slice(1));
    expect(await version()).toBe(2);

    await undo();
    expect(await plan()).toEqual(before);
  });

  it("adds an exercise at a place, with its sets", async () => {
    const rdl = (await createExercise({ name: "Romanian deadlift" })).id;
    const { card } = await propose({ operation: "add", exerciseId: rdl, orderIndex: 1, sets: sets([8, 70, 120], [8, 70, 120], [8, 70, 120]) });
    expect(card!.title).toBe("Strength A · add Romanian deadlift");
    expect(card!.lines!.steps).toEqual([
      { lead: "Before", text: "Not in the program" },
      { lead: "After", text: "3 × 8 · 70 kg · rest 2 min" },
      { lead: "Place", text: "Second exercise, after Back squat" },
    ]);
    expect(card!.lines!.warning).toBeUndefined();
    await apply(card!);
    expect((await plan()).slots.map((s) => s.exerciseId)).toEqual([squat, rdl, bench, legExt]);
    await undo();
    expect((await plan()).slots.map((s) => s.exerciseId)).toEqual([squat, bench, legExt]);
  });

  it("replaces a set list with a pyramid, keeping the set ids", async () => {
    const before = await plan();
    const { card } = await propose({ operation: "update", programExerciseId: slot.bench, sets: sets([8, 60, 120], [6, 65, 120], [4, 70, 150]) });
    expect(card!.title).toBe("Bench press · new set list");
    expect(card!.lines!.steps).toEqual([
      { lead: "Before", text: "3 × 8 · 60 kg · rest 2 min" },
      { lead: "After", text: "1 × 8 · 60 kg · rest 2 min, 1 × 6 · 65 kg · rest 2 min, 1 × 4 · 70 kg · rest 2 min 30 s" },
    ]);
    await apply(card!);
    const after = await plan();
    expect(after.slots[1].sets.map((s) => s.id)).toEqual(before.slots[1].sets.map((s) => s.id));
    expect(after.slots[1].sets.map((s) => [s.reps, s.kg, s.rest])).toEqual([
      [8, "60.00", 120],
      [6, "65.00", 120],
      [4, "70.00", 150],
    ]);
  });

  it("removes an exercise; its history stays, and Undo brings it back", async () => {
    const before = await plan();
    const { card } = await propose({ operation: "remove", programExerciseId: slot.legExt });
    expect(card!.title).toBe("Strength A · remove Leg extension");
    expect(card!.lines!.steps).toEqual([
      { lead: "Before", text: "3 × 12 · 40 kg · rest 1 min" },
      { lead: "After", text: "Not in the program" },
    ]);
    expect(card!.lines!.warning).toEqual({ label: "History", text: "stays for Leg extension." });
    await apply(card!);
    expect((await plan()).slots.map((s) => s.exerciseId)).toEqual([squat, bench]);
    await undo();
    expect(await plan()).toEqual(before);
  });

  it("reorders the exercises", async () => {
    const { card } = await propose({ operation: "reorder", order: [slot.bench, slot.squat, slot.legExt] });
    expect(card!.title).toBe("Strength A · new order");
    expect(card!.lines!.steps).toEqual([
      { lead: "Before", text: "Back squat, Bench press, Leg extension" },
      { lead: "After", text: "Bench press, Back squat, Leg extension" },
    ]);
    await apply(card!);
    expect((await plan()).slots.map((s) => s.exerciseId)).toEqual([bench, squat, legExt]);
    await undo();
    expect((await plan()).slots.map((s) => s.exerciseId)).toEqual([squat, bench, legExt]);
  });

  it("renames the program", async () => {
    const { card } = await propose({ operation: "rename", name: "Lower A" });
    expect(card!.title).toBe("Strength A becomes Lower A");
    expect(card!.lines!.steps).toEqual([
      { lead: "Before", text: "Strength A" },
      { lead: "After", text: "Lower A" },
    ]);
    expect((await plan()).name).toBe("Strength A");
    await apply(card!);
    expect((await plan()).name).toBe("Lower A");
    expect(await version()).toBe(2);
    await undo();
    expect((await plan()).name).toBe("Strength A");
  });

  it("names the next session in the scope line", async () => {
    const [cycle] = await db.insert(trainingCycles).values({ userId: me, name: "Block", durationWeeks: 4, status: "active", startDate: "2026-12-07" }).returning();
    await db.insert(plannedSessions).values([
      { userId: me, cycleId: cycle.id, date: "2026-12-11", programId },
      { userId: me, cycleId: cycle.id, date: "2026-12-14", programId },
    ]);
    const { card } = await propose({ operation: "rename", name: "Lower A" });
    expect(card!.lines!.scope).toBe("Strength A, every session · Fri 11 Dec and 1 more");
  });

  it("sends the model the card's lines, never a note's text", async () => {
    const { out, card } = await propose({ operation: "update", programExerciseId: slot.bench, notes: "Private cue about my shoulder" });
    expect(card!.title).toBe("Bench press · new note");
    expect(out).toEqual({
      proposed: "Bench press · new note",
      note: "The athlete sees this as a card and decides. Nothing has changed yet.",
      data: { scope: "Strength A, every session from now on", steps: ["Note New note"] },
    });
    expect(JSON.stringify(out)).not.toContain("shoulder");
    await apply(card!);
    expect((await plan()).slots[1].notes).toBe("Private cue about my shoulder");
  });
});

describe("refusals", () => {
  it("refuses at Apply when the program changed after the card", async () => {
    const { card } = await propose({ operation: "remove", programExerciseId: slot.legExt });
    await db.update(programs).set({ version: 5 }).where(eq(programs.id, programId));
    const e = await apply(card!).catch((x: unknown) => x);
    expect(refusalText(e)).toBe("This changed after the coach read it.");
    expect((await plan()).slots).toHaveLength(3);
  });

  it("refuses at Apply when the program was deleted after the card", async () => {
    const { card } = await propose({ operation: "update", programExerciseId: slot.bench, notes: "Slow" });
    await db.update(programs).set({ deletedAt: new Date() }).where(eq(programs.id, programId));
    const e = await apply(card!).catch((x: unknown) => x);
    expect(refusalText(e)).toBe("This is no longer in your plan.");
  });

  it("refuses a card made from an old version, and tells the model to read again", async () => {
    const { out, card } = await propose({ operation: "rename", name: "Lower A" }, { expectedVersion: 7 });
    expect(card).toBeUndefined();
    expect(out.error).toBe("The program changed after you read it. Read get_program again for its version.");
  });

  it("refuses an edit that breaks a training limit, with its numbers, and the chat cannot override it", async () => {
    await db.update(users).set({ enduranceEnabled: true }).where(eq(users.id, me));
    const run = (await createExercise({ name: "Long run", category: "cardio", discipline: "run" })).id;
    const legs = (await createExercise({ name: "Heavy squat", bodyArea: "lower_body", movementPattern: "squat", equipment: "barbell" })).id;
    const longRun = (await createProgram(me, [{ exerciseId: run, sets: [{ durationSeconds: 100 * 60, targetReps: null, weightKg: null }] }])).program.id;
    const upper = (await createProgram(me, [{ exerciseId: bench, sets: [{}, {}, {}] }])).program.id;
    const [cycle] = await db.insert(trainingCycles).values({ userId: me, name: "Block", durationWeeks: 4, status: "active", startDate: "2026-12-07" }).returning();
    await db.insert(trainingCycleSlots).values([
      { trainingCycleId: cycle.id, dayOfWeek: 1, programId: upper },
      { trainingCycleId: cycle.id, dayOfWeek: 2, programId: longRun },
    ]);
    const ctx: ToolContext = { userId: me, today: TODAY, proposals: [] };
    const edit = { operation: "add", exerciseId: legs, sets: sets([5, 100, 180], [5, 100, 180], [5, 100, 180], [5, 100, 180]) };
    const out = (await runChatTool(ctx, "propose_program_edit", { programId: upper, expectedVersion: 1, edit, reason: "x" })) as Record<string, unknown>;
    expect(ctx.proposals).toHaveLength(0);
    expect(out.error).toContain("(4 heavy leg sets) is 1 day before the key session");
    const override = await runChatTool(ctx, "propose_program_edit", { programId: upper, expectedVersion: 1, edit, reason: "x", overrideLimits: ["heavy_legs_before_key"] });
    expect(override).toMatchObject({ error: "Bad input", note: PROGRAM_EDIT_REFUSES });
  });

  it("refuses a set list that only corrects the working weight: that is the strength card", async () => {
    const { out, card } = await propose({ operation: "update", programExerciseId: slot.bench, sets: sets([8, 55, 120], [8, 55, 120], [8, 55, 120]) });
    expect(card).toBeUndefined();
    expect(out.error).toBe(ENGINE_GUARD_REFUSAL);
  });

  it("refuses to remove an exercise while a workout is in progress, at propose and at Apply", async () => {
    const { card } = await propose({ operation: "remove", programExerciseId: slot.legExt });
    expect(card).toBeDefined();
    await createSession(me, programId);
    const later = await propose({ operation: "remove", programExerciseId: slot.legExt });
    expect(later.card).toBeUndefined();
    expect(later.out.error).toBe("A workout is in progress on this program. Apply it after the workout is finished.");
    const e = await apply(card!).catch((x: unknown) => x);
    expect(refusalText(e)).toBe("A workout is in progress on this program. Apply it after the workout is finished.");
    expect((await plan()).slots).toHaveLength(3);
  });

  it("never edits swim, bike or run steps (D4); removing or reordering a run is fine", async () => {
    const run = (await createExercise({ name: "Easy run", category: "cardio", discipline: "run" })).id;
    const runSlot = (await createProgram(me, [{ exerciseId: run, sets: [{ durationSeconds: 1800, targetReps: null, weightKg: null }] }])).slots[0].programExerciseId;
    // The run in this program, as a second slot.
    await db.update(programExercises).set({ programId, orderIndex: 3 }).where(eq(programExercises.id, runSlot));
    const d4 = "The chat does not edit swim, bike or run steps, or swap a swim, bike or run exercise. Edit the steps in the app, or ask the athlete to.";
    for (const edit of [
      { operation: "update", programExerciseId: runSlot, sets: [{ setNumber: 1, durationSeconds: 2400 }] },
      { operation: "update", programExerciseId: runSlot, exerciseId: bench },
      { operation: "update", programExerciseId: slot.legExt, exerciseId: run },
      { operation: "add", exerciseId: run, sets: [{ setNumber: 1, durationSeconds: 2400 }] },
    ]) {
      const { out, card } = await propose(edit);
      expect(card, JSON.stringify(edit)).toBeUndefined();
      expect(out.error).toBe(d4);
    }
    // Step fields, a workout tree, tests and the retired settings fail by name.
    for (const edit of [
      { operation: "add", exerciseId: run, workout: { sport: "run", steps: [] } },
      { operation: "add", exerciseId: run, runTest: "outdoor" },
      { operation: "update", programExerciseId: slot.bench, sets: [{ setNumber: 1, stepKind: "work", durationSeconds: 60 }] },
      { operation: "update", programExerciseId: slot.bench, progressionMode: "weight" },
      { operation: "update", programExerciseId: slot.bench, progressionApplyToPlan: true },
    ]) {
      const { out, card } = await propose(edit);
      expect(card, JSON.stringify(edit)).toBeUndefined();
      expect(out).toMatchObject({ error: "Bad input", note: PROGRAM_EDIT_REFUSES });
    }
    expect((await propose({ operation: "remove", programExerciseId: runSlot })).card!.title).toBe("Strength A · remove Easy run");
    expect((await propose({ operation: "reorder", order: [runSlot, slot.squat, slot.bench, slot.legExt] })).card!.title).toBe("Strength A · new order");
  });

  it("makes one card per program in one answer, strength or program card", async () => {
    const ctx: ToolContext = { userId: me, today: TODAY, proposals: [] };
    expect((await propose({ operation: "rename", name: "Lower A" }, {}, ctx)).card).toBeDefined();
    const fix = await runChatTool(ctx, "propose_strength_fix", { programExerciseId: slot.bench, patch: { restSeconds: 150 }, reason: "x" });
    expect(fix).toMatchObject({ error: expect.stringContaining("already has a card in this answer") });
    expect((await propose({ operation: "remove", programExerciseId: slot.legExt }, {}, ctx)).out.error).toContain("already has a card in this answer");

    const other: ToolContext = { userId: me, today: TODAY, proposals: [] };
    expect(await runChatTool(other, "propose_strength_fix", { programExerciseId: slot.bench, patch: { restSeconds: 150 }, reason: "x" })).not.toHaveProperty("error");
    expect((await propose({ operation: "rename", name: "Lower A" }, {}, other)).out.error).toContain("already has a card in this answer");
    // Another program still takes its card.
    const second = (await createProgram(me, [{ exerciseId: bench, sets: [{}] }])).program.id;
    const out = await runChatTool(other, "propose_program_edit", { programId: second, expectedVersion: 1, edit: { operation: "rename", name: "Upper B" }, reason: "x" });
    expect(out).not.toHaveProperty("error");
    expect(other.proposals).toHaveLength(2);
  });

  it("refuses a slot of another program, a one-day copy and another user's program", async () => {
    const second = await createProgram(me, [{ exerciseId: bench, sets: [{}] }]);
    expect((await propose({ operation: "remove", programExerciseId: second.slots[0].programExerciseId })).out.error).toBe(
      "No such exercise in this program. Read get_program for the programExerciseId.",
    );
    await db.update(programs).set({ forPlannedSessionId: 1 }).where(eq(programs.id, programId));
    expect((await propose({ operation: "rename", name: "Lower A" })).out.error).toBe("No such program. Read get_program for the programId.");
    await db.update(programs).set({ forPlannedSessionId: null }).where(eq(programs.id, programId));
    const ctx: ToolContext = { userId: (await createUser()).id, today: TODAY, proposals: [] };
    expect(await runChatTool(ctx, "propose_program_edit", { programId, expectedVersion: 1, edit: { operation: "rename", name: "Mine" }, reason: "x" })).toEqual({
      error: "No such program. Read get_program for the programId.",
    });
  });

  it("refuses an exercise the athlete cannot use, and an edit that changes nothing", async () => {
    const theirs = (await createExercise({ name: "Their squat", userId: (await createUser()).id })).id;
    expect((await propose({ operation: "update", programExerciseId: slot.squat, exerciseId: theirs })).out.error).toContain("Exercise not found");
    expect((await propose({ operation: "rename", name: "Strength A" })).out.error).toBe("The edit changes nothing on Strength A that the card shows.");
  });
});

describe("find_exercises", () => {
  it("finds built-in exercises and the athlete's own, never another user's", async () => {
    const mine = (await createExercise({ name: "Zercher squat mine", userId: me })).id;
    await createExercise({ name: "Zercher squat theirs", userId: (await createUser()).id });
    const out = (await runChatTool({ userId: me, today: TODAY, proposals: [] }, "find_exercises", { query: "zercher" })) as { exercises: { id: number; name: string }[] };
    expect(out.exercises.map((e) => e.id)).toEqual([mine]);
  });
});
