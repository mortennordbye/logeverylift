/**
 * Switch a run between Treadmill and Outdoor while it is paused: setRunMode
 * stores the new mode, surface and plan, keeps the steps done as they ran,
 * and refuses a run that is not the user's, not paused, a test, or whose
 * program steps changed since the start.
 */
import { db } from "@/db";
import { athleteThresholds, programSets, rides } from "@/db/schema";
import { sendRideEvent, setRunMode, startRide } from "@/lib/actions/rides";
import { rideTimeline } from "@/lib/utils/ride-timeline";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExercise, createSession, createStepProgram, createUser } from "./factories";
import { asUser } from "./setup";

const T0 = new Date("2026-12-02T06:00:00Z");
const MIN = 60_000;
let me: string;
let run: number;
let ids = 0;
const cid = () => `m${++ids}`;
const later = (ms: number) => vi.setSystemTime(new Date(T0.getTime() + ms));

/** 1 km warm-up, 20 min easy, 10 min cool-down. */
const aerobic = {
  v: 2,
  sport: "run",
  name: "Run aerobic",
  steps: [
    { type: "warmup", end: { type: "distance", meters: 1000 }, target: { metric: "hr", anchor: "lthr", zone: 1 } },
    { type: "work", end: { type: "time", seconds: 1200 }, target: { metric: "hr", anchor: "lthr", zone: 2 } },
    { type: "cooldown", end: { type: "time", seconds: 600 } },
  ],
};

function ok<T>(r: { success: true; data: T } | { success: false; error: string }): T {
  if (!r.success) throw new Error(r.error);
  return r.data;
}

async function setup(userId = me, workout: object = aerobic) {
  const { program, slots } = await createStepProgram(userId, run, workout);
  const session = await createSession(userId, program.id);
  return { programExerciseId: slots[0].programExerciseId, setIds: slots[0].setIds, sessionId: session.id };
}

/** Start outdoors, Lap the 1 km at 6 min, pause at 8 min. */
async function pausedOutdoor() {
  const s = await setup();
  const { ride } = ok(await startRide({ ...s, mode: "outdoor", clientId: cid() }));
  later(6 * MIN);
  ok(await sendRideEvent({ rideId: ride.id, clientId: cid(), kind: "lap", expectedSeq: 1 }));
  later(8 * MIN);
  const v = ok(await sendRideEvent({ rideId: ride.id, clientId: cid(), kind: "pause", expectedSeq: 2 }));
  return { s, ride: v.ride };
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  me = (await createUser({ enduranceEnabled: true })).id;
  run = (await createExercise({ name: `Run ${Math.random()}`, category: "cardio", discipline: "run" })).id;
  await db.insert(athleteThresholds).values([
    { userId: me, kind: "run_threshold_pace", value: 1000 / 339, measuredOn: "2026-11-01", source: "manual" },
    { userId: me, kind: "lthr_run", value: 180, measuredOn: "2026-11-01", source: "manual" },
  ]);
  asUser(me);
});

afterEach(() => vi.useRealTimers());

describe("setRunMode", () => {
  it("refuses a switch that would end the half-run step after the fact, and keeps the run as it was", async () => {
    // 5 km on the treadmill at 7 km/h, paused at 2300 s: 527 m to go. The outdoor estimate (2187 s) would make the 5 km done before the pause.
    const s = await setup(me, {
      v: 2,
      sport: "run",
      name: "Long warm-up",
      steps: [
        { type: "warmup", end: { type: "distance", meters: 5000 }, target: { metric: "hr", anchor: "lthr", zone: 2 } },
        { type: "cooldown", end: { type: "time", seconds: 600 } },
      ],
    });
    const { ride } = ok(await startRide({ ...s, mode: "indoor", clientId: cid() }));
    later(1000);
    ok(await sendRideEvent({ rideId: ride.id, clientId: cid(), kind: "belt", value: 70, stepKey: "s1", expectedSeq: 1 }));
    later(2300_000);
    const paused = ok(await sendRideEvent({ rideId: ride.id, clientId: cid(), kind: "pause", expectedSeq: 2 }));
    later(2400_000);
    const r = await setRunMode({ rideId: ride.id, mode: "outdoor", expectedSeq: paused.ride.seq });
    expect(r).toEqual({ success: false, error: "Finish or skip this step first" });
    const [row] = await db.select().from(rides).where(eq(rides.id, ride.id));
    expect(row.mode).toBe("indoor");
    expect(row.plan).toEqual(paused.plan);
  });

  it("switches a paused outdoor run to the treadmill and keeps the step done", async () => {
    const { ride } = await pausedOutdoor();
    later(9 * MIN);
    const v = ok(await setRunMode({ rideId: ride.id, mode: "indoor", expectedSeq: ride.seq }));
    expect(v.ride).toMatchObject({ mode: "indoor", surface: null, status: "paused" });
    expect(v.plan.mode).toBe("indoor");
    expect(v.plan.surface).toBeUndefined();
    // The 1 km ran outdoors: it keeps its outdoor rule; the rest is the treadmill's.
    expect(v.plan.steps[0].run?.rule).not.toBe("belt_distance");
    expect(v.plan.steps[1].run?.belt).not.toBeNull();
    const t = rideTimeline(v.plan, v.events, v.serverNow);
    expect(t.steps[0]).toMatchObject({ status: "done", activeSeconds: 360 });
    expect(t.current?.index).toBe(1);
    const [row] = await db.select().from(rides).where(eq(rides.id, ride.id));
    expect(row).toMatchObject({ mode: "indoor", surface: null });
  });

  it("switches back to outdoors on Road, and the same mode twice changes nothing", async () => {
    const { ride } = await pausedOutdoor();
    const tm = ok(await setRunMode({ rideId: ride.id, mode: "indoor", expectedSeq: ride.seq }));
    const same = ok(await setRunMode({ rideId: ride.id, mode: "indoor", expectedSeq: tm.ride.seq }));
    expect(same.plan).toEqual(tm.plan);
    const out = ok(await setRunMode({ rideId: ride.id, mode: "outdoor", expectedSeq: tm.ride.seq }));
    expect(out.ride).toMatchObject({ mode: "outdoor", surface: "road" });
    expect(out.plan.steps[1].run?.belt).toBeNull();
  });

  it("refuses a running run, another user's run and a stale seq", async () => {
    const s = await setup();
    const { ride } = ok(await startRide({ ...s, mode: "outdoor", clientId: cid() }));
    expect(await setRunMode({ rideId: ride.id, mode: "indoor", expectedSeq: ride.seq })).toEqual({ success: false, error: "Pause the run to switch" });
    later(MIN);
    ok(await sendRideEvent({ rideId: ride.id, clientId: cid(), kind: "pause", expectedSeq: 1 }));
    expect(await setRunMode({ rideId: ride.id, mode: "indoor", expectedSeq: 1 })).toMatchObject({ success: false });
    const other = (await createUser({ enduranceEnabled: true })).id;
    asUser(other);
    expect(await setRunMode({ rideId: ride.id, mode: "indoor", expectedSeq: 2 })).toEqual({ success: false, error: "Not found" });
  });

  it("refuses when the program's steps changed since the start", async () => {
    const { s, ride } = await pausedOutdoor();
    await db.delete(programSets).where(eq(programSets.id, s.setIds[2]));
    expect(await setRunMode({ rideId: ride.id, mode: "indoor", expectedSeq: ride.seq })).toEqual({
      success: false,
      error: "The run's steps changed since the start",
    });
  });
});
