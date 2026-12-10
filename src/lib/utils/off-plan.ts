/**
 * The off-plan pattern (docs/plans/coach-gaps.md, package 2): the same
 * metric out of range, the same way, on 2 of the last 3 sessions of one sport
 * that judged it. Each session is judged on the share of its work time out of
 * range, with a margin of 5% of the threshold the target hangs on: the step
 * check's own margin (MARGIN, 3 W for power) would call a ride 4 W over out.
 * Warm-ups, cool-downs, ramps, free spins, tests and races are left out.
 *
 * A pattern is told once: its key holds the sport, the metric, the way and
 * the threshold, so a new threshold makes a new pattern. The coach jobs keep
 * the keys already told (src/lib/coach/jobs.ts). Pure: src/lib/coach/facts.ts
 * reads the sessions.
 */

import type { ThresholdKind } from "@/db/schema/athlete-profile";
import { judge, type StepCheck } from "@/lib/utils/session-check";
import { bikeHrZoneOf, runHrZoneOf, type ThresholdValues } from "@/lib/utils/workout-steps";

/** The margin, in % of the anchor threshold. */
export const PATTERN_MARGIN_PCT = 5;
/** A session is out one way when at least this share of its judged work time is. */
export const PATTERN_OUT_SHARE = 0.5;
/** Out on PATTERN_MIN_OUT of the last PATTERN_SESSIONS sessions that judged the metric. */
export const PATTERN_SESSIONS = 3;
export const PATTERN_MIN_OUT = 2;
/** How far back the sessions are read. */
export const PATTERN_WINDOW_DAYS = 42;

export type PatternMetric = "power" | "hr" | "pace";
type Way = "over" | "under";

/** One done ride or run as the pattern reads it. `race`: on a race day. */
export type PatternSession = {
  id: number;
  date: string;
  sport: "bike" | "run";
  test: boolean;
  race: boolean;
  thresholds: ThresholdValues;
  steps: StepCheck[];
};

export type Anchor = { kind: ThresholdKind; value: number };

/** The threshold a metric's targets hang on, in the metric's unit (pace in s/km); null when it is not stored. */
export function anchorOf(metric: PatternMetric, sport: "bike" | "run", th: ThresholdValues): Anchor | null {
  if (metric === "power") return th.ftp ? { kind: "ftp", value: th.ftp } : null;
  if (metric === "pace") return th.run_threshold_pace ? { kind: "run_threshold_pace", value: 1000 / th.run_threshold_pace } : null;
  const lthr = sport === "bike" ? "lthr_bike" : "lthr_run";
  if (th[lthr]) return { kind: lthr, value: th[lthr]! };
  return th.max_hr ? { kind: "max_hr", value: th.max_hr } : null;
}

/** The heart rate zone (1 to 5) of a bpm, from the sport's LTHR; null without one. */
function hrZone(bpm: number | null, sport: "bike" | "run", th: ThresholdValues): number | null {
  const lthr = sport === "bike" ? th.lthr_bike : th.lthr_run;
  if (bpm === null || !lthr) return null;
  return sport === "bike" ? bikeHrZoneOf((bpm / lthr) * 100) : runHrZoneOf((bpm / lthr) * 100);
}

export type SessionLean = {
  /** The way most of the judged work time went, past the margin; null when neither way reaches PATTERN_OUT_SHARE. */
  way: Way | null;
  /** The share of the judged work time out that way (the larger way when none), 0 to 1. */
  outShare: number;
  /** The time-weighted average over the judged work steps, in the metric's unit. */
  actual: number;
  /** The plan's target as the step check writes it ("140-149", "under 162"), or "by step". */
  plan: string;
  /** The time-weighted heart rate over the work steps out that way; null with none. */
  hr: number | null;
};

const weighted = (xs: { v: number; w: number }[]) => {
  const total = xs.reduce((a, x) => a + x.w, 0);
  return total > 0 ? xs.reduce((a, x) => a + x.v * x.w, 0) / total : null;
};

/** One session's lean on one metric, over its work steps that are not ramps; null when nothing was judged. */
export function sessionLean(s: Pick<PatternSession, "sport" | "thresholds" | "steps">, metric: PatternMetric): SessionLean | null {
  const anchor = anchorOf(metric, s.sport, s.thresholds);
  const judged = s.steps
    .filter((st) => st.work && !st.ramp && st.seconds)
    .flatMap((st) => st.rows.filter((r) => r.metric === metric && r.mark !== "none" && r.actual !== null && r.band).map((r) => ({ st, r })))
    .map(({ st, r }) => {
      // With no stored threshold (fixed watts or bpm), 5% of the target itself.
      const ends = [r.band!.low, r.band!.high].filter((x): x is number => x !== null);
      const ref = anchor?.value ?? ends.reduce((a, x) => a + x, 0) / ends.length;
      const mark = judge(metric, r.actual, r.band, { seconds: st.seconds, margin: (ref * PATTERN_MARGIN_PCT) / 100 });
      return { st, r, mark, w: st.seconds! };
    });
  if (!judged.length) return null;
  const total = judged.reduce((a, x) => a + x.w, 0);
  const share = (way: Way) => judged.filter((x) => x.mark === way).reduce((a, x) => a + x.w, 0) / total;
  const [over, under] = [share("over"), share("under")];
  const way: Way | null = over >= PATTERN_OUT_SHARE ? "over" : under >= PATTERN_OUT_SHARE ? "under" : null;
  const plans = [...new Set(judged.map((x) => x.r.plan))];
  return {
    way,
    outShare: way === "under" ? under : way === "over" ? over : Math.max(over, under),
    actual: weighted(judged.map((x) => ({ v: x.r.actual!, w: x.w })))!,
    plan: plans.length === 1 ? plans[0] : "by step",
    hr: way ? weighted(judged.filter((x) => x.mark === way && x.st.measured.hr !== null).map((x) => ({ v: x.st.measured.hr!, w: x.w }))) : null,
  };
}

export type OffPlanPattern = {
  /** sport:metric:way:threshold, the identity a told pattern is kept by. */
  key: string;
  sport: "bike" | "run";
  metric: PatternMetric;
  way: Way;
  /** Out that way on `out` of the last `of` sessions that judged the metric. */
  out: number;
  of: number;
  /** The threshold of the newest session, which the margin is a share of; null when none is stored. */
  anchor: Anchor | null;
  marginPct: number;
  unit: "W" | "bpm" | "s/km";
  /** Those sessions, oldest first: the averages rounded, the share out in %, the heart rate and its zone over the steps out. */
  sessions: { id: number; date: string; actual: number; plan: string; way: Way | null; outPct: number; hr: number | null; hrZone: number | null }[];
  /** Power over with heart rate in zone 1 or 2 on every session out: FTP may be low, not the rides too hard. */
  lead: "ftp_may_be_low" | null;
};

const UNIT = { power: "W", hr: "bpm", pace: "s/km" } as const;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Every pattern in the sessions (any order; ties on a date keep the order given). */
export function offPlanPatterns(sessions: PatternSession[]): OffPlanPattern[] {
  const out: OffPlanPattern[] = [];
  for (const sport of ["bike", "run"] as const) {
    const mine = sessions.filter((s) => s.sport === sport && !s.test && !s.race).sort((a, b) => a.date.localeCompare(b.date));
    for (const metric of ["power", "hr", "pace"] as const) {
      const leans = mine.flatMap((s) => {
        const lean = sessionLean(s, metric);
        return lean ? [{ s, lean }] : [];
      }).slice(-PATTERN_SESSIONS);
      for (const way of ["over", "under"] as const) {
        const hits = leans.filter((x) => x.lean.way === way);
        if (hits.length < PATTERN_MIN_OUT) continue;
        const newest = leans[leans.length - 1].s;
        const anchor = anchorOf(metric, sport, newest.thresholds);
        const zoneOf = (x: (typeof leans)[number]) => hrZone(x.lean.hr, sport, x.s.thresholds);
        const easyHr = hits.every((x) => {
          const z = zoneOf(x);
          return z !== null && z <= 2;
        });
        out.push({
          key: `${sport}:${metric}:${way}:${anchor ? `${anchor.kind}=${r2(anchor.value)}` : "none"}`,
          sport,
          metric,
          way,
          out: hits.length,
          of: leans.length,
          anchor: anchor && { kind: anchor.kind, value: r2(anchor.value) },
          marginPct: PATTERN_MARGIN_PCT,
          unit: UNIT[metric],
          sessions: leans.map((x) => ({
            id: x.s.id,
            date: x.s.date,
            actual: Math.round(x.lean.actual),
            plan: x.lean.plan,
            way: x.lean.way,
            outPct: Math.round(x.lean.outShare * 100),
            hr: x.lean.hr === null ? null : Math.round(x.lean.hr),
            hrZone: zoneOf(x),
          })),
          lead: metric === "power" && way === "over" && sport === "bike" && easyHr ? "ftp_may_be_low" : null,
        });
      }
    }
  }
  return out;
}

/** The patterns not told yet: their key is not among the keys kept as told. */
export function newPatterns(current: OffPlanPattern[], told: readonly string[]): OffPlanPattern[] {
  return current.filter((p) => !told.includes(p.key));
}
