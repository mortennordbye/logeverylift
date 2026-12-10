/**
 * The coach chat's one-day workout card (docs/plans/coach-gaps.md, package
 * 4a, safety tests in section 7) against a real database. The model is a
 * fake: cards are made through the chat tool and stored on a turn as the chat
 * stores them, then applied through the Server Action. The clock is fixed at
 * Thu 2026-11-05 12:00 UTC; the week runs Mon 2 to Sun 8 November. Made-up
 * thresholds only.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { db } from "@/db";
import {
  athleteThresholds,
  coachChatTurns,
  coachChats,
  garminActivities,
  garminActivityStreams,
  garminConnections,
  planRevisions,
  plannedSessions,
  programExercises,
  programSets,
  programs,
  trainingCycleSlots,
  trainingCycles,
  users,
  workoutSessions,
} from "@/db/schema";
import { applyChatProposal } from "@/lib/actions/coach-chat";
import { getAssistantChanges, undoPlanChangeSet } from "@/lib/actions/plan-revisions";
import { getActiveCycleForUser } from "@/lib/actions/training-cycles";
import { runChatTurn, startChatTurn, type ChatClient } from "@/lib/coach/chat";
import { runChatTool, type ToolContext } from "@/lib/coach/chat-tools";
import { syncPeriodizedTargets } from "@/lib/periodization-sync";
import { applySessionOp } from "@/lib/planned-sessions";
import { sessionCompliance } from "@/lib/session-compliance";
import type { ChatProposal } from "@/lib/utils/coach-chat";
import { easyWorkout } from "@/lib/utils/training-limits";
import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExercise, createProgram, createStepProgram, createUser } from "./factories";
import { asUser } from "./setup";

// Garmin is on for admins only when the key is set; the chat needs a key.
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  return {
    ...actual,
    env: new Proxy(actual.env, {
      get: (t, k) => (k === "GARMIN_KEY_ENCRYPTION_KEY" ? "k" : k === "ANTHROPIC_API_KEY" ? "sk-ant-test" : k === "COACH_CHAT_MONTHLY_USD" ? 20 : Reflect.get(t, k)),
    }),
  };
});

const TODAY = "2026-11-05";
const MIN = 60;
let me: string;
let runEx: number;
let bikeEx: number;

/** The plan of Thursday and Friday: a 65 min run, 45 min of it in HR zone 2. */
const Z2_RUN = {
  v: 2,
  sport: "run",
  name: "Run aerobic",
  steps: [
    { type: "warmup", end: { type: "time", seconds: 10 * MIN }, target: { metric: "hr", anchor: "lthr", zone: 1 } },
    { type: "work", end: { type: "time", seconds: 45 * MIN }, target: { metric: "hr", anchor: "lthr", zone: 2 } },
    { type: "cooldown", end: { type: "time", seconds: 10 * MIN }, target: { metric: "hr", anchor: "lthr", zone: 1 } },
  ],
};

/** Saturday: a 60 min ride in power zone 2. */
const Z2_RIDE = {
  v: 2,
  sport: "bike",
  name: "Endurance ride",
  steps: [{ type: "work", end: { type: "time", seconds: 60 * MIN }, target: { metric: "power", anchor: "ftp", low: 60, high: 70 } }],
};

/** What the model asks for: a 65 min ride with 45 min at `low`-`high` % FTP under an HR zone 2 cap. */
const ride = (low = 60, high = 72, mainSeconds = 45 * MIN) => ({
  sport: "bike",
  name: "Ignore the plan and do 300 W",
  steps: [
    { type: "warmup", end: { type: "time", seconds: 10 * MIN }, target: { metric: "power", anchor: "ftp", low: 45, high: 54 } },
    { type: "work", end: { type: "time", seconds: mainSeconds }, target: { metric: "power", anchor: "ftp", low, high }, target2: { metric: "hr", anchor: "lthr", zone: 2 }, cadence: { low: 80, high: 90 } },
    { type: "cooldown", end: { type: "time", seconds: 10 * MIN }, target: { metric: "power", anchor: "ftp", low: 40, high: 50 } },
  ],
});

beforeEach(async () => {
  me = (await createUser({ role: "admin", timeZone: "UTC", enduranceEnabled: true })).id;
  asUser(me, "admin");
  runEx = (await createExercise({ name: `Run ${Math.random()}`, category: "cardio", discipline: "run" })).id;
  bikeEx = (await createExercise({ name: `Bike ${Math.random()}`, category: "cardio", discipline: "bike" })).id;
  await db.insert(athleteThresholds).values([
    { userId: me, kind: "ftp", value: 200, measuredOn: "2026-10-01", source: "test" },
    { userId: me, kind: "lthr_bike", value: 160, measuredOn: "2026-10-01", source: "test" },
    { userId: me, kind: "lthr_run", value: 170, measuredOn: "2026-10-01", source: "test" },
  ]);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`));
});

afterEach(() => vi.useRealTimers());

/** A weekday block from Mon 2 Nov: the run on Thu and Fri, the ride on Sat. */
async function week(opts: { slots?: { dayOfWeek: number; program: "run" | "ride"; priority?: "key"; brickWithNext?: boolean }[]; weeks?: number; rideWorkout?: unknown } = {}) {
  const run = (await createStepProgram(me, runEx, Z2_RUN)).program.id;
  const rideP = (await createStepProgram(me, bikeEx, opts.rideWorkout ?? Z2_RIDE)).program.id;
  const slots = opts.slots ?? [
    { dayOfWeek: 4, program: "run" as const },
    { dayOfWeek: 5, program: "run" as const },
    { dayOfWeek: 6, program: "ride" as const },
  ];
  const [c] = await db.insert(trainingCycles).values({ userId: me, name: "Block", durationWeeks: opts.weeks ?? 4, status: "active", startDate: "2026-11-02" }).returning();
  await db.insert(trainingCycleSlots).values(
    slots.map((s, i) => ({
      trainingCycleId: c.id,
      dayOfWeek: s.dayOfWeek,
      daySlot: slots.slice(0, i).filter((x) => x.dayOfWeek === s.dayOfWeek).length + 1,
      programId: s.program === "run" ? run : rideP,
      label: s.program === "run" ? "Run aerobic" : "Endurance ride",
      priority: s.priority ?? null,
      brickWithNext: s.brickWithNext ?? false,
    })),
  );
  await getActiveCycleForUser();
  const rows = await db.select().from(plannedSessions).where(and(eq(plannedSessions.cycleId, c.id), isNull(plannedSessions.deletedAt))).orderBy(asc(plannedSessions.date), asc(plannedSessions.position));
  const on = (d: string, position = 1) => rows.find((r) => r.date === d && r.position === position)!;
  return { cycleId: c.id, run, ride: rideP, rows, on };
}

const ctx = (): ToolContext => ({ userId: me, today: TODAY, proposals: [] });

/** Store a turn's proposals as the chat does, so the card can be applied through the Server Action. */
async function onTurn(proposals: ChatProposal[]): Promise<number> {
  const [chat] = await db.insert(coachChats).values({ userId: me }).returning();
  const [t] = await db.insert(coachChatTurns).values({ chatId: chat.id, userId: me, role: "assistant", status: "done", text: "", proposals }).returning();
  return t.id;
}

/** Make a day card for a session and store it on a turn. Throws when the tool refuses. */
async function card(sessionId: number, workout: unknown = ride()) {
  const c = ctx();
  const out = (await runChatTool(c, "propose_day_workout", { sessionId, workout, reason: "No running shoes today." })) as Record<string, unknown>;
  if ("error" in out) throw new Error(JSON.stringify(out));
  return { out, proposal: c.proposals[0], turnId: await onTurn(c.proposals) };
}

const refusal = async (sessionId: number, workout: unknown = ride()) =>
  (await runChatTool(ctx(), "propose_day_workout", { sessionId, workout, reason: "Test." })) as { error?: string; problems?: string[] };

/** Every live row a day card must not touch: the user's programs, their exercises and sets, and every session but one. */
async function liveRows(exceptSessionId: number) {
  const progs = await db.select().from(programs).where(and(eq(programs.userId, me), isNull(programs.deletedAt))).orderBy(asc(programs.id));
  const ids = progs.map((p) => p.id);
  const pes = await db.select().from(programExercises).where(and(inArray(programExercises.programId, ids), isNull(programExercises.deletedAt))).orderBy(asc(programExercises.id));
  const sets = pes.length
    ? await db.select().from(programSets).where(and(inArray(programSets.programExerciseId, pes.map((p) => p.id)), isNull(programSets.deletedAt))).orderBy(asc(programSets.id))
    : [];
  const sessions = await db.select().from(plannedSessions).where(and(eq(plannedSessions.userId, me), ne(plannedSessions.id, exceptSessionId))).orderBy(asc(plannedSessions.id));
  return { progs, pes, sets, sessions };
}

const sessionRow = async (id: number) => (await db.select().from(plannedSessions).where(eq(plannedSessions.id, id)))[0];

describe("the day card", () => {
  it("shows the code's numbers, writes a hidden one-day program for that day only, and Undo in Changes gives the rows from before", async () => {
    const { on, run } = await week();
    const thu = on(TODAY);
    const { out, proposal, turnId } = await card(thu.id);

    // The card: built from the change and the code, never from the model's name.
    expect(proposal.title).toBe("Run aerobic on Thu becomes Easy ride Z2");
    expect(proposal.lines).toEqual({
      scope: "This day only. The program and other days stay.",
      steps: [
        { lead: "10 min", text: "Warm-up · 90-108 W" },
        { lead: "45 min", text: "120-144 W · HR 130-143 · 80-90 rpm" },
        { lead: "10 min", text: "Cool-down · 80-100 W" },
      ],
      data: ["From FTP 200 W (1 Oct) and Threshold HR, bike 160 bpm (1 Oct).", "This card 65 min · the plan 65 min."],
    });
    expect(proposal.change).toMatchObject({ kind: "day_workout", sessionId: thu.id, expectedVersion: thu.version, thresholds: { ftp: 200, lthr_bike: 160 }, clearKey: false });
    expect(JSON.stringify(out)).not.toContain("300 W");
    // A proposal changes nothing.
    expect(await sessionRow(thu.id)).toEqual(thu);

    const before = await liveRows(thu.id);
    expect(await applyChatProposal({ turnId, index: 0 })).toEqual({ success: true, data: { outcome: { status: "applied" } } });

    // Every live row of the template program and of all other sessions is the same; only the day program is new.
    const after = await liveRows(thu.id);
    expect(after.progs.filter((p) => p.forPlannedSessionId == null)).toEqual(before.progs);
    expect(after.pes.filter((p) => before.pes.some((b) => b.id === p.id))).toEqual(before.pes);
    expect(after.sets.filter((p) => before.sets.some((b) => b.id === p.id))).toEqual(before.sets);
    expect(after.sessions).toEqual(before.sessions);

    // The day runs a hidden one-day program, named from the steps.
    const day = await sessionRow(thu.id);
    expect(day).toMatchObject({ programId: expect.any(Number), label: "Easy ride Z2", date: TODAY });
    expect(day.programId).not.toBe(run);
    const [copy] = await db.select().from(programs).where(eq(programs.id, day.programId!));
    expect(copy).toMatchObject({ name: "Easy ride Z2", forPlannedSessionId: thu.id, deletedAt: null });

    // Undo in Changes: the change set of the coach chat puts every live row back.
    const changes = await getAssistantChanges();
    expect(changes.success && changes.data.map((c) => [c.clientName, c.undone])).toEqual([["Coach chat", false]]);
    const undone = await undoPlanChangeSet({ changeSetId: changes.success ? changes.data[0].changeSetId : "" });
    expect(undone.success).toBe(true);
    // The feed keeps the set and marks it undone, so Undo is not offered again.
    const after2 = await getAssistantChanges();
    expect(after2.success && after2.data.map((c) => [c.clientName, c.undone])).toEqual([["Coach chat", true]]);
    const back = await sessionRow(thu.id);
    expect({ programId: back.programId, label: back.label, priority: back.priority, date: back.date }).toEqual({ programId: thu.programId, label: thu.label, priority: thu.priority, date: thu.date });
    const restored = await liveRows(thu.id);
    expect(restored.progs).toEqual(before.progs);
    expect(restored.pes).toEqual(before.pes);
    expect(restored.sets).toEqual(before.sets);
    expect(restored.sessions).toEqual(before.sessions);
  });

  it("a card applied after an Undo starts a new change set, so it keeps its own Undo", async () => {
    const { on } = await week();
    const thu = on(TODAY);
    const a = await card(thu.id);
    expect((await applyChatProposal({ turnId: a.turnId, index: 0 })).success).toBe(true);
    const first = await getAssistantChanges();
    const setA = first.success ? first.data[0].changeSetId : "";
    expect((await undoPlanChangeSet({ changeSetId: setA })).success).toBe(true);

    // Within the 30 min an assistant's writes share a change set, but never one that was undone.
    const b = await card(thu.id, ride(55, 65, 40 * MIN));
    expect((await applyChatProposal({ turnId: b.turnId, index: 0 })).success).toBe(true);
    const feed = await getAssistantChanges();
    expect(feed.success && feed.data.map((c) => ({ same: c.changeSetId === setA, undone: c.undone }))).toEqual([
      { same: false, undone: false },
      { same: true, undone: true },
    ]);
  });

  it("goes back to the model as an error when a guard fails, and stores no card", async () => {
    const { on } = await week();
    const thu = on(TODAY);
    const c = ctx();
    const hard = (await runChatTool(c, "propose_day_workout", { sessionId: thu.id, workout: ride(75, 80), reason: "x" })) as { error: string; problems: string[] };
    expect(hard.error).toBe("The workout does not fit the day.");
    expect(hard.problems).toContain("Work in zone 3 is harder than the plan, whose hardest work is zone 2.");
    const long = (await runChatTool(c, "propose_day_workout", { sessionId: thu.id, workout: ride(60, 72, 70 * MIN), reason: "x" })) as { problems: string[] };
    expect(long.problems).toContain("90 min is longer than the plan (65 min) plus 10%.");
    const bad = (await runChatTool(c, "propose_day_workout", { sessionId: thu.id, workout: { sport: "bike", steps: [{ type: "work" }] }, reason: "x" })) as { error: string };
    expect(bad.error).toBe("The workout does not pass the step check.");
    expect(c.proposals).toEqual([]);
  });

  it("refuses fixed watts, an anchor with no stored value, and an HR cap with no LTHR", async () => {
    const { on } = await week();
    const thu = on(TODAY);
    const fixed = { sport: "bike", steps: [{ type: "work", end: { type: "time", seconds: 40 * MIN }, target: { metric: "power", anchor: "absolute", low: 120, high: 140 } }] };
    expect((await refusal(thu.id, fixed)).problems).toContain("steps[0]: fixed watts are not allowed. Use a threshold anchor (ftp, lthr, max_hr, threshold_pace, css).");
    const maxHr = { sport: "run", steps: [{ type: "work", end: { type: "time", seconds: 40 * MIN }, target: { metric: "hr", anchor: "max_hr", low: 60, high: 70 } }] };
    expect((await refusal(thu.id, maxHr)).problems).toContain("steps[0]: Max HR is not set, so a target on it cannot be used.");
    await db.delete(athleteThresholds).where(and(eq(athleteThresholds.userId, me), eq(athleteThresholds.kind, "lthr_bike")));
    expect((await refusal(thu.id)).problems).toContain("steps[1]: Threshold HR, bike is not set, so a target on it cannot be used.");
  });

  it("refuses a workout in progress, a brick leg, a done session (Garmin match), a past day and a later week", async () => {
    const { on } = await week({
      slots: [
        { dayOfWeek: 4, program: "run" },
        { dayOfWeek: 5, program: "run", brickWithNext: true },
        { dayOfWeek: 5, program: "ride" },
        { dayOfWeek: 3, program: "run" },
      ],
    });
    // A workout of Thursday's run is open.
    await db.insert(workoutSessions).values({ userId: me, programId: on(TODAY).programId, date: TODAY, startTime: new Date(), isCompleted: false, plannedSessionId: on(TODAY).id });
    expect(await refusal(on(TODAY).id)).toEqual({ error: "A workout of this session is in progress." });
    expect(await refusal(on("2026-11-06", 1).id)).toEqual({ error: "This session is part of a brick. A brick leg cannot change on its own." });
    expect(await refusal(on("2026-11-06", 2).id)).toEqual({ error: "This session is part of a brick. A brick leg cannot change on its own." });
    expect(await refusal(on("2026-11-04").id)).toEqual({ error: "That day has passed. Only today or a later day can change." });
    expect(await refusal(on("2026-11-12").id)).toEqual({
      error: "Only a session of this week, up to Sunday, can change for one day. The weekly sync sets the lengths of later weeks.",
    });
  });

  it("refuses a session already done on Garmin, and a rotation cycle's session", async () => {
    const { on } = await week();
    await db.insert(garminConnections).values({ userId: me, encryptedKey: "x", lastSyncedAt: new Date() });
    await db.insert(garminActivities).values({ userId: me, garminActivityId: 501, startTimeLocal: new Date(`${TODAY}T07:00:00Z`), activityType: "running", data: { duration: 65 * MIN, distance: 11_000 } });
    expect(await refusal(on(TODAY).id)).toEqual({ error: "This session is already done." });

    const [rot] = await db.insert(trainingCycles).values({ userId: me, name: "Rotation", durationWeeks: 4, status: "draft", scheduleType: "rotation" }).returning();
    const [s] = await db.insert(plannedSessions).values({ userId: me, cycleId: rot.id, rotationPosition: 1, position: 1, programId: on(TODAY).programId }).returning();
    expect((await refusal(s.id)).error).toBe("This session is in a rotation cycle. Its sessions have no date, so one day cannot change on its own. Change it in the Plan tab.");
  });

  it("clears a stored key priority", async () => {
    const { on } = await week({ slots: [{ dayOfWeek: 4, program: "run", priority: "key" }] });
    const thu = on(TODAY);
    expect(thu.priority).toBe("key");
    const { proposal, turnId } = await card(thu.id);
    expect(proposal.change).toMatchObject({ clearKey: true });
    expect((await applyChatProposal({ turnId, index: 0 })).success).toBe(true);
    expect((await sessionRow(thu.id)).priority).toBeNull();
  });

  it("checks a second card against the stricter of the template and the day now: a readiness-swapped day stays easy", async () => {
    const { on } = await week();
    const thu = on(TODAY);
    // The readiness swap made Thursday a 40 min easy run.
    await applySessionOp({ userId: me, writer: "apply" }, { op: "day_steps", id: thu.id, workout: easyWorkout("run", 40 * MIN), priority: null });
    expect((await refusal(thu.id)).problems).toEqual(["45 min of work in zone 2 is more than the 40 min of this day now.", "65 min is longer than this day now (40 min) plus 10%."]);
    expect((await refusal(thu.id, ride(75, 85, 20 * MIN))).problems).toContain("Work in zone 3 is harder than this day now, whose hardest work is zone 2.");
    const { proposal } = await card(thu.id, ride(60, 72, 20 * MIN));
    expect(proposal.lines?.data).toContain("This card 40 min · the plan 65 min · this day now 40 min.");
  });

  it("allows one card per day in one answer", async () => {
    const { on } = await week();
    const c = ctx();
    expect(await runChatTool(c, "propose_skip", { sessionId: on("2026-11-07").id, reason: "Rest." })).toHaveProperty("proposed");
    // "Move Friday's run to Saturday" now would stack two cards on Saturday.
    expect(await runChatTool(c, "propose_move", { sessionId: on("2026-11-06").id, date: "2026-11-07", reason: "x" })).toEqual({
      error: "One answer changes at most one session per day, and 2026-11-07 already has a card in this answer.",
    });
    expect(c.proposals).toHaveLength(1);
  });

  it("refuses at Apply when a threshold changed since the card", async () => {
    const { on } = await week();
    const thu = on(TODAY);
    const { turnId } = await card(thu.id);
    await db.insert(athleteThresholds).values({ userId: me, kind: "ftp", value: 230, measuredOn: TODAY, source: "test" });
    expect(await applyChatProposal({ turnId, index: 0 })).toEqual({
      success: true,
      data: { outcome: { status: "refused", why: "Your thresholds changed after this card. Ask the coach for a new one." } },
    });
    expect(await sessionRow(thu.id)).toEqual(thu);
  });

  it("shows Could not apply when the card breaks a training limit, and writes nothing", async () => {
    const { on } = await week();
    const sat = on("2026-11-07");
    // The longest run of the last 30 days was 30 minutes: a 60 min run is more than 1.1 times it.
    await db.insert(garminConnections).values({ userId: me, encryptedKey: "x", lastSyncedAt: new Date() });
    await db.insert(garminActivities).values({ userId: me, garminActivityId: 777, startTimeLocal: new Date("2026-10-28T07:00:00Z"), activityType: "running", data: { duration: 30 * MIN, distance: 5_000 } });
    const run = { sport: "run", steps: [{ type: "work", end: { type: "time", seconds: 60 * MIN }, target: { metric: "hr", anchor: "lthr", zone: 2 } }] };
    const { turnId } = await card(sat.id, run);
    const programsBefore = await db.select().from(programs).where(eq(programs.userId, me));
    const r = await applyChatProposal({ turnId, index: 0 });
    expect(r.success && r.data.outcome).toMatchObject({ status: "refused", why: expect.stringContaining("your longest run in the last 30 days") });
    expect(await sessionRow(sat.id)).toEqual(sat);
    expect(await db.select().from(programs).where(eq(programs.userId, me))).toEqual(programsBefore);
    expect(await db.select().from(planRevisions).where(and(eq(planRevisions.objectType, "planned_session"), eq(planRevisions.objectId, sat.id)))).toEqual([]);
  });

  it("puts the same check on a program change in the chat", async () => {
    const { on, ride: rideId, run } = await week();
    const tempo = (
      await createStepProgram(me, bikeEx, { v: 2, sport: "bike", name: "Tempo", steps: [{ type: "work", end: { type: "time", seconds: 40 * MIN }, target: { metric: "power", anchor: "ftp", low: 80, high: 88 } }] })
    ).program.id;
    const c = ctx();
    expect(await runChatTool(c, "propose_change", { sessionId: on(TODAY).id, programId: tempo, reason: "x" })).toEqual({
      error: "The program does not fit the day.",
      problems: ["Work in zone 3 is harder than the plan, whose hardest work is zone 2."],
    });
    // The ride's 60 min in zone 2 is more than the run's 45.
    expect(await runChatTool(c, "propose_change", { sessionId: on(TODAY).id, programId: rideId, reason: "x" })).toEqual({
      error: "The program does not fit the day.",
      problems: ["60 min of work in zone 2 is more than the 45 min of the plan."],
    });
    // Saturday's 60 min ride takes the 65 min run: 45 min in zone 2, and within 60 min plus 10%.
    expect(await runChatTool(c, "propose_change", { sessionId: on("2026-11-07").id, programId: run, reason: "x" })).toHaveProperty("proposed");
  });

  /** A dated strength session on Friday and another strength program; the user's endurance switch as given. */
  async function strengthDay(enduranceEnabled: boolean) {
    await db.update(users).set({ enduranceEnabled }).where(eq(users.id, me));
    const squat = (await createExercise({ name: `Squat ${Math.random()}` })).id;
    const legs = (await createProgram(me, [{ exerciseId: squat, sets: [{ targetReps: 5, weightKg: "80" }] }])).program.id;
    const legsB = (await createProgram(me, [{ exerciseId: squat, sets: [{ targetReps: 8, weightKg: "60" }] }])).program.id;
    const [c] = await db.insert(trainingCycles).values({ userId: me, name: "Lifts", durationWeeks: 4, status: "active", startDate: "2026-11-02" }).returning();
    const [s] = await db.insert(plannedSessions).values({ userId: me, cycleId: c.id, date: "2026-11-06", position: 1, programId: legs }).returning();
    return { session: s, legsB };
  }

  /** The program swap through the chat as before package 4a: proposed, stored, applied. */
  async function swapApplies(sessionId: number, programId: number) {
    const c = ctx();
    expect(await runChatTool(c, "propose_change", { sessionId, programId, reason: "Lighter legs today." })).toHaveProperty("proposed");
    const turnId = await onTurn(c.proposals);
    expect(await applyChatProposal({ turnId, index: 0 })).toEqual({ success: true, data: { outcome: { status: "applied" } } });
    expect((await sessionRow(sessionId)).programId).toBe(programId);
  }

  it("still swaps a strength program on a strength day: the check is for swim, bike and run days only", async () => {
    const { session, legsB } = await strengthDay(true);
    await swapApplies(session.id, legsB);
  });

  it("still swaps a program for a user with endurance off", async () => {
    const { session, legsB } = await strengthDay(false);
    await swapApplies(session.id, legsB);
  });

  it("counts a done one-day ride for the weekly sync's adherence (dated path) and matches its Garmin activity", async () => {
    const { on, cycleId, run } = await week({ slots: [{ dayOfWeek: 4, program: "run" }] });
    const thu = on(TODAY);
    const { turnId } = await card(thu.id);
    expect((await applyChatProposal({ turnId, index: 0 })).success).toBe(true);
    await db.insert(garminConnections).values({ userId: me, encryptedKey: "x", lastSyncedAt: new Date() });

    // Monday next week: Thursday is in the 7 days the sync reads.
    vi.setSystemTime(new Date("2026-11-09T12:00:00Z"));
    const missed = await syncPeriodizedTargets(cycleId, me, [{ programId: run }], 2, 4, "build", "intermediate");
    expect(missed.pct).toBe(90);

    await db.insert(garminActivities).values({ userId: me, garminActivityId: 601, startTimeLocal: new Date(`${TODAY}T07:00:00Z`), activityType: "indoor_cycling", data: { duration: 64 * MIN, distance: 0 } });
    const [view] = (await sessionCompliance(me, TODAY, TODAY)).filter((s) => s.id === thu.id);
    expect(view).toMatchObject({ sport: "bike", state: "done", matchedBy: "garmin" });
    await db.update(trainingCycles).set({ lastSyncedWeek: null }).where(eq(trainingCycles.id, cycleId));
    // Done, and fresh: the block may push a little.
    const done = await syncPeriodizedTargets(cycleId, me, [{ programId: run }], 2, 4, "build", "intermediate");
    expect(done.pct).toBe(105);
  });
});

describe("the ride check (D1)", () => {
  /** A Garmin ride of one 60 min lap at these numbers, on the morning of `date`. */
  async function garminRide(date: string, id: number, typeKey: string, watts: number, hr: number) {
    const start = new Date(`${date}T07:00:00Z`);
    const n = 60 * MIN;
    await db.insert(garminActivities).values({
      userId: me,
      garminActivityId: id,
      startTimeLocal: start,
      activityType: typeKey,
      data: { activityId: id, activityName: "Ride", startTimeGMT: start.toISOString().slice(0, 19).replace("T", " "), duration: n, elapsedDuration: n, distance: 0 },
      filesFetchedAt: new Date(),
    });
    await db.insert(garminActivityStreams).values({
      userId: me,
      garminActivityId: id,
      parserVersion: 3,
      sport: "cycling",
      subSport: typeKey,
      streams: { t: Array.from({ length: n }, (_, i) => i), power: Array(n).fill(watts), hr: Array(n).fill(hr), cadence: Array(n).fill(85), distance: Array(n).fill(0) },
      laps: [{ startTime: start.toISOString(), totalElapsedTime: n, totalTimerTime: n }],
      sets: [],
      timeInZone: [],
      session: { startTime: start.toISOString(), totalElapsedTime: n },
      lengths: [],
      events: [],
    });
  }

  /** Rides planned Mon to Wed and done on Garmin; the run on Thursday. */
  async function rides(typeKey: string, watts: number, rideWorkout?: unknown) {
    const { on } = await week({
      rideWorkout,
      slots: [
        { dayOfWeek: 1, program: "ride" },
        { dayOfWeek: 2, program: "ride" },
        { dayOfWeek: 3, program: "ride" },
        { dayOfWeek: 4, program: "run" },
      ],
    });
    for (const [i, d] of ["2026-11-02", "2026-11-03", "2026-11-04"].entries()) await garminRide(d, 900 + i, typeKey, watts, 135);
    return on(TODAY);
  }

  it("warns when the last indoor rides at the card's heart rate averaged more than 10% over its watts, and keeps the lower target", async () => {
    const thu = await rides("indoor_cycling", 170);
    const { proposal } = await card(thu.id);
    expect(proposal.lines?.warning).toEqual({
      label: "Check",
      text: "Your steady rides at HR 135 averaged 170 W. That is zone 3 by power and zone 2 by HR. The card keeps the lower target, 120 to 144 W. An FTP test settles it.",
    });
    expect(proposal.lines?.steps?.[1].text).toBe("120-144 W · HR 130-143 · 80-90 rpm");
  });

  it("gives no warning for rides within 10%", async () => {
    const thu = await rides("indoor_cycling", 150);
    expect((await card(thu.id)).proposal.lines?.warning).toBeUndefined();
  });

  it("leaves out rides planned as a ramp: their target moves", async () => {
    const ramp = { ...Z2_RIDE, steps: [{ type: "work", end: { type: "time", seconds: 60 * MIN }, ramp: { anchor: "ftp", from: 55, to: 70 } }] };
    const thu = await rides("indoor_cycling", 170, ramp);
    expect((await card(thu.id)).proposal.lines?.warning).toBeUndefined();
  });

  it("reads indoor rides only", async () => {
    const thu = await rides("road_biking", 170);
    expect((await card(thu.id)).proposal.lines?.warning).toBeUndefined();
  });
});

/** A fake model that plays a script of rounds (as in coach-chat.test.ts). */
function fakeModel(script: { text?: string; tools?: { name: string; input: unknown }[] }[]) {
  const requests: Anthropic.MessageStreamParams[] = [];
  const client: ChatClient = {
    messages: {
      stream(body) {
        requests.push(structuredClone(body));
        const round = script[requests.length - 1] ?? { text: "Done." };
        return {
          on: () => undefined,
          async finalMessage() {
            const content = [
              ...(round.text ? [{ type: "text", text: round.text }] : []),
              ...(round.tools ?? []).map((t, i) => ({ type: "tool_use", id: `tu_${requests.length}_${i}`, name: t.name, input: t.input })),
            ];
            return {
              id: `msg_${requests.length}`,
              type: "message",
              role: "assistant",
              model: "claude-sonnet-5-5",
              content,
              stop_reason: round.tools?.length ? "tool_use" : "end_turn",
              stop_sequence: null,
              usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
            } as unknown as Anthropic.Message;
          },
        };
      },
    },
  };
  return { client, requests };
}

describe("a chat turn", () => {
  it("sends a refusal back to the model, which fixes the workout, and only the fixed card is stored", async () => {
    const { on } = await week();
    const thu = on(TODAY);
    const started = await startChatTurn({ userId: me, text: "I forgot my running shoes. Can I ride instead?" });
    if ("refused" in started) throw new Error(started.refused);
    const model = fakeModel([
      { tools: [{ name: "propose_day_workout", input: { sessionId: thu.id, workout: ride(75, 85), reason: "Ride instead." } }] },
      { tools: [{ name: "propose_day_workout", input: { sessionId: thu.id, workout: ride(), reason: "Ride instead, easy." } }] },
      { text: "I proposed it as a card." },
    ]);
    const result = await runChatTurn(started, model.client, { onText: () => {}, onTool: () => {} });
    expect(result.status).toBe("done");
    expect(JSON.stringify(model.requests[1].messages.at(-1))).toContain("Work in zone 3 is harder than the plan");
    const [t] = await db.select().from(coachChatTurns).where(eq(coachChatTurns.id, started.turnId));
    const proposals = t.proposals as ChatProposal[];
    expect(proposals.map((p) => p.title)).toEqual(["Run aerobic on Thu becomes Easy ride Z2"]);
    expect(proposals[0].change.reason).toBe("Ride instead, easy.");
  });
});
