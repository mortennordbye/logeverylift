/**
 * "Ride again" after a ride that ended early (docs/plans/bike-ride-logger.md,
 * section 9): a new ride of the same exercise on the same workout, through
 * startRide with `again`. The earlier ride's saved steps stay. A finished
 * ride keeps its workout (the next ride starts a new one); a workout with no
 * ride of the exercise, or a ride of another exercise, gives no restart.
 */
import { db } from "@/db";
import { athleteThresholds, rides, workoutSessions, workoutSets } from "@/db/schema";
import { sendRideEvent, startRide } from "@/lib/actions/rides";
import { finishedRideWorkout } from "@/lib/bike-exercise-view";
import { completeWorkoutSession } from "@/lib/actions/workout-sessions";
import { logWorkoutSet } from "@/lib/actions/workout-sets";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExercise, createSession, createStepProgram, createUser } from "./factories";
import { asUser } from "./setup";

const T0 = new Date("2026-11-17T17:00:00Z").getTime();
const at = (s: number) => T0 + s * 1000;
let me: string;
let bike: number;
let ids = 0;
const cid = () => `a${++ids}`;

const ride = {
  v: 2,
  sport: "bike",
  name: "Bike tempo",
  steps: [
    { type: "warmup", end: { type: "time", seconds: 600 }, target: { metric: "power", anchor: "ftp", low: 50, high: 60 } },
    { type: "work", end: { type: "time", seconds: 900 }, target: { metric: "power", anchor: "ftp", low: 76, high: 85 } },
    { type: "cooldown", end: { type: "time", seconds: 300 } },
  ],
};

function ok<T>(r: { success: true; data: T } | { success: false; error: string }): T {
  if (!r.success) throw new Error(r.error);
  return r.data;
}

/** A one-exercise ride that ended early in its work step, its warm-up saved and its workout finished, as ride mode leaves it. */
async function endedEarly() {
  const { program, slots } = await createStepProgram(me, bike, ride);
  const session = await createSession(me, program.id);
  const s = { sessionId: session.id, programExerciseId: slots[0].programExerciseId, setIds: slots[0].setIds, programId: program.id };
  const first = ok(await startRide({ sessionId: s.sessionId, programExerciseId: s.programExerciseId, mode: "outdoor", clientId: cid() }));
  vi.setSystemTime(at(700));
  ok(
    await logWorkoutSet({
      sessionId: s.sessionId,
      exerciseId: bike,
      setNumber: 1,
      programSetId: s.setIds[0],
      actualReps: 0,
      weightKg: 0,
      durationSeconds: 600,
      restTimeSeconds: 0,
      isCompleted: true,
      stepStatus: "done",
      targetOffsetW: 0,
      extendedSeconds: 0,
      sources: { durationSeconds: "clock" },
    }),
  );
  const end = ok(await sendRideEvent({ rideId: first.ride.id, clientId: cid(), kind: "end", expectedSeq: 1 }));
  expect(end.ride.status).toBe("ended_early");
  ok(await completeWorkoutSession({ sessionId: s.sessionId, endTime: new Date(at(700)).toISOString() }));
  return { ...s, firstId: first.ride.id };
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  me = (await createUser({ enduranceEnabled: true, timeZone: "UTC" })).id;
  bike = (await createExercise({ name: `Bike ${Math.random()}`, category: "cardio", discipline: "bike" })).id;
  await db.insert(athleteThresholds).values({ userId: me, kind: "ftp", value: 200, measuredOn: "2026-11-01", source: "manual" });
  asUser(me);
});
afterEach(() => vi.useRealTimers());

describe("Ride again", () => {
  it("starts a new ride on the same workout, which opens again; the earlier steps stay", async () => {
    const s = await endedEarly();
    vi.setSystemTime(at(900));
    // Without `again` the finished workout takes no ride.
    expect(await startRide({ sessionId: s.sessionId, programExerciseId: s.programExerciseId, mode: "outdoor", clientId: cid() })).toEqual({
      success: false,
      error: "This workout is finished",
    });

    const again = ok(await startRide({ sessionId: s.sessionId, programExerciseId: s.programExerciseId, mode: "outdoor", clientId: cid(), again: true }));
    expect(again.ride).toMatchObject({ sessionId: s.sessionId, status: "running" });
    expect(again.ride.id).not.toBe(s.firstId);
    const [w] = await db.select().from(workoutSessions).where(eq(workoutSessions.id, s.sessionId));
    expect(w).toMatchObject({ isCompleted: false, endTime: null });
    const sets = await db.select().from(workoutSets).where(eq(workoutSets.sessionId, s.sessionId));
    expect(sets.find((x) => x.programSetId === s.setIds[0])).toMatchObject({ stepStatus: "done", durationSeconds: 600 });
    const [old] = await db.select().from(rides).where(eq(rides.id, s.firstId));
    expect(old.status).toBe("ended_early");
  });

  it("a finished ride keeps its workout: again is refused there, and the next ride in a new workout leaves its rows and done state alone", async () => {
    const { program, slots } = await createStepProgram(me, bike, ride);
    const first = await createSession(me, program.id);
    const pe = slots[0].programExerciseId;
    const one = ok(await startRide({ sessionId: first.id, programExerciseId: pe, mode: "indoor", clientId: cid() }));
    vi.setSystemTime(at(600));
    ok(
      await logWorkoutSet({
        sessionId: first.id,
        exerciseId: bike,
        setNumber: 1,
        programSetId: slots[0].setIds[0],
        actualReps: 0,
        weightKg: 0,
        durationSeconds: 600,
        restTimeSeconds: 0,
        isCompleted: true,
        stepStatus: "done",
        targetOffsetW: 0,
        extendedSeconds: 0,
        sources: { durationSeconds: "clock" },
      }),
    );
    vi.setSystemTime(at(1900));
    ok(await completeWorkoutSession({ sessionId: first.id }));
    const [old] = await db.select().from(rides).where(eq(rides.id, one.ride.id));
    expect(old.status).toBe("finished");
    const before = await db.select().from(workoutSets).where(eq(workoutSets.sessionId, first.id));

    // Ride again does not reopen a finished ride's workout.
    expect(await startRide({ sessionId: first.id, programExerciseId: pe, mode: "outdoor", clientId: cid(), again: true })).toEqual({
      success: false,
      error: "This workout is finished",
    });

    // The run page starts a new workout; the second ride ends after 2 min.
    const second = await createSession(me, program.id);
    const two = ok(await startRide({ sessionId: second.id, programExerciseId: pe, mode: "outdoor", clientId: cid() }));
    vi.setSystemTime(at(2020));
    expect(ok(await sendRideEvent({ rideId: two.ride.id, clientId: cid(), kind: "end", expectedSeq: 1 })).ride.status).toBe("ended_early");

    const [w1] = await db.select().from(workoutSessions).where(eq(workoutSessions.id, first.id));
    expect(w1).toMatchObject({ isCompleted: true, endedEarly: false });
    expect(await db.select().from(workoutSets).where(eq(workoutSets.sessionId, first.id))).toEqual(before);
    const [r2] = await db.select().from(rides).where(eq(rides.id, two.ride.id));
    expect(r2.sessionId).toBe(second.id);
  });

  it("a finished workout with no ride of the exercise gives no restart", async () => {
    const { program, slots } = await createStepProgram(me, bike, ride);
    const session = await createSession(me, program.id);
    ok(await completeWorkoutSession({ sessionId: session.id }));
    expect(await startRide({ sessionId: session.id, programExerciseId: slots[0].programExerciseId, mode: "indoor", clientId: cid(), again: true })).toEqual({
      success: false,
      error: "This workout is finished",
    });
  });
});

describe("the workout page after a finished ride (starts no new workout)", () => {
  it("is true while the newest ride of the program is in a finished workout of the last 12 h", async () => {
    const { program, slots } = await createStepProgram(me, bike, ride);
    const session = await createSession(me, program.id);
    expect(await finishedRideWorkout(me, program.id)).toBe(false);
    ok(await startRide({ sessionId: session.id, programExerciseId: slots[0].programExerciseId, mode: "indoor", clientId: cid() }));
    // The ride runs and its workout is open.
    expect(await finishedRideWorkout(me, program.id)).toBe(false);
    vi.setSystemTime(at(1900));
    ok(await completeWorkoutSession({ sessionId: session.id }));
    expect(await finishedRideWorkout(me, program.id)).toBe(true);
    // 12 h on, the page starts a workout again.
    vi.setSystemTime(at(13 * 3600));
    expect(await finishedRideWorkout(me, program.id)).toBe(false);
  });

  it("is false for a finished workout of another day within 12 h (last night's ride, this morning's page)", async () => {
    const { program, slots } = await createStepProgram(me, bike, ride);
    const session = await createSession(me, program.id);
    ok(await startRide({ sessionId: session.id, programExerciseId: slots[0].programExerciseId, mode: "indoor", clientId: cid() }));
    vi.setSystemTime(at(1900));
    ok(await completeWorkoutSession({ sessionId: session.id }));
    await db.update(workoutSessions).set({ date: "2026-11-16" }).where(eq(workoutSessions.id, session.id));
    expect(await finishedRideWorkout(me, program.id)).toBe(false);
  });
});
