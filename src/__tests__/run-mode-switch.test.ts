import { describe, expect, it } from "vitest";
import { rideTimeline, type RideEventInput } from "@/lib/utils/ride-timeline";
import { buildRunPlan, switchRunPlan } from "@/lib/utils/run-plan";
import { parseWorkout, type ThresholdValues, type Workout } from "@/lib/utils/workout-steps";

/** A run switches between Treadmill and Outdoor while paused: the steps done keep how they ran. */

const T0 = Date.UTC(2026, 11, 2, 6, 0, 0);
const at = (s: number) => T0 + s * 1000;
const OWNER: ThresholdValues = { run_threshold_pace: 1000 / 339, lthr_run: 180 };

function tree(w: unknown): Workout {
  const r = parseWorkout(w);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.workout;
}

/** 1 km easy (a distance step), 20 min easy, 10 min cool-down. */
const workout = tree({
  v: 2,
  sport: "run",
  name: "Run aerobic",
  steps: [
    { type: "warmup", end: { type: "distance", meters: 1000 }, target: { metric: "hr", anchor: "lthr", zone: 2 } },
    { type: "work", end: { type: "time", seconds: 1200 }, target: { metric: "hr", anchor: "lthr", zone: 2 } },
    { type: "cooldown", end: { type: "time", seconds: 600 } },
  ],
});
const ids = [11, 12, 13];
const outdoor = buildRunPlan(workout, ids, OWNER, "outdoor", { surface: "road" });
const treadmill = buildRunPlan(workout, ids, OWNER, "indoor");

describe("switchRunPlan", () => {
  it("keeps the steps done and takes the new mode from the current step on", () => {
    const next = switchRunPlan(outdoor, treadmill, 1);
    expect(next).not.toBeNull();
    expect(next!.mode).toBe("indoor");
    expect(next!).not.toHaveProperty("surface");
    expect(next!.steps[0]).toEqual(outdoor.steps[0]);
    expect(next!.steps[1]).toEqual(treadmill.steps[1]);
    expect(next!.steps[2]).toEqual(treadmill.steps[2]);
  });

  it("keeps the frozen thresholds and dropped steps of the old plan", () => {
    const old = { ...outdoor, thresholds: { ...OWNER, lthr_run: 175 }, dropped: [] };
    const next = switchRunPlan(old, treadmill, 0)!;
    expect(next.thresholds).toEqual(old.thresholds);
    expect(next.dropped).toBe(old.dropped);
  });

  it("refuses a plan whose steps are not the same steps", () => {
    const other = buildRunPlan(workout, [21, 22, 23], OWNER, "indoor");
    expect(switchRunPlan(outdoor, other, 1)).toBeNull();
    const shorter = { ...treadmill, steps: treadmill.steps.slice(0, 2) };
    expect(switchRunPlan(outdoor, shorter, 1)).toBeNull();
  });

  it("a done outdoor distance step stays done after a switch to the treadmill", () => {
    let seq = 0;
    const ev = (kind: RideEventInput["kind"], s: number, value?: number): RideEventInput => ({ seq: ++seq, kind, at: at(s), ...(value !== undefined && { value }) });
    // The 1 km step ended on Lap at 6 min, then a pause at 8 min.
    const events = [ev("start", 0), ev("lap", 360), ev("pause", 480)];
    const before = rideTimeline(outdoor, events, at(500));
    expect(before.current?.index).toBe(1);
    const next = switchRunPlan(outdoor, treadmill, before.current!.index)!;
    // Resume and set a belt: the done step stays done at 6 min, the clock goes on.
    const after = rideTimeline(next, [...events, ev("resume", 520), ev("belt", 521, 85)], at(600));
    expect(after.status).toBe("running");
    expect(after.current?.index).toBe(1);
    expect(after.steps[0]).toMatchObject({ status: "done", activeSeconds: 360 });
  });
});
