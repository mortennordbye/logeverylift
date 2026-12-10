/**
 * The coach chat's read tools (docs/plans/coach-gaps.md, package 3) against a
 * real database: thresholds, a program with its resolved targets, the step
 * check, Garmin power, training load, readiness and strength history. Safety
 * test: with notes on every row they could come from (thresholds, program
 * exercises, steps, sessions, sets, the standing exercise note, the fuel log),
 * no read returns a `notes` or `note` field or any note's text. A user reads
 * only their own data. Made-up values only.
 */
import { db } from "@/db";
import { athleteThresholds, exerciseNotes, fuelLogs, garminActivities, garminActivityStreams, plannedSessions, programExercises, trainingCycleSlots, trainingCycles, workoutSets } from "@/db/schema";
import { getActiveCycleForUser } from "@/lib/actions/training-cycles";
import { runChatTool, type ToolContext } from "@/lib/coach/chat-tools";
import { and, asc, eq, isNull } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExercise, createProgram, createSession, createStepProgram, createUser } from "./factories";
import { asUser } from "./setup";

// Garmin is on for admins only when the key is set (src/lib/garmin/access.ts).
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  return { ...actual, env: new Proxy(actual.env, { get: (t, k) => (k === "GARMIN_KEY_ENCRYPTION_KEY" ? "k" : Reflect.get(t, k)) }) };
});

const SECRET = "PRIVATE-NOTE-TEXT";
/** A Tuesday; the cycle starts on the Monday before. */
const TODAY = "2026-11-17";
const MONDAY = "2026-11-16";
const GARMIN_ID = 9001;

const RIDE = {
  v: 2,
  sport: "bike",
  name: "Tempo",
  steps: [
    { type: "warmup", end: { type: "time", seconds: 600 }, note: SECRET },
    { type: "work", end: { type: "time", seconds: 900 }, target: { metric: "power", anchor: "ftp", low: 70, high: 80 }, target2: { metric: "hr", anchor: "lthr", low: 80, high: 95 }, note: SECRET },
    { type: "cooldown", end: { type: "time", seconds: 300 } },
  ],
};

let me: string;

/** Keys at any depth. */
function keysDeep(v: unknown): string[] {
  if (Array.isArray(v)) return v.flatMap(keysDeep);
  if (v && typeof v === "object") return Object.entries(v).flatMap(([k, x]) => [k, ...keysDeep(x)]);
  return [];
}

function expectNoNotes(out: unknown) {
  expect(keysDeep(out)).not.toContain("notes");
  expect(keysDeep(out)).not.toContain("note");
  expect(JSON.stringify(out)).not.toContain(SECRET);
}

/** Garmin's indoor ride of the Monday, 1 s samples, one lap per step. */
async function storeRide(userId: string, power: number) {
  const windows = [
    { seconds: 600, power: 100, hr: 110 },
    { seconds: 900, power, hr: 140 },
    { seconds: 300, power: 90, hr: 115 },
  ];
  const t0 = new Date(`${MONDAY}T08:00:00Z`);
  const t: number[] = [];
  const watts: number[] = [];
  const hr: number[] = [];
  for (const w of windows) for (let k = 0; k < w.seconds; k++) (t.push(t.length), watts.push(w.power), hr.push(w.hr));
  const iso = (x: number) => new Date(t0.getTime() + x * 1000).toISOString();
  let from = 0;
  const laps = windows.map((w) => {
    const l = { startTime: iso(from), totalElapsedTime: w.seconds, totalTimerTime: w.seconds, avgPower: w.power, avgHeartRate: w.hr };
    from += w.seconds;
    return l;
  });
  await db.insert(garminActivities).values({
    userId,
    garminActivityId: GARMIN_ID,
    startTimeLocal: t0,
    activityType: "indoor_cycling",
    data: { activityId: GARMIN_ID, activityName: "Indoor Cycling", startTimeGMT: t0.toISOString().slice(0, 19).replace("T", " "), duration: t.length, elapsedDuration: t.length, distance: 0 },
    filesFetchedAt: new Date(),
  });
  await db.insert(garminActivityStreams).values({
    userId,
    garminActivityId: GARMIN_ID,
    parserVersion: 3,
    sport: "cycling",
    subSport: "indoor_cycling",
    streams: { t, power: watts, hr, cadence: t.map(() => 88), distance: t.map(() => 0) },
    laps,
    sets: [],
    timeInZone: [],
    session: { startTime: iso(0), totalElapsedTime: t.length },
    lengths: [],
    events: [],
  });
  await db.insert(fuelLogs).values({ userId, garminActivityId: GARMIN_ID, carbsG: 60, notes: SECRET });
}

/** A weekday cycle with the ride on Monday, notes on every row that can hold one, and a logged squat session. */
async function seed(userId: string) {
  asUser(userId, "admin");
  await db.insert(athleteThresholds).values([
    { userId, kind: "ftp", value: 200, measuredOn: "2026-11-01", source: "test", notes: SECRET },
    { userId, kind: "lthr_bike", value: 160, measuredOn: "2026-08-01", source: "garmin", notes: SECRET },
  ]);
  const bike = (await createExercise({ name: `Bike ${Math.random()}`, category: "cardio", discipline: "bike" })).id;
  const { program: ride, slots } = await createStepProgram(userId, bike, RIDE);
  await db.update(programExercises).set({ notes: SECRET }).where(eq(programExercises.id, slots[0].programExerciseId));
  const [c] = await db.insert(trainingCycles).values({ userId, name: "Block", durationWeeks: 2, status: "active", startDate: MONDAY }).returning();
  await db.insert(trainingCycleSlots).values({ trainingCycleId: c.id, daySlot: 1, dayOfWeek: 1, programId: ride.id });
  await getActiveCycleForUser();
  const sessions = await db
    .select()
    .from(plannedSessions)
    .where(and(eq(plannedSessions.cycleId, c.id), isNull(plannedSessions.deletedAt)))
    .orderBy(asc(plannedSessions.date));

  const squat = await createExercise({ name: `Back squat ${Math.random()}` });
  const { program: lift } = await createProgram(userId, [{ exerciseId: squat.id, sets: [{ targetReps: 5, weightKg: "80" }] }]);
  await db.update(programExercises).set({ notes: SECRET }).where(eq(programExercises.programId, lift.id));
  const logged = await createSession(userId, lift.id, { date: "2026-11-10", isCompleted: true, notes: SECRET });
  await db.insert(workoutSets).values({ sessionId: logged.id, exerciseId: squat.id, setNumber: 1, actualReps: 5, weightKg: "80", rir: 2, restTimeSeconds: 120, notes: SECRET });
  await db.insert(exerciseNotes).values({ userId, exerciseId: squat.id, note: SECRET });
  return { ride, lift, squat, monday: sessions[0], nextMonday: sessions[1] };
}

const ctx = (userId: string): ToolContext => ({ userId, today: TODAY, proposals: [] });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T20:00:00Z`));
  me = (await createUser({ enduranceEnabled: true, timeZone: "UTC", role: "admin" })).id;
});
afterEach(() => vi.useRealTimers());

describe("the chat's read tools", () => {
  it("read thresholds, programs, the step check, Garmin power, load, readiness and lifts, and never a note", async () => {
    const { ride, lift, squat, monday, nextMonday } = await seed(me);
    await storeRide(me, 175);
    const c = ctx(me);

    const thresholds = (await runChatTool(c, "get_thresholds", {})) as { thresholds: { kind: string; value: number; stale: boolean }[] };
    expect(thresholds.thresholds.map((t) => [t.kind, t.value, t.stale])).toEqual([
      ["ftp", 200, false],
      ["lthr_bike", 160, true],
    ]);

    const program = (await runChatTool(c, "get_program", { programId: ride.id })) as Record<string, unknown>;
    expect(program).toMatchObject({ programId: ride.id, version: 1, thresholdsUsed: ["FTP 200 W, 2026-11-01, test", "Threshold HR, bike 160 bpm, 2026-08-01, garmin, stale"] });
    expect(JSON.stringify(program)).toContain('"target":"140-160 W","cap":"128-152 bpm"');
    expect(await runChatTool(c, "get_program", { sessionId: monday.id })).toEqual(program);

    const check = (await runChatTool(c, "get_session_check", { sessionId: monday.id })) as { parts: { numbersFrom: string; verdict: { metric: string; mark: string }[] }[] };
    expect(check.parts[0].numbersFrom).toBe("garmin");
    expect(check.parts[0].verdict.find((v) => v.metric === "power")?.mark).toBe("over");

    const activity = (await runChatTool(c, "get_garmin_activity", { id: GARMIN_ID })) as { laps: { avgPower: number }[] };
    expect(activity.laps.map((l) => l.avgPower)).toEqual([100, 175, 90]);
    expect(activity).not.toHaveProperty("fuel");

    const history = (await runChatTool(c, "get_exercise_history", { exercise: squat.name })) as { sessions: { date: string; sets: { reps: number; weightKg: number; rir: number }[] }[] };
    expect(history.sessions).toEqual([{ date: "2026-11-10", sets: [expect.objectContaining({ reps: 5, weightKg: 80, rir: 2 })] }]);

    const load = (await runChatTool(c, "get_training_load", { days: 7 })) as { days: unknown[] };
    expect(load.days).toHaveLength(7);
    const readiness = await runChatTool(c, "get_readiness", {});
    expect(readiness).toHaveProperty("readiness");

    const reads = [thresholds, program, check, activity, history, load, readiness, await runChatTool(c, "get_program", { programId: lift.id })];
    for (const out of reads) expectNoNotes(out);

    // A propose tool reads the program and thresholds on the server and returns the data lines.
    const proposed = (await runChatTool(c, "propose_change", { sessionId: nextMonday.id, programId: ride.id, reason: "Keep the tempo ride." })) as { data: { steps: string[]; thresholdsUsed: string[] } };
    expect(proposed.data.steps[1]).toBe("15 min 70-80% FTP · 140-160 W · cap 128-152 bpm");
    expect(proposed.data.thresholdsUsed).toHaveLength(2);
    expect(JSON.stringify(proposed)).not.toContain(SECRET);
  });

  it("reads only the user's own program, session, activity and lifts", async () => {
    const { ride, squat, monday } = await seed(me);
    await storeRide(me, 175);
    const other = (await createUser({ enduranceEnabled: true, timeZone: "UTC", role: "admin" })).id;
    const c = ctx(other);
    expect(await runChatTool(c, "get_program", { programId: ride.id })).toEqual({ error: "No such program." });
    expect(await runChatTool(c, "get_program", { sessionId: monday.id })).toEqual({ error: "No such session." });
    expect(await runChatTool(c, "get_session_check", { sessionId: monday.id })).toEqual({ error: "No such session." });
    expect(await runChatTool(c, "get_garmin_activity", { id: GARMIN_ID })).toEqual({ error: "No such activity." });
    expect(await runChatTool(c, "get_exercise_history", { exercise: squat.name })).toMatchObject({ error: expect.stringContaining("No logged exercise") });
    expect(await runChatTool(c, "get_thresholds", {})).toMatchObject({ thresholds: [] });
  });
});
