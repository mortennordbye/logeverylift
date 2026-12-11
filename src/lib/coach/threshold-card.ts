/**
 * The coach chat's threshold card on the server (docs/plans/coach-gaps.md,
 * package 4b, decision D5): an FTP or threshold heart rate with source
 * `coach`. The card reads the rides, runs or tests the model names and shows
 * their numbers; a refusal goes back to the model, never to the owner as a
 * card. Apply writes through `addThreshold` as the assistant, so the value is
 * a revision the owner can undo in Changes. The pure rules are in
 * src/lib/utils/threshold-card.ts. Server-only.
 */

import { db } from "@/db";
import { athleteThresholds, garminActivities, garminActivityMetrics, plannedSessions, programs, thresholdProposals } from "@/db/schema";
import { addThreshold, listThresholds } from "@/lib/athlete-profile";
import { garminAllowedFor } from "@/lib/garmin/access";
import { isIndoor, sportOf } from "@/lib/garmin/analytics/sport";
import type { ActivityMetrics } from "@/lib/garmin/analytics/activity";
import { PlanStateError, type PlanWriteContext } from "@/lib/plan-revisions";
import { listedPrograms, livePlannedSessions } from "@/lib/plan-live";
import { programWorkouts } from "@/lib/program-workouts";
import { plannedSessionCheck } from "@/lib/session-check";
import { workoutAnchorKinds } from "@/lib/utils/coach-reads";
import { addDaysStr } from "@/lib/utils/planned-sessions";
import {
  THRESHOLD_CARD_SPORT,
  THRESHOLD_EVIDENCE_DAYS,
  THRESHOLD_EVIDENCE_MAX,
  evidenceFits,
  sameCurrent,
  sameValueRefusal,
  thresholdCardLines,
  thresholdChangedText,
  thresholdLaterText,
  type ThresholdCardChange,
  type ThresholdCardKind,
  type ThresholdEvidence,
} from "@/lib/utils/threshold-card";
import type { ChatCardLines } from "@/lib/utils/coach-chat";
import { currentThresholds, thresholdRangeError } from "@/lib/utils/thresholds";
import { and, eq, isNull } from "drizzle-orm";

type Refusal = { error: string; problems?: string[] };

const SPORT_WORD = { bike: "ride", run: "run" } as const;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

/** One Garmin activity of the user's as evidence, or why it cannot be. */
async function activityEvidence(userId: string, id: number, sport: "bike" | "run", from: string, today: string): Promise<ThresholdEvidence | string> {
  const [a] = await db
    .select({ start: garminActivities.startTimeLocal, type: garminActivities.activityType, data: garminActivities.data })
    .from(garminActivities)
    .where(and(eq(garminActivities.userId, userId), eq(garminActivities.garminActivityId, id)));
  if (!a) return `No Garmin activity ${id}.`;
  const date = a.start.toISOString().slice(0, 10);
  const got = sportOf(a.type);
  if (got !== sport) return `Garmin activity ${id} is not a ${SPORT_WORD[sport]}.`;
  if (date < from || date > today) return `Garmin activity ${id} is from ${date}, outside the last ${THRESHOLD_EVIDENCE_DAYS} days.`;
  const [m] = await db
    .select({ metrics: garminActivityMetrics.metrics })
    .from(garminActivityMetrics)
    .where(and(eq(garminActivityMetrics.userId, userId), eq(garminActivityMetrics.garminActivityId, id)));
  const metrics = (m?.metrics ?? null) as ActivityMetrics | null;
  const data = (a.data ?? {}) as Record<string, unknown>;
  const indoor = metrics?.indoor ?? isIndoor(a.type);
  return {
    date,
    what: sport === "bike" ? (indoor ? "Indoor ride" : "Ride") : indoor ? "Treadmill run" : "Run",
    test: false,
    seconds: num(metrics?.durationS) ?? num(data.duration),
    work: false,
    ...(sport === "bike" && {
      best20W: num(metrics?.efforts?.power?.[1200]) ?? num(data.maxAvgPower_1200),
      npW: num(metrics?.np) ?? num(data.normPower),
    }),
    avgHr: num(metrics?.avgHr) ?? num(data.averageHR),
    hr30: num(metrics?.efforts?.hr30),
  };
}

/** One done planned session of the user's as evidence, from its step check: the work steps' time and averages. */
async function sessionEvidence(userId: string, id: number, sport: "bike" | "run", from: string, today: string): Promise<ThresholdEvidence | string> {
  const [s] = await db
    .select({ date: plannedSessions.date, label: plannedSessions.label, program: programs.name })
    .from(plannedSessions)
    // plan-read: includes deleted programs, only for the session's name.
    .leftJoin(programs, eq(programs.id, plannedSessions.programId))
    .where(and(eq(plannedSessions.id, id), eq(plannedSessions.userId, userId), livePlannedSessions));
  if (!s || s.date == null) return `No session ${id}.`;
  if (s.date < from || s.date > today) return `Session ${id} is from ${s.date}, outside the last ${THRESHOLD_EVIDENCE_DAYS} days.`;
  const check = await plannedSessionCheck(userId, id);
  const parts = (check?.parts ?? []).filter((p) => p.sport === sport);
  if (!parts.length) return `Session ${id} is not a done ${SPORT_WORD[sport]} with numbers.`;
  let seconds = 0;
  let wattSeconds = 0;
  let watts = 0;
  let hrSeconds = 0;
  let hr = 0;
  for (const step of parts.flatMap((p) => p.steps)) {
    if (!step.work || step.seconds == null || step.seconds <= 0) continue;
    seconds += step.seconds;
    if (step.measured.power != null) {
      wattSeconds += step.seconds;
      watts += step.measured.power * step.seconds;
    }
    if (step.measured.hr != null) {
      hrSeconds += step.seconds;
      hr += step.measured.hr * step.seconds;
    }
  }
  return {
    date: s.date,
    what: s.label ?? s.program ?? "Session",
    test: parts.some((p) => p.test),
    seconds: seconds || null,
    work: true,
    avgW: wattSeconds ? watts / wattSeconds : null,
    avgHr: hrSeconds ? hr / hrSeconds : null,
  };
}

/** How many of the user's programs have a target on this value. */
async function programsUsing(userId: string, kind: ThresholdCardKind): Promise<number> {
  const ids = (await db.select({ id: programs.id }).from(programs).where(and(eq(programs.userId, userId), listedPrograms))).map((p) => p.id);
  const stepped = await programWorkouts(db, ids);
  return [...stepped.values()].filter((ws) => ws.some((w) => workoutAnchorKinds(w.workout).includes(kind))).length;
}

export type ThresholdCard = { change: ThresholdCardChange; lines: ChatCardLines };

/**
 * A threshold card: the checked change and its lines. Refused: a value out of
 * range or the same as the current one, no rides or tests named, or one that is
 * not the user's, not of the value's sport, outside the last 90 days, or has no
 * number the value can rest on.
 */
export async function thresholdCard(
  userId: string,
  today: string,
  input: { kind: ThresholdCardKind; value: number; activityIds?: number[]; sessionIds?: number[]; reason: string },
): Promise<ThresholdCard | Refusal> {
  const { kind } = input;
  const value = Math.round(input.value);
  const range = thresholdRangeError(kind, value);
  if (range) return { error: range };
  const current = currentThresholds(await listThresholds(userId))[kind] ?? null;
  const same = sameValueRefusal(kind, value, current);
  if (same) return { error: same };

  const activityIds = [...new Set(input.activityIds ?? [])];
  const sessionIds = [...new Set(input.sessionIds ?? [])];
  const count = activityIds.length + sessionIds.length;
  if (count === 0 || count > THRESHOLD_EVIDENCE_MAX) {
    return { error: `Name 1 to ${THRESHOLD_EVIDENCE_MAX} rides, runs or tests the value comes from: activityIds from get_garmin_activities, sessionIds of done sessions from get_sessions.` };
  }
  if (activityIds.length && !(await garminAllowedFor(userId))) return { error: "Garmin is not on for this account." };
  const sport = THRESHOLD_CARD_SPORT[kind];
  const from = addDaysStr(today, -THRESHOLD_EVIDENCE_DAYS);
  const read = [
    ...(await Promise.all(activityIds.map((id) => activityEvidence(userId, id, sport, from, today)))),
    ...(await Promise.all(sessionIds.map((id) => sessionEvidence(userId, id, sport, from, today)))),
  ];
  const problems = read.filter((r): r is string => typeof r === "string");
  const evidence = read.filter((r): r is ThresholdEvidence => typeof r !== "string").sort((a, b) => a.date.localeCompare(b.date));
  for (const e of evidence) {
    if (!evidenceFits(kind, e)) problems.push(`The ${e.what.toLowerCase()} of ${e.date} has no ${kind === "ftp" ? "power" : "heart rate"} numbers.`);
  }
  if (problems.length) return { error: "The card cannot rest on these rides or tests.", problems };

  return {
    change: { kind: "set_threshold", thresholdKind: kind, value, current: current && { id: current.id, value: current.value }, reason: input.reason },
    lines: thresholdCardLines(kind, { programs: await programsUsing(userId, kind), evidence, current, today }),
  };
}

/**
 * Apply a threshold card: a row dated today with source coach, written as the
 * assistant. Under the threshold lock the current row is read again (the new
 * row left out); when it is not the one the card showed, nothing is written.
 */
export async function applyThresholdCard(ctx: PlanWriteContext, c: ThresholdCardChange): Promise<void> {
  await addThreshold(
    ctx,
    { kind: c.thresholdKind, value: c.value, source: "coach" },
    {
      after: async (tx, row) => {
        const live = await tx
          .select()
          .from(athleteThresholds)
          .where(and(eq(athleteThresholds.userId, ctx.userId), eq(athleteThresholds.kind, c.thresholdKind), isNull(athleteThresholds.deletedAt)));
        const before = currentThresholds(live.filter((r) => r.id !== row.id))[c.thresholdKind] ?? null;
        if (!sameCurrent(c.current, before && { id: before.id, value: before.value })) throw new PlanStateError(thresholdChangedText(c.thresholdKind));
        // A value dated after today stays current, so the new row would not count.
        if (currentThresholds(live)[c.thresholdKind]?.id !== row.id) throw new PlanStateError(thresholdLaterText(c.thresholdKind));
        // An open MCP proposal of this kind would write over the card on a later Accept: close it.
        await tx
          .update(thresholdProposals)
          .set({ status: "declined", decidedAt: new Date() })
          .where(and(eq(thresholdProposals.userId, ctx.userId), eq(thresholdProposals.kind, c.thresholdKind), eq(thresholdProposals.status, "open")));
      },
    },
  );
}
