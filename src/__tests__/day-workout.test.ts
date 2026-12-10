import {
  DAY_SCOPE,
  dayCardSteps,
  dayTimeLine,
  dayWorkoutFieldProblems,
  dayWorkoutName,
  notHarderProblems,
  rideCheck,
  thresholdsChanged,
  thresholdsUsedLine,
  workoutProfile,
  type DayReference,
} from "@/lib/utils/day-workout";
import { easyWorkout } from "@/lib/utils/training-limits";
import { parseWorkout, targetZone, zoneOfPercent, type ThresholdValues, type Workout } from "@/lib/utils/workout-steps";
import { describe, expect, it } from "vitest";

/**
 * The one-day workout card's guards (docs/plans/coach-gaps.md, 4a and the
 * safety tests in section 7). Made-up thresholds: FTP 200 W, bike LTHR
 * 160 bpm, run LTHR 170 bpm, max HR 190.
 */

const TH: ThresholdValues = { ftp: 200, lthr_bike: 160, lthr_run: 170, max_hr: 190 };
const MIN = 60;

function w(input: unknown): Workout {
  const r = parseWorkout(input);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.workout;
}

/** The plan of the day: a 65 min run, warm-up and cool-down in zone 1, 45 min in HR zone 2. */
const Z2_RUN = w({
  v: 2,
  sport: "run",
  name: "Run aerobic",
  steps: [
    { type: "warmup", end: { type: "time", seconds: 10 * MIN }, target: { metric: "hr", anchor: "lthr", zone: 1 } },
    { type: "work", end: { type: "time", seconds: 45 * MIN }, target: { metric: "hr", anchor: "lthr", zone: 2 } },
    { type: "cooldown", end: { type: "time", seconds: 10 * MIN }, target: { metric: "hr", anchor: "lthr", zone: 1 } },
  ],
});
const PLAN: DayReference[] = [{ name: "the plan", workouts: [Z2_RUN] }];

/** A 65 min ride: warm-up, 45 min at `low`-`high` % FTP with an HR zone 2 cap, cool-down. */
function ride(low: number, high: number, mainSeconds = 45 * MIN, extra: Record<string, unknown> = {}) {
  return w({
    v: 2,
    sport: "bike",
    name: "anything the model wrote",
    steps: [
      { type: "warmup", end: { type: "time", seconds: 10 * MIN }, target: { metric: "power", anchor: "ftp", low: 45, high: 54 } },
      { type: "work", end: { type: "time", seconds: mainSeconds }, target: { metric: "power", anchor: "ftp", low, high }, target2: { metric: "hr", anchor: "lthr", zone: 2 }, cadence: { low: 80, high: 90 }, ...extra },
      { type: "cooldown", end: { type: "time", seconds: 10 * MIN }, target: { metric: "power", anchor: "ftp", low: 40, high: 50 } },
    ],
  });
}

describe("zones", () => {
  it("reads each scale at the hardest end of a target", () => {
    expect(zoneOfPercent("power", 74)).toBe(2);
    expect(zoneOfPercent("power", 74.9)).toBe(2);
    expect(zoneOfPercent("power", 75)).toBe(3);
    expect(zoneOfPercent("power", 80)).toBe(3);
    expect(zoneOfPercent("maxHr", 70)).toBe(2);
    expect(zoneOfPercent("maxHr", 71)).toBe(3);
    expect(zoneOfPercent("hrRun", 89)).toBe(2);
    expect(zoneOfPercent("hrBike", 81)).toBe(2);
    expect(zoneOfPercent("pace", 120)).toBe(2);
    expect(zoneOfPercent("pace", 100)).toBe(4);
    expect(targetZone({ metric: "power", anchor: "ftp", low: 55, high: 75 }, "bike", TH)).toBe(3);
    expect(targetZone({ metric: "power", anchor: "absolute", low: 110, high: 140 }, "bike", TH)).toBe(2);
    expect(targetZone({ metric: "power", anchor: "absolute", low: 110, high: 140 }, "bike", {})).toBeNull();
    expect(targetZone({ metric: "hr", anchor: "lthr", zone: 4 }, "run", TH)).toBe(4);
    expect(targetZone({ metric: "pace", anchor: "threshold_pace", low: 75, high: 85 }, "run", TH)).toBe(2);
    expect(targetZone({ metric: "rpe", anchor: "absolute", low: 3, high: 4 }, "run", TH)).toBeNull();
  });

  it("reads the readiness swap's easy session as zone 2", () => {
    expect(workoutProfile([easyWorkout("bike", 50 * MIN)], TH)).toMatchObject({ topWork: 2, seconds: 50 * MIN, hard: false });
  });
});

describe("dayWorkoutFieldProblems", () => {
  it("passes a ride on stored thresholds", () => {
    expect(dayWorkoutFieldProblems(ride(60, 72), TH)).toEqual([]);
  });

  it("refuses fixed watts, an anchor with no stored value, and an HR cap with no LTHR", () => {
    const fixed = w({ v: 2, sport: "bike", name: "x", steps: [{ type: "work", end: { type: "time", seconds: 3600 }, target: { metric: "power", anchor: "absolute", low: 120, high: 140 } }] });
    expect(dayWorkoutFieldProblems(fixed, TH)).toEqual([expect.stringContaining("fixed watts are not allowed")]);
    const bpm = w({ v: 2, sport: "run", name: "x", steps: [{ type: "work", end: { type: "time", seconds: 3600 }, target: { metric: "hr", anchor: "absolute", low: 130, high: 145 } }] });
    expect(dayWorkoutFieldProblems(bpm, TH)).toEqual([expect.stringContaining("fixed bpm are not allowed")]);
    expect(dayWorkoutFieldProblems(ride(60, 72), { ...TH, ftp: undefined })).toEqual(expect.arrayContaining([expect.stringContaining("FTP is not set")]));
    expect(dayWorkoutFieldProblems(ride(60, 72), { ftp: 200 })).toEqual(["steps[1]: Threshold HR, bike is not set, so a target on it cannot be used."]);
  });

  it("refuses a test, a free spin, belt and incline, an RPE-only step and a lap end", () => {
    const test = w({ v: 2, sport: "bike", name: "x", test: "20min", steps: [{ type: "work", end: { type: "time", seconds: 1200 }, target: { metric: "power", anchor: "ftp", low: 95, high: 105 } }] });
    expect(dayWorkoutFieldProblems(test, TH)).toContain("A day card cannot be a threshold test.");
    const free = w({ v: 2, sport: "bike", name: "x", steps: [{ type: "work", end: { type: "time", seconds: 3600 }, free: true }] });
    expect(dayWorkoutFieldProblems(free, TH).join(" ")).toContain("a free spin has no target");
    const belt = w({ v: 2, sport: "run", name: "x", steps: [{ type: "work", end: { type: "time", seconds: 3600 }, target: { metric: "hr", anchor: "lthr", zone: 2 }, belt: 9, incline: 1 }] });
    expect(dayWorkoutFieldProblems(belt, TH)).toEqual(["steps[0]: a day card sets no treadmill belt or incline."]);
    const rpe = w({ v: 2, sport: "run", name: "x", steps: [{ type: "work", end: { type: "time", seconds: 3600 }, target: { metric: "rpe", anchor: "absolute", low: 3, high: 4 } }] });
    expect(dayWorkoutFieldProblems(rpe, TH)).toEqual(["steps[0]: every step but rest needs a power, pace or heart rate target."]);
    const lap = w({ v: 2, sport: "run", name: "x", steps: [{ type: "work", end: { type: "lap" }, target: { metric: "hr", anchor: "lthr", zone: 2 } }] });
    expect(dayWorkoutFieldProblems(lap, TH)).toEqual(["steps[0]: a lap end has no planned time. End it on time or distance."]);
  });

  it("refuses a rest step with a target above zone 1, and keeps a plain or zone 1 rest", () => {
    const power = (zone: number) => ({ metric: "power", anchor: "ftp", zone });
    const steps = (restTarget?: object) => [
      { type: "work", end: { type: "time", seconds: 10 * MIN }, target: power(2) },
      { type: "rest", end: { type: "time", seconds: 50 * MIN }, ...(restTarget && { target: restTarget }) },
    ];
    const card = (restTarget?: object) => w({ v: 2, sport: "bike", name: "x", steps: steps(restTarget) });
    expect(dayWorkoutFieldProblems(card(power(5)), TH)).toEqual(["steps[1]: a rest step can have no target above zone 1. Use a recovery or work step."]);
    expect(dayWorkoutFieldProblems(card({ metric: "hr", anchor: "lthr", zone: 3 }), TH)).toEqual(["steps[1]: a rest step can have no target above zone 1. Use a recovery or work step."]);
    expect(dayWorkoutFieldProblems(card(power(1)), TH)).toEqual([]);
    expect(dayWorkoutFieldProblems(card(), TH)).toEqual([]);
  });
});

describe("notHarderProblems against an HR zone 2 run of 65 min", () => {
  it("passes a zone 2 ride of the same time", () => {
    expect(notHarderProblems([ride(60, 72)], PLAN, TH)).toEqual([]);
  });

  it("refuses a ride at 80% FTP", () => {
    expect(notHarderProblems([ride(75, 80)], PLAN, TH)).toContain("Work in zone 3 is harder than the plan, whose hardest work is zone 2.");
  });

  it("refuses HR zone 4", () => {
    const z4 = w({ v: 2, sport: "run", name: "x", steps: [{ type: "work", end: { type: "time", seconds: 30 * MIN }, target: { metric: "hr", anchor: "lthr", zone: 4 } }] });
    expect(notHarderProblems([z4], PLAN, TH)).toEqual(expect.arrayContaining(["Work in zone 4 is harder than the plan, whose hardest work is zone 2."]));
  });

  it("refuses RPE only and a free spin", () => {
    const rpe = w({ v: 2, sport: "run", name: "x", steps: [{ type: "work", end: { type: "time", seconds: 40 * MIN }, target: { metric: "rpe", anchor: "absolute", low: 3, high: 4 } }] });
    const free = w({ v: 2, sport: "bike", name: "x", steps: [{ type: "work", end: { type: "time", seconds: 40 * MIN }, free: true }] });
    for (const x of [rpe, free]) expect(notHarderProblems([x], PLAN, TH)).toContain("Every work step needs a power, pace or heart rate target on a stored threshold.");
  });

  it("refuses intervals, even in zone 2", () => {
    const reps = w({
      v: 2,
      sport: "bike",
      name: "x",
      steps: [{ type: "repeat", count: 5, steps: [{ type: "work", end: { type: "time", seconds: 6 * MIN }, target: { metric: "power", anchor: "ftp", low: 60, high: 70 } }, { type: "recovery", end: { type: "time", seconds: 2 * MIN }, target: { metric: "power", anchor: "ftp", low: 40, high: 50 } }] }],
    });
    expect(notHarderProblems([reps], PLAN, TH)).toEqual(["Intervals or zone 4 work make the day hard, and the plan is not."]);
  });

  it("refuses 90 min for 65 min, and more work time in the top zone", () => {
    const long = ride(60, 72, 70 * MIN);
    expect(notHarderProblems([long], PLAN, TH)).toEqual([
      "70 min of work in zone 2 is more than the 45 min of the plan.",
      "90 min is longer than the plan (65 min) plus 10%.",
    ]);
  });

  it("checks a second swap against the stricter reference: a readiness-swapped day cannot be made hard again", () => {
    const swapped: DayReference[] = [...PLAN, { name: "this day now", workouts: [easyWorkout("run", 40 * MIN)] }];
    // Zone 2 for 45 min (65 min in all) passes the template but not the 40 min easy day.
    expect(notHarderProblems([ride(60, 72)], swapped, TH)).toEqual([
      "45 min of work in zone 2 is more than the 40 min of this day now.",
      "65 min is longer than this day now (40 min) plus 10%.",
    ]);
    expect(notHarderProblems([ride(75, 85, 20 * MIN)], swapped, TH)).toEqual(
      expect.arrayContaining(["Work in zone 3 is harder than this day now, whose hardest work is zone 2."]),
    );
    expect(notHarderProblems([ride(60, 72, 20 * MIN)], swapped, TH)).toEqual([]);
  });

  it("counts the zone time of every step but rest: a recovery step in zone 4 is zone 4 work", () => {
    const power = (zone: number) => ({ metric: "power", anchor: "ftp", zone });
    const intervals = w({
      v: 2,
      sport: "bike",
      name: "4 × 5 min",
      steps: [
        {
          type: "repeat",
          count: 4,
          steps: [
            { type: "work", end: { type: "time", seconds: 5 * MIN }, target: power(4) },
            { type: "recovery", end: { type: "time", seconds: 5 * MIN }, target: power(1) },
          ],
        },
      ],
    });
    const sneaky = w({
      v: 2,
      sport: "bike",
      name: "x",
      steps: [
        { type: "work", end: { type: "time", seconds: 1 * MIN }, target: power(4) },
        { type: "recovery", end: { type: "time", seconds: 40 * MIN }, target: power(4) },
      ],
    });
    expect(notHarderProblems([sneaky], [{ name: "the plan", workouts: [intervals] }], TH)).toEqual(["41 min of work in zone 4 is more than the 20 min of the plan."]);
    // A recovery step above the plan's hardest zone is refused like work.
    const z3 = w({ v: 2, sport: "bike", name: "x", steps: [{ type: "work", end: { type: "time", seconds: 20 * MIN }, target: power(2) }, { type: "recovery", end: { type: "time", seconds: 20 * MIN }, target: power(3) }] });
    expect(notHarderProblems([z3], [{ name: "the plan", workouts: [ride(60, 72)] }], TH)).toEqual(["Work in zone 3 is harder than the plan, whose hardest work is zone 2."]);
    // A stored program's warm-up and cool-down with no target still pass (propose_change); only work needs one.
    const plain = w({
      v: 2,
      sport: "bike",
      name: "x",
      steps: [
        { type: "warmup", end: { type: "time", seconds: 10 * MIN } },
        { type: "work", end: { type: "time", seconds: 40 * MIN }, target: power(2) },
        { type: "cooldown", end: { type: "time", seconds: 10 * MIN } },
      ],
    });
    expect(notHarderProblems([plain], PLAN, TH)).toEqual([]);
    const noWork = w({ v: 2, sport: "bike", name: "x", steps: [{ type: "warmup", end: { type: "time", seconds: 40 * MIN } }] });
    expect(notHarderProblems([noWork], PLAN, TH)).toEqual(["Every work step needs a power, pace or heart rate target on a stored threshold."]);
  });

  it("refuses a reference with no steps, no planned time or no zones", () => {
    const lap = w({ v: 2, sport: "run", name: "x", steps: [{ type: "work", end: { type: "lap" }, target: { metric: "hr", anchor: "lthr", zone: 2 } }] });
    const rpe = w({ v: 2, sport: "run", name: "x", steps: [{ type: "work", end: { type: "time", seconds: 3600 }, target: { metric: "rpe", anchor: "absolute", low: 3, high: 4 } }] });
    expect(notHarderProblems([ride(60, 72)], [{ name: "the plan", workouts: [] }], TH)).toEqual(["the plan has no swim, bike or run steps to compare with. Only a swim, bike or run day can change here."]);
    expect(notHarderProblems([ride(60, 72)], [{ name: "the plan", workouts: [lap] }], TH)).toEqual(["the plan has no planned time, so a new workout cannot be checked against it."]);
    expect(notHarderProblems([ride(60, 72)], [{ name: "the plan", workouts: [rpe] }], TH)).toEqual(["the plan has no power, pace or heart rate targets to compare with."]);
  });
});

describe("the card", () => {
  it("names the workout from its steps and gives every number from the code", () => {
    const r = ride(60, 72, 45 * MIN, { note: "Spin easy" });
    expect(dayWorkoutName(r, TH)).toBe("Easy ride Z2");
    expect(dayCardSteps(r, TH)).toEqual([
      { lead: "10 min", text: "Warm-up · 90-108 W" },
      { lead: "45 min", text: "120-144 W · HR 130-143 · 80-90 rpm · “Spin easy”" },
      { lead: "10 min", text: "Cool-down · 80-100 W" },
    ]);
    expect(DAY_SCOPE).toBe("This day only. The program and other days stay.");
  });

  it("says which thresholds it used and the time against the plan", () => {
    expect(
      thresholdsUsedLine([
        { kind: "ftp", value: 200, measuredOn: "2026-11-01" },
        { kind: "lthr_bike", value: 160, measuredOn: "2026-11-02" },
      ]),
    ).toBe("From FTP 200 W (1 Nov) and Threshold HR, bike 160 bpm (2 Nov).");
    expect(dayTimeLine(65 * MIN, [{ name: "plan", seconds: 65 * MIN }, { name: "day", seconds: 40 * MIN }])).toBe("This card 65 min · the plan 65 min · this day now 40 min.");
  });

  it("knows when a threshold changed since the card", () => {
    expect(thresholdsChanged({ ftp: 200, lthr_bike: 160 }, TH)).toEqual([]);
    expect(thresholdsChanged({ ftp: 200, lthr_bike: 160 }, { ...TH, ftp: 210 })).toEqual(["ftp"]);
    expect(thresholdsChanged({ ftp: 200 }, { lthr_bike: 160 })).toEqual(["ftp"]);
  });
});

describe("rideCheck (D1)", () => {
  it("warns with the numbers when steady rides at the same HR are more than 10% over the card's power", () => {
    // Two long rides at 165 W with HR 132-138, in the card's HR zone 2 cap (130-143).
    const samples = [
      { seconds: 50 * MIN, watts: 165, hr: 132 },
      { seconds: 40 * MIN, watts: 165, hr: 138 },
    ];
    expect(rideCheck(ride(60, 72), samples, TH)).toEqual({
      label: "Check",
      text: "Your steady rides at HR 132 to 138 averaged 165 W. That is zone 3 by power and zone 2 by HR. The card keeps the lower target, 120 to 144 W. An FTP test settles it.",
    });
  });

  it("says nothing within 10%, for short steps, at another HR, or for a run", () => {
    expect(rideCheck(ride(60, 72), [{ seconds: 50 * MIN, watts: 155, hr: 135 }], TH)).toBeNull();
    expect(rideCheck(ride(60, 72), [{ seconds: 5 * MIN, watts: 190, hr: 135 }], TH)).toBeNull();
    expect(rideCheck(ride(60, 72), [{ seconds: 50 * MIN, watts: 190, hr: 155 }], TH)).toBeNull();
    expect(rideCheck(Z2_RUN, [{ seconds: 50 * MIN, watts: 190, hr: 135 }], TH)).toBeNull();
  });

  it("warns the other way when the power at that HR is low", () => {
    const out = rideCheck(ride(60, 72), [{ seconds: 60 * MIN, watts: 95, hr: 140 }], TH);
    expect(out?.text).toBe("Your steady rides at HR 140 averaged 95 W, below the card's 120 to 144 W. That is zone 1 by power and zone 2 by HR. Ride to the heart rate, the lower target. An FTP test settles it.");
  });
});
