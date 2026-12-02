import { describe, expect, it } from "vitest";
import { buildRidePlan, rideTimeline, type RideEventInput } from "@/lib/utils/ride-timeline";
import { buildRunPlan } from "@/lib/utils/run-plan";
import { parseWorkout, type ThresholdValues, type Workout } from "@/lib/utils/workout-steps";

/** An End before the last step's planned time is up is an early end, on a one-step run or ride too. */

const T0 = Date.UTC(2026, 11, 2, 6, 4, 55);
const at = (s: number) => T0 + s * 1000;
const OWNER: ThresholdValues = { run_threshold_pace: 1000 / 339, lthr_run: 172, ftp: 186 };

function tree(w: unknown): Workout {
  const r = parseWorkout(w);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.workout;
}

let seq = 0;
const ev = (kind: RideEventInput["kind"], s: number, value?: number): RideEventInput => ({ seq: ++seq, kind, at: at(s), ...(value !== undefined && { value }) });

/** "1 General · Run" of 2 Dec: one steady step of 65 min. */
const steady = tree({ v: 2, sport: "run", name: "1 General · Run", steps: [{ type: "work", end: { type: "time", seconds: 3900 }, target: { metric: "hr", anchor: "lthr", zone: 2 } }] });
const run = buildRunPlan(steady, [1], OWNER, "outdoor", { surface: "road" });

describe("End on the last step", () => {
  it("the owner's run of 2 Dec: Pause at 9 s, End at 11 s is ended early, not finished", () => {
    const t = rideTimeline(run, [ev("start", 0), ev("pause", 9), ev("end", 11)], at(20));
    expect(t.status).toBe("ended_early");
    expect(t.steps[0]).toMatchObject({ status: "partial", activeSeconds: 9 });
  });

  it("an End in the last minute of the last step is a finished run", () => {
    const t = rideTimeline(run, [ev("start", 0), ev("end", 3860)], at(3870));
    expect(t.status).toBe("finished");
  });

  it("a lap step ended by End stays finished", () => {
    const lap = buildRunPlan(tree({ v: 2, sport: "run", name: "Lap", steps: [{ type: "work", end: { type: "lap" } }] }), [1], OWNER, "outdoor", { surface: "road" });
    expect(rideTimeline(lap, [ev("start", 0), ev("end", 30)], at(40)).status).toBe("finished");
  });

  it("a one-step ride ended after 2 min of 60 is ended early", () => {
    const ride = buildRidePlan(
      tree({ v: 2, sport: "bike", name: "Ride", steps: [{ type: "work", end: { type: "time", seconds: 3600 }, target: { metric: "power", anchor: "ftp", low: 70, high: 75 } }] }),
      [1],
      OWNER,
      "indoor",
    );
    expect(rideTimeline(ride, [ev("start", 0), ev("end", 120)], at(130)).status).toBe("ended_early");
  });
});

describe("End at the last step (after a reload)", () => {
  /** Warm-up 10 min, steady 50 min. */
  const two = buildRunPlan(
    tree({ v: 2, sport: "run", name: "Two", steps: [{ type: "warmup", end: { type: "time", seconds: 600 } }, { type: "work", end: { type: "time", seconds: 3000 } }] }),
    [1, 2],
    OWNER,
    "outdoor",
    { surface: "road" },
  );

  it("leaves the running step out even when the server moved the end to the last heartbeat", () => {
    // The warm-up ran; the steady step ran 14 s before the reload; the end lands at the heartbeat.
    const t = rideTimeline(two, [ev("start", 0), ev("end", 614, 1)], at(620));
    expect(t.steps.map((s) => [s.index, s.status])).toEqual([[0, "done"]]);
    expect(t.status).toBe("ended_early");
  });

  it("on a one-step run it leaves the step out and the run ended early", () => {
    const t = rideTimeline(run, [ev("start", 0), ev("end", 14, 1)], at(20));
    expect(t.steps).toEqual([]);
    expect(t.status).toBe("ended_early");
  });

  it("a plain End keeps the seconds of the running step", () => {
    const t = rideTimeline(two, [ev("start", 0), ev("end", 614)], at(620));
    expect(t.steps.map((s) => s.status)).toEqual(["done", "partial"]);
  });
});
