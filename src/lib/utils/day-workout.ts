/**
 * The one-day workout card's guards (docs/plans/coach-gaps.md, package 4a).
 * Pure: the server part is src/lib/coach/day-workout.ts.
 *
 * A day card puts a workout the coach chat built on one dated session, for
 * that day only. These rules keep it safe: every target rests on a stored
 * threshold, the workout is not harder and not longer than the plan, and the
 * card's numbers come from the code. "Not harder" compares zones, not load:
 * the planned load gives a heart rate step a default intensity, so an easy
 * heart rate run and a tempo ride can carry the same load.
 */

import type { ThresholdKind } from "@/db/schema";
import { dateLabel } from "@/lib/utils/date-label";
import { THRESHOLD_LABEL, formatThreshold } from "@/lib/utils/thresholds";
import { DEFAULT_UNITS, type Units } from "@/lib/utils/units";
import {
  cadenceUnit,
  isHardWorkout,
  mainTarget,
  paceTargetSpeed,
  resolveStepTarget,
  resolveTarget,
  stepEndText,
  stepZone,
  zoneOfPercent,
  type ThresholdValues,
  type Workout,
  type WorkoutSport,
  type WorkoutStep,
  type WorkoutTarget,
} from "@/lib/utils/workout-steps";

/** A day card may be this much longer than the plan (the template, and what the day runs now). */
export const DAY_TIME_SLACK = 0.1;

/** The ride check (D1): steady work steps of this many seconds or more, from the last rides indoors in these days. */
export const RIDE_CHECK = { minSeconds: 600, rides: 3, days: 42, gap: 0.1 } as const;

/** The scope line of every day card. */
export const DAY_SCOPE = "This day only. The program and other days stay.";

type Placed = { step: WorkoutStep; rounds: number; path: string };

/** Every step with how many times it runs and its path ("steps[1].steps[0]", as parseWorkout names it). */
function placed(w: Workout): Placed[] {
  return w.steps.flatMap((n, i) =>
    n.type === "repeat" ? n.steps.map((s, j) => ({ step: s, rounds: n.count, path: `steps[${i}].steps[${j}]` })) : [{ step: n, rounds: 1, path: `steps[${i}]` }],
  );
}

/** One round of a step in seconds: its time, its send-off, or its distance at its pace target. Null when unknown. */
function stepSeconds(s: WorkoutStep, sport: WorkoutSport, th: ThresholdValues): number | null {
  if (s.end.type === "time") return s.end.seconds;
  if (s.end.type === "lap") return null;
  if (s.sendOffSeconds !== undefined) return s.sendOffSeconds;
  const speed = paceTargetSpeed(s.target, sport, th);
  return speed ? s.end.meters / speed : null;
}

const INTENSITY = new Set(["power", "hr", "pace"]);
const targetsOf = (s: WorkoutStep): WorkoutTarget[] => [mainTarget(s), s.target2, s.outdoor].filter((t): t is WorkoutTarget => !!t);

// ── Fields ───────────────────────────────────────────────────────────────────

/**
 * What a day card's workout may not hold. Every power, heart rate and pace
 * target (main, cap, outdoor, ramp) rests on a threshold anchor with a stored
 * value; cadence and RPE stay absolute. Every step but rest has a power, pace
 * or heart rate target and a time or distance. No threshold test, free spin,
 * belt or incline. Empty when it may.
 */
export function dayWorkoutFieldProblems(w: Workout, th: ThresholdValues): string[] {
  const out: string[] = [];
  if (w.test) out.push("A day card cannot be a threshold test.");
  for (const { step: s, path } of placed(w)) {
    if (s.free) out.push(`${path}: a free spin has no target. Give it a power or heart rate target.`);
    if (s.belt !== undefined || s.incline !== undefined) out.push(`${path}: a day card sets no treadmill belt or incline.`);
    if (s.end.type === "lap") out.push(`${path}: a lap end has no planned time. End it on time or distance.`);
    for (const t of targetsOf(s)) {
      if (!INTENSITY.has(t.metric)) continue;
      if (t.anchor === "absolute") {
        out.push(`${path}: fixed ${t.metric === "power" ? "watts" : t.metric === "hr" ? "bpm" : "paces"} are not allowed. Use a threshold anchor (ftp, lthr, max_hr, threshold_pace, css).`);
        continue;
      }
      const missing = resolveTarget(t, w.sport, th).missing;
      if (missing) out.push(`${path}: ${THRESHOLD_LABEL[missing]} is not set, so a target on it cannot be used.`);
    }
    if (s.type !== "rest" && !targetsOf(s).some((t) => INTENSITY.has(t.metric))) {
      out.push(`${path}: every step but rest needs a power, pace or heart rate target.`);
    }
  }
  return [...new Set(out)];
}

// ── Not harder ───────────────────────────────────────────────────────────────

/** What "not harder" reads of one or more workouts. */
export type WorkoutProfile = {
  /** Total seconds; null when a step has no time. */
  seconds: number | null;
  /** The hardest zone of the work steps (of every step when none is work); null when none has a zone. */
  topWork: number | null;
  /** The hardest zone of any step. */
  topAll: number | null;
  /** Seconds of work per zone. */
  workSeconds: ReadonlyMap<number, number>;
  /** Work steps with no power, pace or heart rate zone. */
  unzonedWork: number;
  /** Intervals or zone 4 work (isHardWorkout). */
  hard: boolean;
};

export function workoutProfile(ws: Workout[], th: ThresholdValues): WorkoutProfile {
  const steps = ws.flatMap((w) => placed(w).map((p) => ({ ...p, sport: w.sport })));
  const anyWork = steps.some((p) => p.step.type === "work");
  let seconds: number | null = 0;
  let topWork: number | null = null;
  let topAll: number | null = null;
  let unzonedWork = 0;
  const workSeconds = new Map<number, number>();
  for (const p of steps) {
    const sec = stepSeconds(p.step, p.sport, th);
    seconds = seconds === null || sec === null ? null : seconds + sec * p.rounds;
    if (p.step.type === "rest") continue;
    const zone = stepZone(p.step, p.sport, th);
    const work = anyWork ? p.step.type === "work" : true;
    if (zone !== null) topAll = Math.max(topAll ?? 0, zone);
    if (!work) continue;
    if (zone === null) {
      unzonedWork++;
      continue;
    }
    topWork = Math.max(topWork ?? 0, zone);
    workSeconds.set(zone, (workSeconds.get(zone) ?? 0) + (sec ?? 0) * p.rounds);
  }
  return { seconds: seconds === null ? null : Math.round(seconds), topWork, topAll, workSeconds, unzonedWork, hard: ws.some((w) => isHardWorkout(w, th)) };
}

/** A plan a day card is checked against: the template program, or what the day runs now. */
export type DayReference = { name: string; workouts: Workout[] };

const minutes = (s: number) => Math.round(s / 60);

/**
 * Why a new workout for a day is harder or longer than the plan (D2). It is
 * checked against every reference, so the stricter one holds: swaps cannot
 * stack, and an easy day (a readiness swap) stays easy. Per reference: no
 * work step in a zone above its hardest work zone, no other step above its
 * hardest step, no more work time in that top zone, no intervals or zone 4
 * work when it has none, and at most its time plus DAY_TIME_SLACK. A
 * reference with no steps, no planned time or no zones refuses. Empty when
 * the workout may go on the day.
 */
export function notHarderProblems(candidate: Workout[], refs: DayReference[], th: ThresholdValues): string[] {
  const out: string[] = [];
  const c = workoutProfile(candidate, th);
  if (c.seconds === null) out.push("Every step needs a time: a time end, or a distance with a pace target.");
  if (c.unzonedWork > 0) out.push("Every work step needs a power, pace or heart rate target on a stored threshold.");
  for (const ref of refs) {
    if (!ref.workouts.length) {
      out.push(`${ref.name} has no swim, bike or run steps to compare with. Only a swim, bike or run day can change here.`);
      continue;
    }
    const p = workoutProfile(ref.workouts, th);
    if (p.seconds === null) {
      out.push(`${ref.name} has no planned time, so a new workout cannot be checked against it.`);
      continue;
    }
    if (p.topWork === null) {
      out.push(`${ref.name} has no power, pace or heart rate targets to compare with.`);
      continue;
    }
    if (c.topWork !== null && c.topWork > p.topWork) out.push(`Work in zone ${c.topWork} is harder than ${ref.name}, whose hardest work is zone ${p.topWork}.`);
    else if (c.topAll !== null && p.topAll !== null && c.topAll > p.topAll) out.push(`A step in zone ${c.topAll} is harder than any step of ${ref.name} (zone ${p.topAll} at most).`);
    const mine = c.workSeconds.get(p.topWork) ?? 0;
    const theirs = p.workSeconds.get(p.topWork) ?? 0;
    if (mine > theirs + 30) out.push(`${minutes(mine)} min of work in zone ${p.topWork} is more than the ${minutes(theirs)} min of ${ref.name}.`);
    if (c.hard && !p.hard) out.push(`Intervals or zone 4 work make the day hard, and ${ref.name} is not.`);
    const max = p.seconds * (1 + DAY_TIME_SLACK);
    if (c.seconds !== null && c.seconds > max) out.push(`${minutes(c.seconds)} min is longer than ${ref.name} (${minutes(p.seconds)} min) plus ${Math.round(DAY_TIME_SLACK * 100)}%.`);
  }
  return [...new Set(out)];
}

// ── The card ─────────────────────────────────────────────────────────────────

const SPORT_NOUN: Record<WorkoutSport, string> = { swim: "swim", bike: "ride", run: "run" };
const ZONE_WORD = ["Recovery", "Easy", "Tempo", "Threshold", "Hard"];

/**
 * The name of a day card's workout and session, built from its steps, never
 * from the model's words: "Easy ride Z2".
 */
export function dayWorkoutName(w: Workout, th: ThresholdValues): string {
  const z = workoutProfile([w], th).topWork ?? 1;
  return `${ZONE_WORD[z - 1]} ${SPORT_NOUN[w.sport]} Z${z}`;
}

const STEP_WORD: Record<WorkoutStep["type"], string> = { warmup: "Warm-up", work: "", recovery: "Easy", cooldown: "Cool-down", rest: "Rest" };

/** One step's numbers: watts, bpm, pace and rpm from the code, with the step's note. */
function stepNumbers(s: WorkoutStep, sport: WorkoutSport, th: ThresholdValues, units: Units): string[] {
  const parts: string[] = [];
  const main = resolveStepTarget(s, sport, th, units);
  if (main) parts.push(main.unit === "bpm" ? `HR ${main.text.replace(/ bpm$/, "")}` : main.text);
  for (const t of [s.target2, s.outdoor]) {
    if (!t) continue;
    const r = resolveTarget(t, sport, th, units);
    parts.push(`${t === s.outdoor ? "outdoors " : ""}${r.unit === "bpm" ? `HR ${r.text.replace(/ bpm$/, "")}` : r.text}`);
  }
  if (s.cadence) parts.push(`${s.cadence.low}-${s.cadence.high} ${cadenceUnit(sport)}`);
  if (s.note) parts.push(`“${s.note}”`);
  return parts;
}

/** The step lines of a day card: how long, then what to do. A repeat is one line. */
export function dayCardSteps(w: Workout, th: ThresholdValues, units: Units = DEFAULT_UNITS): { lead: string; text: string }[] {
  return w.steps.map((n) => {
    if (n.type === "repeat") {
      const inner = n.steps.map((s) => [stepEndText(s, w.sport, units), STEP_WORD[s.type].toLowerCase(), ...stepNumbers(s, w.sport, th, units)].filter(Boolean).join(" "));
      return { lead: `${n.count} ×`, text: inner.join(", ") };
    }
    return { lead: stepEndText(n, w.sport, units), text: [STEP_WORD[n.type], ...stepNumbers(n, w.sport, th, units)].filter(Boolean).join(" · ") };
  });
}

/** A stored threshold the card used: value and the day it was set. */
export type UsedThreshold = { kind: ThresholdKind; value: number; measuredOn: string };

/** "From FTP 250 W (1 Nov) and Threshold HR, bike 160 bpm (1 Nov)." */
export function thresholdsUsedLine(used: UsedThreshold[], units: Units = DEFAULT_UNITS): string | null {
  if (!used.length) return null;
  const parts = used.map((t) => `${THRESHOLD_LABEL[t.kind]} ${formatThreshold(t.kind, t.value, units)} (${dateLabel(t.measuredOn, "d MMM")})`);
  return `From ${parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`}.`;
}

/** "This card 65 min · the plan 65 min, this day now 50 min." */
export function dayTimeLine(cardSeconds: number, refs: { name: "plan" | "day"; seconds: number }[]): string {
  const ref = refs.map((r) => `${r.name === "plan" ? "the plan" : "this day now"} ${minutes(r.seconds)} min`).join(" · ");
  return `This card ${minutes(cardSeconds)} min · ${ref}.`;
}

/** The threshold kinds whose value changed or went since the card stored them. */
export function thresholdsChanged(used: Partial<Record<ThresholdKind, number>>, current: ThresholdValues): ThresholdKind[] {
  return (Object.keys(used) as ThresholdKind[]).filter((k) => current[k] === undefined || Math.abs(current[k]! - used[k]!) > 1e-6);
}

// ── The ride check (D1) ──────────────────────────────────────────────────────

/** One steady work step of a past ride: its length and averages. */
export type RideStepSample = { seconds: number; watts: number; hr: number };

/**
 * D1: the athlete's steady rides against the card's power at the same heart
 * rate. For the card's longest work step with a power target, the past steps
 * whose heart rate fits its heart rate (its cap, else the bike HR zone of the
 * same number) give a mean power. A gap of more than RIDE_CHECK.gap beyond
 * the card's power range gives a warning with the numbers. The card keeps the
 * lower target. Null when there is nothing to compare.
 */
export function rideCheck(card: Workout, samples: RideStepSample[], th: ThresholdValues): { label: string; text: string } | null {
  if (card.sport !== "bike" || !th.ftp) return null;
  const work = placed(card)
    .map((p) => p.step)
    .filter((s) => s.type === "work" && mainTarget(s)?.metric === "power" && !s.ramp)
    .sort((a, b) => (stepSeconds(b, "bike", th) ?? 0) - (stepSeconds(a, "bike", th) ?? 0))[0];
  if (!work) return null;
  const power = resolveTarget(work.target!, "bike", th);
  if (power.low === null || power.high === null) return null;
  const cap = work.target2?.metric === "hr" ? resolveTarget(work.target2, "bike", th) : null;
  const lthr = th.lthr_bike;
  const zone = stepZone({ ...work, target2: undefined, outdoor: undefined }, "bike", th);
  const fits = (hr: number) =>
    cap && cap.low !== null && cap.high !== null ? hr >= cap.low && hr <= cap.high : lthr !== undefined && zone !== null && zoneOfPercent("hrBike", (hr / lthr) * 100) === zone;
  const same = samples.filter((s) => s.seconds >= RIDE_CHECK.minSeconds && fits(s.hr));
  if (!same.length) return null;
  const total = same.reduce((a, s) => a + s.seconds, 0);
  const watts = Math.round(same.reduce((a, s) => a + s.watts * s.seconds, 0) / total);
  const hrs = same.map((s) => Math.round(s.hr));
  const hrText = Math.min(...hrs) === Math.max(...hrs) ? `${hrs[0]}` : `${Math.min(...hrs)} to ${Math.max(...hrs)}`;
  const low = Math.round(power.low);
  const high = Math.round(power.high);
  const over = watts > power.high * (1 + RIDE_CHECK.gap);
  const under = watts < power.low * (1 - RIDE_CHECK.gap);
  if (!over && !under) return null;
  const meanHr = same.reduce((a, s) => a + s.hr * s.seconds, 0) / total;
  const byPower = zoneOfPercent("power", (watts / th.ftp) * 100);
  const byHr = lthr ? zoneOfPercent("hrBike", (meanHr / lthr) * 100) : null;
  const zones = byHr !== null ? ` That is zone ${byPower} by power and zone ${byHr} by HR.` : "";
  const text = over
    ? `Your steady rides at HR ${hrText} averaged ${watts} W.${zones} The card keeps the lower target, ${low} to ${high} W. An FTP test settles it.`
    : `Your steady rides at HR ${hrText} averaged ${watts} W, below the card's ${low} to ${high} W.${zones} Ride to the heart rate, the lower target. An FTP test settles it.`;
  return { label: "Check", text };
}
