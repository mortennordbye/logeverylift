import type { SessionCheckView } from "@/lib/session-check";
import type { TrainingLoad } from "@/lib/training-load";
import {
  CHAT_BODY_SIGNALS,
  chatExerciseHistory,
  chatGarminActivity,
  chatProgram,
  chatReadiness,
  chatSessionCheck,
  chatThresholds,
  chatWorkout,
  garminStatusParts,
  thresholdLines,
  trainingLoadOut,
  workoutAnchorKinds,
  workoutLines,
  type ProgramIn,
} from "@/lib/utils/coach-reads";
import { checkSteps } from "@/lib/utils/session-check";
import { buildRidePlan } from "@/lib/utils/ride-timeline";
import { parseWorkout, type Workout } from "@/lib/utils/workout-steps";
import { describe, expect, it } from "vitest";

/**
 * What the coach chat's read tools return (docs/plans/coach-gaps.md, package
 * 3). Safety test: no new chat read returns `notes` or `note`, whatever the
 * rows it reads hold. Made-up values only.
 */

const SECRET = "PRIVATE-NOTE-TEXT";

/** Every key at any depth of a JSON value. */
function keysDeep(v: unknown): string[] {
  if (Array.isArray(v)) return v.flatMap(keysDeep);
  if (v && typeof v === "object") return Object.entries(v).flatMap(([k, x]) => [k, ...keysDeep(x)]);
  return [];
}

/** The safety rule: no notes key and no note text anywhere in what the model gets. */
function expectNoNotes(out: unknown) {
  const keys = keysDeep(out);
  expect(keys).not.toContain("notes");
  expect(keys).not.toContain("note");
  expect(keys).not.toContain("description");
  expect(JSON.stringify(out)).not.toContain(SECRET);
}

const RIDE = parseWorkout({
  v: 2,
  sport: "bike",
  name: "Tempo",
  description: SECRET,
  steps: [
    { type: "warmup", end: { type: "time", seconds: 600 }, ramp: { anchor: "ftp", from: 50, to: 70 }, note: SECRET },
    {
      type: "repeat",
      count: 2,
      steps: [
        { type: "work", end: { type: "time", seconds: 600 }, target: { metric: "power", anchor: "ftp", low: 80, high: 90 }, target2: { metric: "hr", anchor: "lthr", low: 70, high: 95 }, cadence: { low: 85, high: 95 }, note: SECRET },
        { type: "recovery", end: { type: "time", seconds: 300 }, target: { metric: "power", anchor: "ftp", zone: 1 } },
      ],
    },
    { type: "cooldown", end: { type: "time", seconds: 300 }, free: true },
  ],
});
if (!RIDE.ok) throw new Error(JSON.stringify(RIDE.errors));
const ride: Workout = RIDE.workout;

const TH = { ftp: 200, lthr_bike: 160 };

describe("chatThresholds", () => {
  const rows = {
    ftp: { kind: "ftp" as const, value: 200, measuredOn: "2026-11-20", source: "test", notes: SECRET, testData: { note: SECRET } },
    lthr_run: { kind: "lthr_run" as const, value: 170, measuredOn: "2026-09-01", source: "garmin", notes: SECRET },
  };

  it("gives value, unit, date, source, age and the stale flag, and lists the kinds with no value", () => {
    const out = chatThresholds(rows, "2026-12-10");
    expect(out.thresholds).toEqual([
      { kind: "ftp", value: 200, unit: "W", measuredOn: "2026-11-20", source: "test", ageWeeks: 2, stale: false },
      { kind: "lthr_run", value: 170, unit: "bpm", measuredOn: "2026-09-01", source: "garmin", ageWeeks: 14, stale: true },
    ]);
    expect(out.missing).toContain("lthr_bike");
    expectNoNotes(out);
  });

  it("writes one data line per threshold used, with its date and source", () => {
    expect(thresholdLines(rows, ["ftp", "lthr_bike", "ftp"], "2026-12-10")).toEqual(["FTP 200 W, 2026-11-20, test", "Threshold HR, bike not set"]);
    expect(thresholdLines(rows, ["lthr_run"], "2026-12-10")).toEqual(["Threshold HR, run 170 bpm, 2026-09-01, garmin, stale"]);
  });
});

describe("chatWorkout", () => {
  it("resolves every target from the thresholds: main, ramp, HR cap and cadence", () => {
    const w = chatWorkout(ride, TH);
    expect(w.minutes).toBe(45);
    expect(w.missingThresholds).toEqual([]);
    expect(w.steps[0]).toMatchObject({ type: "warmup", target: "100 to 140 W" });
    expect(w.steps[1]).toMatchObject({ repeat: 2 });
    expect((w.steps[1] as { steps: unknown[] }).steps[0]).toMatchObject({ type: "work", target: "160-180 W", cap: "112-152 bpm", cadence: "85-95 rpm" });
    expect(w.steps[2]).toMatchObject({ type: "cooldown", free: true });
    expect(workoutLines(w)).toEqual([
      "10 min warm-up ramp 50 to 70% FTP · 100 to 140 W",
      "2 × (10 min 80-90% FTP · 160-180 W · cap 112-152 bpm · 85-95 rpm, 5 min easy Z1 power · up to 108 W)",
      "5 min cool-down free",
    ]);
    expectNoNotes(w);
  });

  it("names a threshold the workout needs but the athlete has not set", () => {
    expect(chatWorkout(ride, { ftp: 200 }).missingThresholds).toEqual(["lthr_bike"]);
    expect(workoutAnchorKinds(ride).sort()).toEqual(["ftp", "lthr_bike"]);
  });
});

describe("chatProgram", () => {
  const program: ProgramIn & { notes: string } = {
    id: 7,
    name: "Strength and tempo",
    version: 3,
    forPlannedSessionId: null,
    notes: SECRET,
    programExercises: [
      {
        id: 70,
        exercise: { name: "Squat", discipline: null },
        progressionAdvance: "load",
        progressionRequiredHits: 2,
        overloadIncrementKg: "2.50",
        ...{ notes: SECRET },
        programSets: [
          { setNumber: 1, setType: "warmup", stepKind: null, targetReps: 5, repRangeMin: null, repRangeMax: null, targetRir: null, weightKg: "40.00", restTimeSeconds: 60, durationSeconds: null, distanceMeters: null, ...{ note: SECRET } },
          { setNumber: 2, setType: "working", stepKind: null, targetReps: null, repRangeMin: 5, repRangeMax: 8, targetRir: 2, weightKg: "80.00", restTimeSeconds: 180, durationSeconds: null, distanceMeters: null, ...{ note: SECRET } },
        ],
      },
      {
        id: 71,
        exercise: { name: "Bike", discipline: "bike" },
        progressionAdvance: "manual",
        progressionRequiredHits: null,
        overloadIncrementKg: null,
        ...{ notes: SECRET },
        programSets: [{ setNumber: 1, setType: "working", stepKind: "work", targetReps: null, repRangeMin: null, repRangeMax: null, targetRir: null, weightKg: null, restTimeSeconds: 0, durationSeconds: 600, distanceMeters: null, ...{ note: SECRET } }],
      },
    ],
  };

  it("gives the version, the strength sets and settings, and the workout's resolved steps", () => {
    const out = chatProgram(program, new Map([[71, ride]]), TH);
    expect(out).toMatchObject({ programId: 7, name: "Strength and tempo", version: 3 });
    expect(out.exercises[0]).toEqual({
      programExerciseId: 70,
      exercise: "Squat",
      progression: { advance: "load", requiredHits: 2, incrementKg: 2.5 },
      sets: [
        { setNumber: 1, setType: "warmup", targetReps: 5, repRange: null, targetRir: null, weightKg: 40, restSeconds: 60, durationSeconds: null, distanceMeters: null },
        { setNumber: 2, setType: "working", targetReps: null, repRange: "5-8", targetRir: 2, weightKg: 80, restSeconds: 180, durationSeconds: null, distanceMeters: null },
      ],
    });
    expect(out.exercises[1]).toMatchObject({ programExerciseId: 71, exercise: "Bike", workout: { sport: "bike", minutes: 45 } });
    expectNoNotes(out);
  });

  it("marks a hidden one-day copy with its session", () => {
    expect(chatProgram({ ...program, forPlannedSessionId: 12 }, new Map(), TH).oneDayCopyOfSession).toBe(12);
  });
});

describe("chatExerciseHistory", () => {
  it("keeps the sets and drops every note, even from a read that holds them", () => {
    const read = {
      exercise: "Squat",
      note: SECRET,
      sessions: [
        {
          date: "2026-12-01",
          notes: SECRET,
          sets: [{ setNumber: 2, setType: "working", reps: 5, weightKg: 80, durationSeconds: null, distanceMeters: null, heartRateZone: null, rir: 2, rpe: null, isFailed: false, notes: SECRET }],
        },
      ],
    };
    const out = chatExerciseHistory(read);
    expect(out).toEqual({
      exercise: "Squat",
      sessions: [{ date: "2026-12-01", sets: [{ setNumber: 2, setType: "working", reps: 5, weightKg: 80, rir: 2, rpe: null, failed: null, durationSeconds: null, distanceMeters: null }] }],
    });
    expectNoNotes(out);
    expect(chatExerciseHistory({ candidates: ["Squat", "Front squat"] })).toEqual({ candidates: ["Squat", "Front squat"] });
  });
});

describe("chatSessionCheck", () => {
  it("gives the verdict per metric and each step against its target, without the steps' notes", () => {
    const plan = buildRidePlan(ride, [1, 2, 3, 4, 5, 6], TH, "indoor");
    const work = plan.steps.findIndex((s) => s.step.type === "work");
    const log = { status: "done" as const, durationSeconds: 600, targetOffsetW: null, extendedSeconds: null, avgPower: 195, avgHr: 140, maxHr: 150, avgCadence: 90, avgSpeed: null, distanceMeters: null, climbM: null, rpe: null, sources: {} };
    const steps = checkSteps(plan, { [plan.steps[work].programSetId]: log });
    const view: SessionCheckView = { title: "Tempo · Mon 7 Dec", parts: [{ key: "ride-1", sport: "bike", name: "Tempo", match: { kind: "app" }, steps, test: false, thresholds: TH }] };
    const out = chatSessionCheck(view);
    expect(out.parts[0].verdict.find((v) => v.metric === "power")).toMatchObject({ mark: "over", counts: { over: 1 } });
    expect(out.parts[0].steps[work]).toMatchObject({ type: "work", rows: [{ metric: "power", value: "195 W", plan: "160-180", mark: "over" }, expect.anything(), expect.anything()] });
    expectNoNotes(out);
  });
});

describe("chatGarminActivity", () => {
  it("keeps the laps with power and drops the fuel log with its notes", () => {
    const out = chatGarminActivity({ id: 1, laps: [{ n: 1, avgPower: 180 }], fuel: { carbsG: 60, notes: SECRET } });
    expect(out).toEqual({ id: 1, laps: [{ n: 1, avgPower: 180 }] });
    expectNoNotes(out);
  });
});

describe("chatReadiness and trainingLoadOut", () => {
  it("sends the body signals readiness rests on, never body weight or body composition", () => {
    const signal = (value: number) => ({ value, date: "2026-12-10", normal: [1, 2], state: "normal" });
    const body = Object.fromEntries(["sleep", "sleepScore", "hrv", "restingHr", "bodyBattery", "weight", "bodyFat", "muscleMass", "spo2"].map((k) => [k, signal(50)]));
    const parts = garminStatusParts({ date: "2026-12-10", readiness: null, body, pmc: { dates: ["2026-12-10"], ctl: [50], atl: [60], tsb: [-10], calibrating: false } } as never);
    const out = chatReadiness(parts);
    expect(Object.keys(out.body)).toEqual([...CHAT_BODY_SIGNALS]);
    expect(out.form).toEqual({ fitness: 50, fatigue: 60, form: -10, calibrating: false });
  });

  it("rounds load per day and track", () => {
    const point = { load: 40.04, ctl: 50.06, atl: 60, tsb: -9.94 };
    const t: TrainingLoad = { source: "app", days: [{ date: "2026-12-10", calibrating: false, tracks: { total: point } as never }], ramp: 3.33, rampBand: null, noLoad: [], methods: {} };
    expect(trainingLoadOut(t)).toMatchObject({ days: [{ date: "2026-12-10", total: { load: 40, ctl: 50.1, atl: 60, tsb: -9.9 } }], ramp: 3.3 });
  });
});
