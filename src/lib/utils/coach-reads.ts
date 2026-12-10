/**
 * What the read tools of the coach chat return (docs/plans/coach-gaps.md,
 * package 3), and the parts the MCP tools share with them. Pure.
 *
 * Every chat shaper builds its result from named fields only. No free text a
 * user wrote on a session, a set, an exercise or a step (`notes`, `note`, a
 * workout's description) is ever copied: those never go to Anthropic
 * (docs/privacy/data-inventory.md). A new field is added here by name.
 */

import type { ThresholdKind } from "@/db/schema";
import type { CheckPart, SessionCheckView } from "@/lib/session-check";
import type { TrainingLoad } from "@/lib/training-load";
import type { OverviewData } from "@/lib/garmin/queries";
import { paceSeconds, paceText } from "@/lib/utils/run-numbers";
import { sessionVerdict } from "@/lib/utils/session-check";
import { workoutPlannedLoad } from "@/lib/utils/step-results";
import { THRESHOLD_LABEL, THRESHOLD_MEASURE, formatThreshold, isCount, isStale, minSec, weeksSince } from "@/lib/utils/thresholds";
import { DEFAULT_UNITS, type Units } from "@/lib/utils/units";
import {
  cadenceUnit,
  describeWorkout,
  estimateWorkout,
  resolveStepTarget,
  resolveTarget,
  type ThresholdValues,
  type Workout,
  type WorkoutSport,
  type WorkoutStep,
} from "@/lib/utils/workout-steps";

const r1 = (n: number | null | undefined) => (typeof n === "number" ? Math.round(n * 10) / 10 : null);

// ── Thresholds ───────────────────────────────────────────────────────────────

/** A threshold value as a model reads it: metric with its unit, plus the pace. Shared with MCP get_athlete_profile. */
export function thresholdValueOut(kind: ThresholdKind, value: number) {
  const m = THRESHOLD_MEASURE[kind];
  return {
    value: Math.round(value * 1000) / 1000,
    unit: m === "watts" ? "W" : isCount(m) ? m : "m/s",
    ...(m === "runPace" ? { paceSecondsPerKm: paceSeconds(1000 / value), pace: paceText(1000 / value) } : {}),
    ...(m === "swimPace" ? { paceSecondsPer100m: Math.round(100 / value), pace: `${minSec(100 / value)} /100m` } : {}),
  };
}

/** A stored threshold row: the fields the chat reads, whatever else the row holds. */
export type ThresholdIn = { kind: ThresholdKind; value: number; measuredOn: string; source: string };

/** The current thresholds for the chat: value, source, date, age and the stale flag. Kinds with no value are listed as missing. */
export function chatThresholds(current: Partial<Record<ThresholdKind, ThresholdIn>>, today: string) {
  const kinds = Object.keys(THRESHOLD_MEASURE) as ThresholdKind[];
  return {
    thresholds: kinds.flatMap((k) => {
      const t = current[k];
      if (!t) return [];
      return [{ kind: k, ...thresholdValueOut(k, t.value), measuredOn: t.measuredOn, source: t.source, ageWeeks: weeksSince(t.measuredOn, today), stale: isStale(t.measuredOn, today, k) }];
    }),
    missing: kinds.filter((k) => !current[k]),
  };
}

/** One line per threshold a card or answer rests on: "FTP 250 W, 2026-11-01, test". */
export function thresholdLines(current: Partial<Record<ThresholdKind, ThresholdIn>>, kinds: ThresholdKind[], today: string, units: Units = DEFAULT_UNITS): string[] {
  return [...new Set(kinds)].map((k) => {
    const t = current[k];
    if (!t) return `${THRESHOLD_LABEL[k]} not set`;
    return `${THRESHOLD_LABEL[k]} ${formatThreshold(k, t.value, units)}, ${t.measuredOn}, ${t.source}${isStale(t.measuredOn, today, k) ? ", stale" : ""}`;
  });
}

/** The threshold kinds a workout's targets read: main, cap, outdoor and ramp. */
export function workoutAnchorKinds(w: Workout): ThresholdKind[] {
  const out = new Set<ThresholdKind>();
  const steps = w.steps.flatMap((n) => (n.type === "repeat" ? n.steps : [n]));
  for (const s of steps) {
    for (const t of [s.target, s.target2, s.outdoor]) {
      if (!t) continue;
      const k = resolveTarget(t, w.sport, {}).missing;
      if (k) out.add(k);
    }
    if (s.ramp?.anchor === "ftp") out.add("ftp");
  }
  return [...out];
}

// ── A program ────────────────────────────────────────────────────────────────

/** One step with every target in the user's numbers. */
function stepOut(s: WorkoutStep, sport: WorkoutSport, th: ThresholdValues, units: Units) {
  const one: Workout = { v: 2, sport, name: "step", steps: [s] };
  return {
    type: s.type,
    plan: describeWorkout(one, units),
    ...(s.target || s.ramp ? { target: resolveStepTarget(s, sport, th, units)?.text } : {}),
    ...(s.target2 && { cap: resolveTarget(s.target2, sport, th, units).text }),
    ...(s.outdoor && { outdoor: resolveTarget(s.outdoor, sport, th, units).text }),
    ...(s.cadence && { cadence: `${s.cadence.low}-${s.cadence.high} ${cadenceUnit(sport)}` }),
    ...(s.free && { free: true }),
    ...(s.stroke && { stroke: s.stroke }),
    ...(s.equipment?.length && { equipment: s.equipment }),
    ...(s.sendOffSeconds !== undefined && { sendOffSeconds: s.sendOffSeconds }),
    ...(s.belt !== undefined && { beltKmh: s.belt }),
    ...(s.incline !== undefined && { inclinePercent: s.incline }),
  };
}

/** A structured workout for the chat: its steps resolved, the estimate and the planned load. No description, no step notes. */
export function chatWorkout(w: Workout, th: ThresholdValues, units: Units = DEFAULT_UNITS) {
  const est = estimateWorkout(w, th);
  const load = workoutPlannedLoad(w, th);
  return {
    sport: w.sport,
    ...(w.test && { test: w.test }),
    ...(w.poolLengthM !== undefined && { poolLengthM: w.poolLengthM }),
    minutes: est.durationComplete ? Math.round(est.durationSeconds / 60) : null,
    km: est.distanceComplete && est.distanceMeters > 0 ? r1(est.distanceMeters / 1000) : null,
    plannedLoad: { value: Math.round(load.load), partial: load.partial },
    // Every target, cap and outdoor included: resolveWorkout names only the main ones.
    missingThresholds: workoutAnchorKinds(w).filter((k) => th[k] === undefined),
    steps: w.steps.map((n) => (n.type === "repeat" ? { repeat: n.count, steps: n.steps.map((s) => stepOut(s, w.sport, th, units)) } : stepOut(n, w.sport, th, units))),
  };
}

/** A resolved workout as data lines for a propose tool's answer: one line per step or repeat, numbers from the code. */
export function workoutLines(w: ReturnType<typeof chatWorkout>): string[] {
  const line = (s: ReturnType<typeof stepOut>) => [s.plan, s.target, s.cap && `cap ${s.cap}`, s.cadence].filter(Boolean).join(" · ");
  return w.steps.map((n) => ("repeat" in n ? `${n.repeat} × (${n.steps.map(line).join(", ")})` : line(n)));
}

/** A planned set as read from the database: the fields the chat reads. */
type ProgramSetIn = {
  setNumber: number;
  setType: string;
  stepKind: string | null;
  targetReps: number | null;
  repRangeMin: number | null;
  repRangeMax: number | null;
  targetRir: number | null;
  weightKg: string | null;
  restTimeSeconds: number;
  durationSeconds: number | null;
  distanceMeters: number | null;
};

/** An exercise slot as read from the database: the fields the chat reads. */
type ProgramExerciseIn = {
  id: number;
  exercise: { name: string; discipline: string | null };
  progressionAdvance: string;
  progressionRequiredHits: number | null;
  overloadIncrementKg: string | null;
  programSets: ProgramSetIn[];
};

/** A program as read from the database (`programDetail`, live rows only): the fields the chat reads, whatever else the rows hold. */
export type ProgramIn = {
  id: number;
  name: string;
  version: number;
  forPlannedSessionId: number | null;
  programExercises: ProgramExerciseIn[];
};

/**
 * A program for the chat, with its version: each strength exercise's sets and
 * progression settings, each structured exercise as its resolved steps
 * (`workouts`, by program exercise id, from `programWorkouts`).
 */
export function chatProgram(p: ProgramIn, workouts: ReadonlyMap<number, Workout>, th: ThresholdValues, units: Units = DEFAULT_UNITS) {
  return {
    programId: p.id,
    name: p.name,
    version: p.version,
    ...(p.forPlannedSessionId !== null && { oneDayCopyOfSession: p.forPlannedSessionId }),
    exercises: p.programExercises.map((pe) => {
      const w = workouts.get(pe.id);
      if (w) return { programExerciseId: pe.id, exercise: pe.exercise.name, workout: chatWorkout(w, th, units) };
      return {
        programExerciseId: pe.id,
        exercise: pe.exercise.name,
        ...(pe.exercise.discipline && { sport: pe.exercise.discipline }),
        progression: { advance: pe.progressionAdvance, requiredHits: pe.progressionRequiredHits, incrementKg: pe.overloadIncrementKg === null ? null : Number(pe.overloadIncrementKg) },
        sets: pe.programSets
          .filter((s) => s.stepKind === null)
          .map((s) => ({
            setNumber: s.setNumber,
            setType: s.setType,
            targetReps: s.targetReps,
            repRange: s.repRangeMin !== null && s.repRangeMax !== null ? `${s.repRangeMin}-${s.repRangeMax}` : null,
            targetRir: s.targetRir,
            weightKg: s.weightKg === null ? null : Number(s.weightKg),
            restSeconds: s.restTimeSeconds,
            durationSeconds: s.durationSeconds,
            distanceMeters: s.distanceMeters,
          })),
      };
    }),
  };
}

// ── Strength history ─────────────────────────────────────────────────────────

/** One logged set as read from the database: the fields the chat reads. */
export type HistorySetIn = {
  setNumber: number | null;
  setType: string | null;
  reps: number | null;
  weightKg: number;
  durationSeconds: number | null;
  distanceMeters: number | null;
  rir: number | null;
  rpe: number | null;
  isFailed: boolean | null;
};
export type ExerciseHistoryIn = { candidates: string[] } | { exercise: string; sessions: { date: string; sets: HistorySetIn[] }[] };

/** One exercise's logged sessions for the chat, newest first. */
export function chatExerciseHistory(h: ExerciseHistoryIn) {
  if ("candidates" in h) return { candidates: h.candidates };
  return {
    exercise: h.exercise,
    sessions: h.sessions.map((s) => ({
      date: s.date,
      sets: s.sets.map((x) => ({
        setNumber: x.setNumber,
        setType: x.setType,
        reps: x.reps,
        weightKg: x.weightKg,
        rir: x.rir,
        rpe: x.rpe,
        failed: x.isFailed || null,
        durationSeconds: x.durationSeconds,
        distanceMeters: x.distanceMeters,
      })),
    })),
  };
}

// ── The step check ───────────────────────────────────────────────────────────

function partOut(p: CheckPart) {
  return {
    sport: p.sport,
    name: p.name,
    numbersFrom: p.match.kind,
    ...(p.test && { thresholdTest: true }),
    ...(p.match.kind === "garmin" && { garminActivity: p.match.name, splitBy: p.match.split }),
    verdict: sessionVerdict(p.steps).map((v) => ({ metric: v.metric, mark: v.mark, counts: v.counts, actual: r1(v.actual), planned: v.planned })),
    steps: p.steps.map((s) => ({
      title: s.title,
      type: s.type,
      status: s.status,
      time: { value: s.time.value, plan: s.time.plan, mark: s.time.mark },
      rows: s.rows.map((r) => ({ metric: r.metric, value: r.value, plan: r.plan, mark: r.mark })),
    })),
  };
}

/** A done session's step check for the chat: each ride or run, its verdict per metric and its steps. */
export function chatSessionCheck(v: SessionCheckView) {
  return { title: v.title, parts: v.parts.map(partOut) };
}

// ── Garmin ───────────────────────────────────────────────────────────────────

/** One Garmin activity for the chat: what get_garmin_activity gives (laps with power), without the fuel log and its notes. */
export function chatGarminActivity<T extends { fuel: unknown }>(d: T): Omit<T, "fuel"> {
  return Object.fromEntries(Object.entries(d).filter(([k]) => k !== "fuel")) as Omit<T, "fuel">;
}

// ── Training load ────────────────────────────────────────────────────────────

/** Load, fitness, fatigue and form per day and track, rounded. Shared with MCP get_training_load. */
export function trainingLoadOut(t: TrainingLoad) {
  return {
    source: t.source,
    days: t.days.map((d) => ({
      date: d.date,
      calibrating: d.calibrating,
      ...Object.fromEntries(Object.entries(d.tracks).map(([k, p]) => [k, { load: r1(p.load), ctl: r1(p.ctl), atl: r1(p.atl), tsb: r1(p.tsb) }])),
    })),
    ramp: r1(t.ramp),
    rampBand: t.rampBand,
    noLoad: t.noLoad,
    methods: t.methods,
  };
}

// ── Readiness ────────────────────────────────────────────────────────────────

/** Today's readiness, body signals and form from the Garmin overview. Shared with MCP get_garmin_status. */
export function garminStatusParts(o: Pick<OverviewData, "date" | "readiness" | "body" | "pmc">) {
  const last = o.pmc.dates.length - 1;
  return {
    date: o.date,
    readiness: o.readiness ? { score: o.readiness.score, band: o.readiness.band, contributors: o.readiness.contributors } : null,
    body: Object.fromEntries(Object.entries(o.body).map(([k, s]) => [k, { value: r1(s.value), date: s.date, normal: s.normal?.map((v) => r1(v)) ?? null, state: s.state }])),
    fitness: last >= 0 ? { fitness: r1(o.pmc.ctl[last]), fatigue: r1(o.pmc.atl[last]), form: r1(o.pmc.tsb[last]), calibrating: o.pmc.calibrating } : null,
  };
}

/** The body signals the chat reads: the ones readiness rests on. Never body weight or body composition. */
export const CHAT_BODY_SIGNALS = ["sleep", "sleepScore", "hrv", "restingHr", "bodyBattery"] as const;

/** Readiness for the chat: Garmin's score and its contributors, the body signals it rests on, and today's form. */
export function chatReadiness(s: ReturnType<typeof garminStatusParts>) {
  return {
    date: s.date,
    readiness: s.readiness,
    body: Object.fromEntries(CHAT_BODY_SIGNALS.flatMap((k) => (s.body[k] ? [[k, s.body[k]]] : []))),
    form: s.fitness,
  };
}
