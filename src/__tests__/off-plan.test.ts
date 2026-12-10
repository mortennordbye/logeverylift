import type { StepLog } from "@/lib/utils/ride-results";
import { buildRidePlan } from "@/lib/utils/ride-timeline";
import { buildRunPlan } from "@/lib/utils/run-plan";
import { checkSteps } from "@/lib/utils/session-check";
import { newPatterns, offPlanPatterns, sessionLean, type PatternSession } from "@/lib/utils/off-plan";
import { parseWorkout, type ThresholdValues, type Workout } from "@/lib/utils/workout-steps";
import { describe, expect, it } from "vitest";

/** The off-plan pattern (docs/plans/coach-gaps.md, package 2, safety test 2). Made-up thresholds. */

const TH: ThresholdValues = { ftp: 200, lthr_bike: 160, lthr_run: 170, run_threshold_pace: 1000 / 300 };

function tree(w: unknown): Workout {
  const r = parseWorkout(w);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.workout;
}

const log = (over: Partial<StepLog>): StepLog => ({
  status: "done",
  durationSeconds: 600,
  targetOffsetW: 0,
  extendedSeconds: 0,
  avgPower: null,
  avgHr: null,
  maxHr: null,
  avgCadence: null,
  avgSpeed: null,
  distanceMeters: null,
  climbM: null,
  rpe: null,
  sources: null,
  ...over,
});

type Work = "zone2" | "ramp" | "free" | "fixed";

/**
 * A 10 min warm-up, 40 min of work and a 5 min cool-down. Zone 2 at FTP 200
 * is 110-148 W, so the margin is 10 W: 152 W is in, 165 W is over.
 */
function ride(id: number, date: string, o: { power: number; hr?: number; warmPower?: number; work?: Work; test?: boolean; race?: boolean; th?: ThresholdValues }): PatternSession {
  const work = o.work ?? "zone2";
  const step =
    work === "ramp"
      ? { type: "work", end: { type: "time", seconds: 2400 }, ramp: { anchor: "ftp", from: 55, to: 75 } }
      : work === "free"
        ? { type: "work", end: { type: "time", seconds: 2400 }, free: true }
        : work === "fixed"
          ? { type: "work", end: { type: "time", seconds: 2400 }, target: { metric: "power", anchor: "absolute", low: 110, high: 148 } }
          : { type: "work", end: { type: "time", seconds: 2400 }, target: { metric: "power", anchor: "ftp", zone: 2 } };
  const th = o.th ?? TH;
  const plan = buildRidePlan(
    tree({ v: 2, sport: "bike", name: "Ride", steps: [{ type: "warmup", end: { type: "time", seconds: 600 }, target: { metric: "power", anchor: "ftp", low: 40, high: 50 } }, step, { type: "cooldown", end: { type: "time", seconds: 300 } }] }),
    [1, 2, 3],
    th,
    "indoor",
  );
  const steps = checkSteps(plan, {
    1: log({ durationSeconds: 600, avgPower: o.warmPower ?? 90, avgHr: 110 }),
    2: log({ durationSeconds: 2400, avgPower: o.power, avgHr: o.hr ?? 125 }),
    3: log({ durationSeconds: 300, avgPower: 80, avgHr: 105 }),
  });
  return { id, date, sport: "bike", test: !!o.test, race: !!o.race, thresholds: th, steps };
}

describe("sessionLean", () => {
  it("judges the work time against a margin of 5% of FTP, not the check's 3 W", () => {
    expect(sessionLean(ride(1, "2026-11-02", { power: 152 }), "power")).toMatchObject({ way: null, actual: 152, plan: "110-148" });
    expect(sessionLean(ride(1, "2026-11-02", { power: 165 }), "power")).toMatchObject({ way: "over", outShare: 1, actual: 165, hr: 125 });
    expect(sessionLean(ride(1, "2026-11-02", { power: 95 }), "power")).toMatchObject({ way: "under" });
  });

  it("leaves out the warm-up, a ramp and a free spin", () => {
    expect(sessionLean(ride(1, "2026-11-02", { power: 130, warmPower: 200 }), "power")).toMatchObject({ way: null });
    expect(sessionLean(ride(1, "2026-11-02", { power: 250, work: "ramp" }), "power")).toBeNull();
    expect(sessionLean(ride(1, "2026-11-02", { power: 250, work: "free" }), "power")).toBeNull();
  });

  it("with fixed watts and no FTP, the margin is 5% of the target", () => {
    // 5% of 129 W (the middle of 110-148) is 6.45 W.
    expect(sessionLean(ride(1, "2026-11-02", { power: 154, work: "fixed", th: {} }), "power")).toMatchObject({ way: null });
    expect(sessionLean(ride(1, "2026-11-02", { power: 156, work: "fixed", th: {} }), "power")).toMatchObject({ way: "over" });
  });
});

describe("offPlanPatterns", () => {
  it("power over on 2 of the last 3 rides, at zone 2 heart rate, is one pattern that leads with FTP may be low", () => {
    const got = offPlanPatterns([ride(1, "2026-11-02", { power: 165 }), ride(2, "2026-11-04", { power: 130 }), ride(3, "2026-11-06", { power: 162, hr: 135 })]);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({
      key: "bike:power:over:ftp=200",
      sport: "bike",
      metric: "power",
      way: "over",
      out: 2,
      of: 3,
      anchor: { kind: "ftp", value: 200 },
      marginPct: 5,
      unit: "W",
      lead: "ftp_may_be_low",
    });
    expect(got[0].sessions.map((s) => [s.id, s.actual, s.way, s.hr, s.hrZone])).toEqual([
      [1, 165, "over", 125, 1],
      [2, 130, null, null, null],
      [3, 162, "over", 135, 2],
    ]);
  });

  it("with heart rate above zone 2 on a ride out, it does not lead with FTP", () => {
    const got = offPlanPatterns([ride(1, "2026-11-02", { power: 165 }), ride(2, "2026-11-04", { power: 165, hr: 150 })]);
    expect(got[0]).toMatchObject({ way: "over", out: 2, of: 2, lead: null });
  });

  it("a ride a few watts over, a ramp, a free spin, a test and a race give no pattern", () => {
    expect(
      offPlanPatterns([
        ride(1, "2026-11-02", { power: 165 }),
        ride(2, "2026-11-03", { power: 152 }),
        ride(3, "2026-11-04", { power: 250, work: "ramp" }),
        ride(4, "2026-11-05", { power: 250, work: "free" }),
        ride(5, "2026-11-06", { power: 190, test: true }),
        ride(6, "2026-11-07", { power: 190, race: true }),
      ]),
    ).toEqual([]);
    expect(offPlanPatterns([152, 151, 153].map((w, i) => ride(i + 1, `2026-11-0${i + 2}`, { power: w })))).toEqual([]);
  });

  it("reads only the last 3 rides that judged the metric", () => {
    const rides = [165, 165, 130, 130, 165].map((w, i) => ride(i + 1, `2026-11-0${i + 1}`, { power: w }));
    expect(offPlanPatterns(rides)).toEqual([]);
  });

  it("reads sessions in date order whatever order they come in", () => {
    const got = offPlanPatterns([ride(3, "2026-11-06", { power: 165 }), ride(1, "2026-11-02", { power: 130 }), ride(2, "2026-11-04", { power: 165 })]);
    expect(got[0].sessions.map((s) => s.id)).toEqual([1, 2, 3]);
  });

  it("runs: heart rate over on easy runs is a pattern of its own", () => {
    const plan = buildRunPlan(
      tree({ v: 2, sport: "run", name: "Easy run", steps: [{ type: "work", end: { type: "time", seconds: 2400 }, target: { metric: "hr", anchor: "lthr", zone: 2 } }] }),
      [1],
      TH,
      "indoor",
    );
    const run = (id: number, date: string, hr: number): PatternSession => ({ id, date, sport: "run", test: false, race: false, thresholds: TH, steps: checkSteps(plan, { 1: log({ durationSeconds: 2400, avgHr: hr, avgSpeed: 2.8 }) }) });
    // Run zone 2 at LTHR 170 tops out near 152; 5% of LTHR is 8.5 bpm.
    const got = offPlanPatterns([run(1, "2026-11-02", 166), run(2, "2026-11-04", 150), run(3, "2026-11-06", 165)]);
    expect(got.map((p) => [p.key, p.out, p.of, p.lead])).toEqual([["run:hr:over:lthr_run=170", 2, 3, null]]);
  });
});

describe("newPatterns", () => {
  const rides = (th: ThresholdValues) => offPlanPatterns([ride(1, "2026-11-02", { power: 175, th }), ride(2, "2026-11-04", { power: 175, th })]);

  it("a pattern already told is not new; the same pattern at a new FTP is", () => {
    const told = rides(TH).map((p) => p.key);
    expect(newPatterns(rides(TH), told)).toEqual([]);
    const higher = rides({ ...TH, ftp: 210 });
    expect(higher.map((p) => p.key)).toEqual(["bike:power:over:ftp=210"]);
    expect(newPatterns(higher, told)).toHaveLength(1);
  });
});
