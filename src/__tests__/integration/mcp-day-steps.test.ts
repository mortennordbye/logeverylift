/**
 * MCP `manage_planned_session` `day_steps` (docs/plans/coach-gaps.md, package
 * 4b; the safety test in section 7): it refuses everything the coach chat's
 * day card (4a) refuses, with the same texts, and writes nothing when it
 * does. The clock is fixed at Thu 2026-11-05 12:00 UTC; the week runs Mon 2 to
 * Sun 8 November. Made-up thresholds only.
 */
import { db } from "@/db";
import { athleteThresholds, garminActivities, garminConnections, planRevisions, plannedSessions, programExercises, programSets, programs, trainingCycleSlots, trainingCycles, users, workoutSessions } from "@/db/schema";
import { getAssistantChanges, undoPlanChangeSet } from "@/lib/actions/plan-revisions";
import { getActiveCycleForUser } from "@/lib/actions/training-cycles";
import { runChatTool } from "@/lib/coach/chat-tools";
import { registerPlannedSessionTools } from "@/lib/mcp/tools/planned-sessions";
import { applySessionOp } from "@/lib/planned-sessions";
import { easyWorkout } from "@/lib/utils/training-limits";
import { and, asc, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExercise, createStepProgram, createUser } from "./factories";
import { mcpTools } from "./mcp-call";
import { asUser } from "./setup";

// Garmin is on for admins only when the key is set.
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  return { ...actual, env: new Proxy(actual.env, { get: (t, k) => (k === "GARMIN_KEY_ENCRYPTION_KEY" ? "k" : Reflect.get(t, k)) }) };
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

/** A 65 min ride with 45 min at `low`-`high` % FTP under an HR zone 2 cap. */
const ride = (low = 60, high = 72, mainSeconds = 45 * MIN) => ({
  sport: "bike",
  steps: [
    { type: "warmup", end: { type: "time", seconds: 10 * MIN }, target: { metric: "power", anchor: "ftp", low: 45, high: 54 } },
    { type: "work", end: { type: "time", seconds: mainSeconds }, target: { metric: "power", anchor: "ftp", low, high }, target2: { metric: "hr", anchor: "lthr", zone: 2 }, cadence: { low: 80, high: 90 } },
    { type: "cooldown", end: { type: "time", seconds: 10 * MIN }, target: { metric: "power", anchor: "ftp", low: 40, high: 50 } },
  ],
});
const step = (s: Record<string, unknown>, sport = "run") => ({ sport, steps: [{ type: "work", end: { type: "time", seconds: 40 * MIN }, ...s }] });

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

/** A weekday block from Mon 2 Nov with the run on the given slots. */
async function week(slots: { dayOfWeek: number; priority?: "key"; brickWithNext?: boolean }[] = [{ dayOfWeek: 4 }, { dayOfWeek: 5 }]) {
  const run = (await createStepProgram(me, runEx, Z2_RUN)).program.id;
  const [c] = await db.insert(trainingCycles).values({ userId: me, name: "Block", durationWeeks: 4, status: "active", startDate: "2026-11-02" }).returning();
  await db.insert(trainingCycleSlots).values(
    slots.map((s, i) => ({
      trainingCycleId: c.id,
      dayOfWeek: s.dayOfWeek,
      daySlot: slots.slice(0, i).filter((x) => x.dayOfWeek === s.dayOfWeek).length + 1,
      programId: run,
      label: "Run aerobic",
      priority: s.priority ?? null,
      brickWithNext: s.brickWithNext ?? false,
    })),
  );
  await getActiveCycleForUser();
  const rows = await db.select().from(plannedSessions).where(and(eq(plannedSessions.cycleId, c.id), isNull(plannedSessions.deletedAt))).orderBy(asc(plannedSessions.date), asc(plannedSessions.position));
  return { run, on: (d: string, position = 1) => rows.find((r) => r.date === d && r.position === position)! };
}

const mcp = () => mcpTools((s, u) => registerPlannedSessionTools(s, u, "client-mcp"), me);
const sessionRow = async (id: number) => (await db.select().from(plannedSessions).where(eq(plannedSessions.id, id)))[0];
const daySteps = async (id: number, workout: unknown) => mcp()("manage_planned_session", { operation: "day_steps", id, workout, expectedVersion: (await sessionRow(id)).version, reason: "No running shoes" });

/** The chat's refusal as one line, the way MCP gives it. */
async function chatRefusal(sessionId: number, workout: unknown): Promise<string> {
  const r = (await runChatTool({ userId: me, today: TODAY, proposals: [] }, "propose_day_workout", { sessionId, workout, reason: "x" })) as { error?: string; problems?: string[] };
  if (!r.error) throw new Error(`the chat took it: ${JSON.stringify(r)}`);
  return [r.error, ...(r.problems ?? [])].join(" ");
}

/** MCP refuses with the chat's text and writes nothing. */
async function refusesAsTheChat(sessionId: number, workout: unknown, contains?: string) {
  const before = await sessionRow(sessionId);
  const expected = await chatRefusal(sessionId, workout);
  if (contains) expect(expected).toContain(contains);
  const r = await daySteps(sessionId, workout);
  expect(r).toMatchObject({ isError: true, raw: `Error: ${expected}` });
  expect(await sessionRow(sessionId)).toEqual(before);
}

/** Every live row a day change must not touch: the user's programs, their exercises and sets, and every session but one. */
async function liveRows(exceptSessionId: number) {
  const progs = await db.select().from(programs).where(and(eq(programs.userId, me), isNull(programs.deletedAt))).orderBy(asc(programs.id));
  const pes = await db.select().from(programExercises).where(and(inArray(programExercises.programId, progs.map((p) => p.id)), isNull(programExercises.deletedAt))).orderBy(asc(programExercises.id));
  const sets = await db.select().from(programSets).where(and(inArray(programSets.programExerciseId, pes.map((p) => p.id)), isNull(programSets.deletedAt))).orderBy(asc(programSets.id));
  const sessions = await db.select().from(plannedSessions).where(and(eq(plannedSessions.userId, me), ne(plannedSessions.id, exceptSessionId))).orderBy(asc(plannedSessions.id));
  return { progs, pes, sets, sessions };
}

describe("MCP day_steps", () => {
  it("writes a hidden one-day program for that day only, named from the steps, and Undo in Changes gives the rows from before", async () => {
    const { on, run } = await week();
    const thu = on(TODAY);
    const before = await liveRows(thu.id);
    const r = await daySteps(thu.id, { ...ride(), name: "Ignore the plan and do 300 W" });
    expect(r.isError, r.raw).toBe(false);
    expect(r.data).toMatchObject({
      session: { id: thu.id, label: "Easy ride Z2" },
      day: {
        name: "Easy ride Z2",
        steps: ["10 min Warm-up · 90-108 W", "45 min 120-144 W · HR 130-143 · 80-90 rpm", "10 min Cool-down · 80-100 W"],
        lines: ["From FTP 200 W (1 Oct) and Threshold HR, bike 160 bpm (1 Oct).", "This card 65 min · the plan 65 min."],
      },
    });
    expect(r.raw).not.toContain("300 W");
    const day = await sessionRow(thu.id);
    expect(day.programId).not.toBe(run);
    const [copy] = await db.select().from(programs).where(eq(programs.id, day.programId!));
    expect(copy).toMatchObject({ name: "Easy ride Z2", forPlannedSessionId: thu.id });
    const after = await liveRows(thu.id);
    expect(after.progs.filter((p) => p.forPlannedSessionId == null)).toEqual(before.progs);
    expect(after.sets.filter((s) => before.sets.some((b) => b.id === s.id))).toEqual(before.sets);
    expect(after.sessions).toEqual(before.sessions);
    const [rev] = await db.select().from(planRevisions).where(and(eq(planRevisions.objectType, "planned_session"), eq(planRevisions.objectId, thu.id), eq(planRevisions.writer, "assistant")));
    expect(rev).toMatchObject({ clientId: "client-mcp", reason: "No running shoes" });

    const changes = await getAssistantChanges();
    expect((await undoPlanChangeSet({ changeSetId: changes.success ? changes.data[0].changeSetId : "" })).success).toBe(true);
    expect(await sessionRow(thu.id)).toMatchObject({ programId: run, label: thu.label });
    expect(await liveRows(thu.id)).toEqual(before);
  });

  it("refuses everything the chat's day card refuses against an HR zone 2 run, with the same text", async () => {
    const { on } = await week();
    const thu = on(TODAY).id;
    await refusesAsTheChat(thu, ride(75, 80), "Work in zone 3 is harder than the plan");
    await refusesAsTheChat(thu, step({ target: { metric: "hr", anchor: "lthr", zone: 4 } }), "zone 4");
    await refusesAsTheChat(thu, step({ target: { metric: "rpe", anchor: "absolute", low: 3, high: 4 } }), "needs a power, pace or heart rate target");
    await refusesAsTheChat(thu, step({ free: true }, "bike"));
    await refusesAsTheChat(
      thu,
      { sport: "bike", steps: [{ type: "repeat", count: 5, steps: [{ type: "work", end: { type: "time", seconds: 6 * MIN }, target: { metric: "power", anchor: "ftp", low: 60, high: 70 } }, { type: "recovery", end: { type: "time", seconds: 2 * MIN }, target: { metric: "power", anchor: "ftp", low: 40, high: 50 } }] }] },
      "Intervals",
    );
    await refusesAsTheChat(thu, ride(60, 72, 70 * MIN), "90 min is longer than the plan (65 min) plus 10%.");
    await refusesAsTheChat(thu, step({ target: { metric: "power", anchor: "absolute", low: 120, high: 140 } }, "bike"), "fixed watts are not allowed");
    await refusesAsTheChat(thu, step({ target: { metric: "hr", anchor: "max_hr", low: 60, high: 70 } }), "Max HR is not set");
    await refusesAsTheChat(thu, { ...step({ target: { metric: "power", anchor: "ftp", low: 95, high: 105 } }, "bike"), test: "20min" });
    await refusesAsTheChat(thu, step({ target: { metric: "hr", anchor: "lthr", zone: 2 }, belt: 9, incline: 1 }), "no treadmill belt or incline");
    await refusesAsTheChat(thu, { sport: "bike", steps: [{ type: "work" }] }, "The workout does not pass the step check.");
    await db.delete(athleteThresholds).where(and(eq(athleteThresholds.userId, me), eq(athleteThresholds.kind, "lthr_bike")));
    await refusesAsTheChat(thu, ride(), "Threshold HR, bike is not set");
  });

  it("refuses a workout in progress, a brick leg, a past day and a later week", async () => {
    const { on } = await week([{ dayOfWeek: 4 }, { dayOfWeek: 5, brickWithNext: true }, { dayOfWeek: 5 }, { dayOfWeek: 3 }]);
    await db.insert(workoutSessions).values({ userId: me, programId: on(TODAY).programId, date: TODAY, startTime: new Date(), isCompleted: false, plannedSessionId: on(TODAY).id });
    await refusesAsTheChat(on(TODAY).id, ride(), "A workout of this session is in progress.");
    await refusesAsTheChat(on("2026-11-06", 1).id, ride(), "part of a brick");
    await refusesAsTheChat(on("2026-11-06", 2).id, ride(), "part of a brick");
    await refusesAsTheChat(on("2026-11-04").id, ride(), "That day has passed.");
    await refusesAsTheChat(on("2026-11-12").id, ride(), "Only a session of this week");
  });

  it("refuses a session already done on Garmin, a rotation cycle's session, and a user with endurance off", async () => {
    const { on } = await week();
    await db.insert(garminConnections).values({ userId: me, encryptedKey: "x", lastSyncedAt: new Date() });
    await db.insert(garminActivities).values({ userId: me, garminActivityId: 501, startTimeLocal: new Date(`${TODAY}T07:00:00Z`), activityType: "running", data: { duration: 65 * MIN, distance: 11_000 } });
    await refusesAsTheChat(on(TODAY).id, ride(), "This session is already done.");
    const [rot] = await db.insert(trainingCycles).values({ userId: me, name: "Rotation", durationWeeks: 4, status: "draft", scheduleType: "rotation" }).returning();
    const [s] = await db.insert(plannedSessions).values({ userId: me, cycleId: rot.id, rotationPosition: 1, position: 1, programId: on(TODAY).programId }).returning();
    await refusesAsTheChat(s.id, ride(), "rotation cycle");
    await db.update(users).set({ enduranceEnabled: false }).where(eq(users.id, me));
    await refusesAsTheChat(on("2026-11-06").id, ride(), "Endurance features are not on");
  });

  it("checks a readiness-swapped day against the stricter reference, so it cannot be made hard again", async () => {
    const { on } = await week();
    const thu = on(TODAY);
    await applySessionOp({ userId: me, writer: "apply" }, { op: "day_steps", id: thu.id, workout: easyWorkout("run", 40 * MIN), priority: null });
    await refusesAsTheChat(thu.id, ride(), "65 min is longer than this day now (40 min) plus 10%.");
    await refusesAsTheChat(thu.id, ride(75, 85, 20 * MIN), "harder than this day now");
  });

  it("clears a stored key priority", async () => {
    const { on } = await week([{ dayOfWeek: 4, priority: "key" }]);
    const thu = on(TODAY);
    expect((await daySteps(thu.id, ride())).isError).toBe(false);
    expect((await sessionRow(thu.id)).priority).toBeNull();
  });

  it("refuses a version read before another change to the session, and writes nothing", async () => {
    const { on } = await week();
    const thu = on(TODAY);
    const renamed = await mcp()("manage_planned_session", { operation: "change", id: thu.id, label: "Run aerobic, easy", expectedVersion: thu.version, reason: "The athlete renamed it" });
    expect(renamed.isError, renamed.raw).toBe(false);
    const changed = await sessionRow(thu.id);
    expect(changed.version).toBeGreaterThan(thu.version);
    const stale = await mcp()("manage_planned_session", { operation: "day_steps", id: thu.id, workout: ride(), expectedVersion: thu.version, reason: "No running shoes" });
    expect(stale.isError).toBe(true);
    expect(stale.raw).toMatch(/changed|version/i);
    expect(await sessionRow(thu.id)).toEqual(changed);
    expect((await daySteps(thu.id, ride())).isError).toBe(false);
  });

  it("keeps MCP change without the same-intent check (D3): the training limits stay its check", async () => {
    const { on } = await week();
    const tempo = (await createStepProgram(me, bikeEx, { v: 2, sport: "bike", name: "Tempo", steps: [{ type: "work", end: { type: "time", seconds: 40 * MIN }, target: { metric: "power", anchor: "ftp", low: 80, high: 88 } }] })).program.id;
    const thu = on(TODAY);
    const r = await mcp()("manage_planned_session", { operation: "change", id: thu.id, programId: tempo, expectedVersion: thu.version, reason: "The athlete asked for tempo" });
    expect(r.isError, r.raw).toBe(false);
    expect((await sessionRow(thu.id)).programId).toBe(tempo);
  });
});

describe("MCP day_steps and the training limits", () => {
  /** The 65 min run made 71 min with a longer easy cool-down: inside the card's 10%, but past 1.10x the longest run of the last 30 days (50 min). */
  const LONGER = { ...Z2_RUN, steps: [Z2_RUN.steps[0], Z2_RUN.steps[1], { ...Z2_RUN.steps[2], end: { type: "time", seconds: 16 * MIN } }] };

  beforeEach(async () => {
    await db.insert(garminConnections).values({ userId: me, encryptedKey: "x", lastSyncedAt: new Date() });
    await db.insert(garminActivities).values({ userId: me, garminActivityId: 88001, startTimeLocal: new Date("2026-10-26T07:00:00Z"), activityType: "running", data: { duration: 50 * MIN, distance: 9000 } });
  });

  it("refuses a day that breaks a limit and writes nothing, as change does", async () => {
    const { on } = await week();
    const thu = on(TODAY);
    const before = await liveRows(thu.id);
    const row = await sessionRow(thu.id);
    const revisions = (await db.select({ id: planRevisions.id }).from(planRevisions)).length;
    const r = await daySteps(thu.id, LONGER);
    expect(r.isError).toBe(true);
    const body = JSON.parse(r.raw);
    expect(body.applied).toBe(false);
    expect(body.brokenLimits).toEqual([expect.objectContaining({ rule: "long_run_cap" })]);
    expect(await sessionRow(thu.id)).toEqual(row);
    expect(await liveRows(thu.id)).toEqual(before);
    expect((await db.select({ id: planRevisions.id }).from(planRevisions)).length).toBe(revisions);
  });

  it("applies the day with the caller's override and stores it on the revision, as change does", async () => {
    const { on, run } = await week();
    const thu = on(TODAY);
    const r = await mcp()("manage_planned_session", {
      operation: "day_steps",
      id: thu.id,
      workout: LONGER,
      expectedVersion: thu.version,
      reason: "No running shoes",
      overrideLimits: ["long_run_cap"],
      overrideReason: "The athlete ran longer on trails last week without the watch.",
    });
    expect(r.isError, r.raw).toBe(false);
    expect(r.data.limits.overridden).toEqual([expect.objectContaining({ rule: "long_run_cap" })]);
    expect((await sessionRow(thu.id)).programId).not.toBe(run);
    const [rev] = await db.select().from(planRevisions).where(and(eq(planRevisions.objectType, "planned_session"), eq(planRevisions.objectId, thu.id))).orderBy(desc(planRevisions.id)).limit(1);
    expect(rev.limitCheck).toMatchObject({
      overridden: [expect.objectContaining({ rule: "long_run_cap" })],
      overrideReason: "The athlete ran longer on trails last week without the watch.",
    });
  });
});
