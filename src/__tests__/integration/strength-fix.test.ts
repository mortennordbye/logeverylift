import { db } from "@/db";
import { athleteInjuries, programExercises, programSets, programs, workoutSets } from "@/db/schema";
import { getAssistantChanges, undoPlanChangeSet } from "@/lib/actions/plan-revisions";
import { getProgressiveSuggestions } from "@/lib/actions/workout-sets";
import { applyCoachChange, refusalText } from "@/lib/coach/apply";
import { runChatTool, type ToolContext } from "@/lib/coach/chat-tools";
import { registerProgramTools } from "@/lib/mcp/tools/programs";
import { limitContext } from "@/lib/training-limits";
import { COACH_CHAT_CLIENT_ID } from "@/lib/utils/coach";
import type { ChatProposal } from "@/lib/utils/coach-chat";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExercise, createProgram, createSession, createUser } from "./factories";
import { asUser } from "./setup";

/**
 * The strength correction card (docs/plans/coach-gaps.md, package 5) against a
 * real database: the chat's propose tool, Apply, Undo in Changes, the engine
 * after the change, and the MCP patch. The weights are made up. The user
 * lives in Oslo, so a change at 00:30 their time is 23:30 UTC the day before.
 */

let me: string;
let exerciseId: number;
let programId: number;
let slotId: number;
let setIds: number[];

beforeEach(async () => {
  me = (await createUser({ timeZone: "Europe/Oslo" })).id;
  asUser(me);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-08T12:00:00Z"));
  exerciseId = (await createExercise({ name: "Bench press", equipment: "barbell", movementPattern: "push" })).id;
  const { program, slots } = await createProgram(me, [
    {
      exerciseId,
      sets: [
        { setType: "warmup", weightKg: "20", targetReps: 10, restTimeSeconds: 60 },
        { setType: "warmup", weightKg: "40", targetReps: 5, restTimeSeconds: 60 },
        { setType: "warmup", weightKg: "60", targetReps: 3, restTimeSeconds: 60 },
        ...[80, 80, 80].map((kg) => ({ weightKg: String(kg), targetReps: 5, targetRir: 2, restTimeSeconds: 150 })),
      ],
    },
  ]);
  programId = program.id;
  slotId = slots[0].programExerciseId;
  setIds = slots[0].setIds;
  await db.update(programExercises).set({ progressionAdvance: "load", overloadIncrementKg: "2.50", notes: "Pause at the chest" }).where(eq(programExercises.id, slotId));
});

afterEach(() => vi.useRealTimers());

const working = () => setIds.slice(3);

/** A completed session of the slot: 3 working sets of `reps` at `kg`, from `start` to `end` (UTC). */
async function logSession(date: string, kg: number, start: string, end: string, reps = 5, loggedExerciseId = exerciseId) {
  const s = await createSession(me, programId, { date, startTime: new Date(start), endTime: new Date(end), isCompleted: true, feeling: "Good" });
  await db.insert(workoutSets).values(
    working().map((programSetId, i) => ({
      sessionId: s.id,
      exerciseId: loggedExerciseId,
      programExerciseId: slotId,
      programSetId,
      setNumber: i + 4,
      setType: "working",
      prescribedWorkingSets: 3,
      targetReps: 5,
      actualReps: reps,
      weightKg: String(kg),
      rir: 2,
      restTimeSeconds: 150,
      isCompleted: true,
    })),
  );
}

async function nextStep(at: string) {
  vi.setSystemTime(new Date(at));
  const r = await getProgressiveSuggestions(programId);
  if (!r.success) throw new Error(r.error);
  return r.data[working()[0]];
}

/** Ask the chat's tool for a card, as the model would. */
async function propose(patch: Record<string, unknown>, today = "2026-12-10", extra: Record<string, unknown> = {}) {
  const ctx: ToolContext = { userId: me, today, proposals: [] };
  const out = (await runChatTool(ctx, "propose_strength_fix", { programExerciseId: slotId, patch, reason: "Made-up reason.", ...extra })) as Record<string, unknown>;
  return { out, card: ctx.proposals[0] as ChatProposal | undefined };
}

/** Tap Apply on a card, as the chat's Apply does. */
async function apply(card: ChatProposal) {
  await applyCoachChange(me, COACH_CHAT_CLIENT_ID, card.change, await limitContext(me));
}

const liveSets = () =>
  db
    .select()
    .from(programSets)
    .where(and(eq(programSets.programExerciseId, slotId), isNull(programSets.deletedAt)))
    .orderBy(asc(programSets.setNumber));
const slotRow = async () => (await db.select().from(programExercises).where(eq(programExercises.id, slotId)))[0];

describe("propose_strength_fix and Apply", () => {
  it("changes only weight_kg of the working sets and the warm-up rows; every other column and id stays; Undo gives the rows back", async () => {
    const before = await liveSets();
    const slotBefore = await slotRow();

    const { out, card } = await propose({ weightKg: 70 });
    expect(out.error).toBeUndefined();
    expect(card!.title).toBe("Bench press · working weight 80 → 70 kg");
    expect(card!.lines!.steps).toEqual([
      { lead: "3 × 5", text: "70 kg (was 80 kg)" },
      { lead: "Warm-up", text: "20, 35, 52.5 kg (was 20, 40, 60)" },
    ]);
    expect(card!.lines!.warning).toEqual({ label: "Undo", text: "puts 80 kg and the warm-ups back. After Undo, sessions before this change still do not count for the engine." });
    // Nothing is written before Apply.
    expect(await liveSets()).toEqual(before);

    await apply(card!);
    const after = await liveSets();
    expect(after.map((s) => s.id)).toEqual(before.map((s) => s.id));
    const weights: Record<number, string> = { 0: "20.00", 1: "35.00", 2: "52.50", 3: "70.00", 4: "70.00", 5: "70.00" };
    after.forEach((row, i) => expect(row).toEqual({ ...before[i], weightKg: weights[i] }));
    const slotAfter = await slotRow();
    expect(slotAfter.progressionConfigAt).not.toBeNull();
    expect({ ...slotAfter, progressionConfigAt: null }).toEqual(slotBefore);

    // Undo in Changes: the plan rows from before; the engine's start date stays (EXERCISE_KEPT).
    const changes = await getAssistantChanges();
    if (!changes.success) throw new Error(changes.error);
    expect(changes.data.map((c) => c.clientName)).toEqual(["Coach chat"]);
    expect((await undoPlanChangeSet({ changeSetId: changes.data[0].changeSetId })).success).toBe(true);
    expect(await liveSets()).toEqual(before);
    expect((await slotRow()).progressionConfigAt).toEqual(slotAfter.progressionConfigAt);
  });

  // Two clears at 80 kg; the second is the heavy session the correction follows.
  const cases = [
    // 17:00 to 18:00 Oslo, corrected at 20:00 Oslo the same evening.
    { name: "on the day of the heavy session", heavy: ["2026-12-10T16:00:00Z", "2026-12-10T17:00:00Z"], fix: "2026-12-10T19:00:00Z", today: "2026-12-10" },
    // 21:00 to 22:00 Oslo, corrected at 00:30 Oslo the next day: still 10 Dec in UTC.
    { name: "just after midnight in the user's time zone", heavy: ["2026-12-10T20:00:00Z", "2026-12-10T21:00:00Z"], fix: "2026-12-10T23:30:00Z", today: "2026-12-11" },
    // 17:00 to 18:00 Oslo, corrected at 17:30 Oslo during the workout (code review of #325).
    { name: "during the heavy workout", heavy: ["2026-12-10T16:00:00Z", "2026-12-10T17:00:00Z"], fix: "2026-12-10T16:30:00Z", today: "2026-12-10" },
  ];
  for (const c of cases) {
    it(`80 kg, fix to 70 kg ${c.name}, log 70 × 5: the engine holds 70 kg, then moves to 72.5 kg after a second clear`, async () => {
      await logSession("2026-12-07", 80, "2026-12-07T16:00:00Z", "2026-12-07T17:00:00Z");
      await logSession("2026-12-10", 80, c.heavy[0], c.heavy[1]);

      vi.setSystemTime(new Date(c.fix));
      const { card } = await propose({ weightKg: 70 }, c.today);
      expect(card!.lines!.data![0]).toBe("The engine would go to 82.5 kg next (2 of 2 sessions on target at 80 kg).");
      await apply(card!);

      await logSession("2026-12-14", 70, "2026-12-14T16:00:00Z", "2026-12-14T17:00:00Z");
      const one = await nextStep("2026-12-15T08:00:00Z");
      expect(one?.reason).toBe("held");
      expect(one?.suggestedWeightKg).toBe(70);
      expect(one?.hitsAchieved).toBe(1);

      await logSession("2026-12-17", 70, "2026-12-17T16:00:00Z", "2026-12-17T17:00:00Z");
      const two = await nextStep("2026-12-18T08:00:00Z");
      expect(two?.reason).toBe("progressed");
      expect(two?.suggestedWeightKg).toBe(72.5);
    });
  }

  it("shows the data behind the card: the logged sets with RIR, an active injury and a break", async () => {
    await logSession("2026-11-16", 80, "2026-11-16T16:00:00Z", "2026-11-16T17:00:00Z");
    await logSession("2026-11-19", 80, "2026-11-19T16:00:00Z", "2026-11-19T17:00:00Z", 4);
    await db.insert(athleteInjuries).values({ userId: me, area: "shoulder", side: "left", description: "Made up", status: "active", startedOn: "2026-12-05" });

    const { card } = await propose({ weightKg: 70 });
    expect(card!.lines!.scope).toMatch(/^Program \d+, every session from now on$/);
    expect(card!.lines!.data).toEqual([
      expect.stringMatching(/^The engine /),
      "Logged Thu 19 Nov · 80 kg × 4, 4, 4 · RIR 2, 2, 2",
      "Logged Mon 16 Nov · 80 kg × 5, 5, 5 · RIR 2, 2, 2",
      "Active injury · shoulder (left), since Sat 5 Dec",
      "A break · 21 days since the last session",
      "Reps, RIR, rest, sets and progression settings stay. The engine then builds from 70 kg.",
    ]);
  });

  it("reads no sessions logged before an exercise swap in the slot, as the engine does (code review of #325, round 2)", async () => {
    const squat = (await createExercise({ name: "Back squat", equipment: "barbell", movementPattern: "squat" })).id;
    await logSession("2026-12-01", 140, "2026-12-01T16:00:00Z", "2026-12-01T17:00:00Z", 5, squat);
    const { card } = await propose({ weightKg: 85 });
    expect(card!.lines!.data!.filter((l) => l.startsWith("Logged"))).toEqual([]);
    await apply(card!);
    // 85 kg is above the plan and nothing of this exercise is logged: the engine window stays.
    expect((await slotRow()).progressionConfigAt).toBeNull();
  });

  it("proposes at most one strength card per program in one answer, since Apply on one changes the program's version (code review of #325, round 2)", async () => {
    const ctx: ToolContext = { userId: me, today: "2026-12-10", proposals: [] };
    await runChatTool(ctx, "propose_strength_fix", { programExerciseId: slotId, patch: { restSeconds: 180 }, reason: "x" });
    const out = await runChatTool(ctx, "propose_strength_fix", { programExerciseId: slotId, patch: { weightKg: 70 }, reason: "x" });
    expect(out).toMatchObject({ error: expect.stringContaining("already has a card in this answer") });
    expect(ctx.proposals).toHaveLength(1);
  });

  it("holds a plan weight lowered by hand, so the engine does not retry the heavier session (code review of #325, round 3)", async () => {
    await db.update(programSets).set({ weightKg: "70" }).where(inArray(programSets.id, working()));
    await logSession("2026-12-01", 80, "2026-12-01T16:00:00Z", "2026-12-01T17:00:00Z");
    await logSession("2026-12-03", 70, "2026-12-03T16:00:00Z", "2026-12-03T17:00:00Z");
    expect(await nextStep("2026-12-08T12:00:00Z")).toMatchObject({ reason: "retry", suggestedWeightKg: 80 });
    const { out, card } = await propose({ weightKg: 70 });
    expect(out.error).toBeUndefined();
    vi.setSystemTime(new Date("2026-12-08T12:00:00Z"));
    await apply(card!);
    expect((await liveSets()).slice(3).map((r) => r.weightKg)).toEqual(["70.00", "70.00", "70.00"]);
    expect(await nextStep("2026-12-09T12:00:00Z")).not.toMatchObject({ reason: "retry" });
  });

  it("refuses to remove the last working set while a workout in progress has it logged (code review of #325, round 3)", async () => {
    const open = await createSession(me, programId, { date: "2026-12-10", startTime: new Date("2026-12-10T16:00:00Z"), isCompleted: false });
    await db.insert(workoutSets).values({ sessionId: open.id, exerciseId, programExerciseId: slotId, programSetId: working()[2], setNumber: 6, setType: "working", targetReps: 5, actualReps: 5, weightKg: "80", restTimeSeconds: 150, isCompleted: true });
    const before = await liveSets();
    const { out, card } = await propose({ lastSet: "remove" });
    expect(card).toBeUndefined();
    expect(out.error).toContain("workout in progress");
    expect(await liveSets()).toEqual(before);
  });

  it("refuses a lower weight when the engine already backs off", async () => {
    for (const d of ["2026-12-01", "2026-12-03", "2026-12-05"]) await logSession(d, 80, `${d}T16:00:00Z`, `${d}T17:00:00Z`, 3);
    const { out, card } = await propose({ weightKg: 70 });
    expect(card).toBeUndefined();
    expect(out.error).toBe("The engine already lowers Bench press to 72.5 kg next session. No change is needed.");
  });

  it("refuses an exercise swap, a set type and a set list by name, and writes nothing", async () => {
    const before = await liveSets();
    for (const patch of [{ exerciseId: 5 }, { setType: "warmup" }, { sets: [] }, { applyToPlan: true }]) {
      const { out, card } = await propose(patch);
      expect(card).toBeUndefined();
      expect(out).toMatchObject({ error: "Bad input", note: expect.stringContaining("To swap, add, remove or reorder exercises, change a set's type or replace the set list, use propose_program_edit") });
    }
    expect((await propose({ weightKg: 70 }, "2026-12-10", { orderIndex: 2 })).out).toMatchObject({ error: "Bad input" });
    expect(await liveSets()).toEqual(before);
  });

  it("adds a last working set as a copy, and Undo takes it away again", async () => {
    const before = await liveSets();
    const { card } = await propose({ lastSet: "add" });
    expect(card!.lines!.steps).toEqual([{ lead: "Sets", text: "4 (was 3)" }]);
    expect(card!.lines!.warning).toBeUndefined();
    await apply(card!);
    const after = await liveSets();
    expect(after).toHaveLength(7);
    expect(after.slice(0, 6)).toEqual(before);
    const { id, ...added } = after[6];
    expect(id).not.toBe(before[5].id);
    expect(added).toEqual({ ...before[5], id: undefined, setNumber: 7 } as unknown as typeof added);
    expect((await slotRow()).progressionConfigAt).toBeNull();

    const changes = await getAssistantChanges();
    if (!changes.success) throw new Error(changes.error);
    await undoPlanChangeSet({ changeSetId: changes.data[0].changeSetId });
    expect(await liveSets()).toEqual(before);
  });

  it("refuses at Apply when the program changed after the card", async () => {
    const { card } = await propose({ restSeconds: 180 });
    await db.update(programs).set({ version: 99 }).where(eq(programs.id, programId));
    const e = await apply(card!).catch((x: unknown) => x);
    expect(refusalText(e)).toBe("This changed after the coach read it.");
    expect((await liveSets()).every((s) => s.restTimeSeconds !== 180)).toBe(true);
  });

  it("refuses at Apply when a session logged since the card makes the engine move the same way", async () => {
    await logSession("2026-12-01", 80, "2026-12-01T16:00:00Z", "2026-12-01T17:00:00Z", 3);
    await logSession("2026-12-03", 80, "2026-12-03T16:00:00Z", "2026-12-03T17:00:00Z", 3);
    const { card } = await propose({ weightKg: 70 });
    expect(card).toBeDefined();
    await logSession("2026-12-05", 80, "2026-12-05T16:00:00Z", "2026-12-05T17:00:00Z", 3);
    const e = await apply(card!).catch((x: unknown) => x);
    expect(refusalText(e)).toBe("The engine already lowers Bench press to 72.5 kg next session. No change is needed.");
    expect((await liveSets())[3].weightKg).toBe("80.00");
  });

  it("never proposes on a one-day copy of a dated session, which the athlete's lists do not show", async () => {
    await db.update(programs).set({ forPlannedSessionId: 1 }).where(eq(programs.id, programId));
    const ctx: ToolContext = { userId: me, today: "2026-12-10", proposals: [] };
    const out = await runChatTool(ctx, "propose_strength_fix", { programExerciseId: slotId, patch: { weightKg: 70 }, reason: "x" });
    expect(out).toMatchObject({ error: expect.stringContaining("No such exercise") });
    expect(ctx.proposals).toHaveLength(0);
  });

  it("never proposes on another user's exercise", async () => {
    asUser((await createUser()).id);
    const ctx: ToolContext = { userId: (await createUser()).id, today: "2026-12-10", proposals: [] };
    const out = await runChatTool(ctx, "propose_strength_fix", { programExerciseId: slotId, patch: { weightKg: 70 }, reason: "x" });
    expect(out).toMatchObject({ error: expect.stringContaining("No such exercise") });
    expect(ctx.proposals).toHaveLength(0);
  });
});

describe("MCP edit_program_exercise operation 'patch'", () => {
  type Handler = (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: { text: string }[] }>;
  function editTool(): Handler {
    let handler: Handler | undefined;
    const server = {
      registerTool(name: string, _def: unknown, fn: Handler) {
        if (name === "edit_program_exercise") handler = fn;
      },
    } as unknown as McpServer;
    registerProgramTools(server, me);
    return handler!;
  }
  const version = async () => (await db.select({ v: programs.version }).from(programs).where(eq(programs.id, programId)))[0].v;

  it("writes the same patch as the card: only the named fields, every id stays", async () => {
    const before = await liveSets();
    const r = await editTool()({ operation: "patch", programExerciseId: slotId, patch: { targetReps: 6, restSeconds: 180 }, reason: "Made up", expectedVersion: await version() });
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(r.content[0].text)).toMatchObject({ patched: true, engineWindowRestarted: false });
    const after = await liveSets();
    after.forEach((row, i) => expect(row).toEqual(i < 3 ? before[i] : { ...before[i], targetReps: 6, restTimeSeconds: 180 }));
    expect((await slotRow()).progressionConfigAt).toBeNull();
  });

  it("refuses other arguments by name", async () => {
    const r = await editTool()({ operation: "patch", programExerciseId: slotId, patch: { weightKg: 70 }, exerciseId: 3, reason: "Made up", expectedVersion: await version() });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("also sent: exerciseId");
  });
});
