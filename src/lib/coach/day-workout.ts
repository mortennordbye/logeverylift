/**
 * The coach chat's one-day workout card on the server
 * (docs/plans/coach-gaps.md, package 4a). The guards run before the card and
 * again at Apply; a failed guard goes back to the model as an error, never to
 * the owner as a card. The pure rules are in src/lib/utils/day-workout.ts.
 * Server-only.
 */

import { db } from "@/db";
import { exercises, garminActivities, plannedSessions, programExercises, programs, rides, trainingCycleSlots, workoutSessions } from "@/db/schema";
import { listThresholds } from "@/lib/athlete-profile";
import { enduranceEnabledFor } from "@/lib/endurance";
import { liveProgramExercises, livePlannedSessions, livePrograms } from "@/lib/plan-live";
import { programWorkouts } from "@/lib/program-workouts";
import { modeOfActivity } from "@/lib/ride-garmin";
import { plannedSessionCheck } from "@/lib/session-check";
import { sessionCompliance } from "@/lib/session-compliance";
import { getUserSettings, userToday } from "@/lib/user-settings";
import type { ChatCardLines, ChatChange, DayWorkoutChange } from "@/lib/utils/coach-chat";
import { workoutAnchorKinds } from "@/lib/utils/coach-reads";
import { toDateStr } from "@/lib/utils/cycle-position";
import {
  DAY_SCOPE,
  RIDE_CHECK,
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
  type RideStepSample,
} from "@/lib/utils/day-workout";
import { addDaysStr, mondayOf } from "@/lib/utils/planned-sessions";
import type { StepCheck } from "@/lib/utils/session-check";
import { currentThresholds } from "@/lib/utils/thresholds";
import { parseWorkout, type ThresholdValues, type Workout } from "@/lib/utils/workout-steps";
import { and, count, eq, inArray, isNotNull } from "drizzle-orm";

type Refusal = { error: string; problems?: string[] };

/** The current thresholds: rows by kind, and their values for resolving targets. */
async function thresholdsOf(userId: string) {
  const current = currentThresholds(await listThresholds(userId));
  const values = Object.fromEntries(Object.entries(current).map(([k, r]) => [k, r!.value])) as ThresholdValues;
  return { current, values };
}

/** A program's swim, bike and run workouts, or none when it holds anything else (lifts, or sets with no steps). */
async function enduranceWorkouts(programIds: number[]): Promise<Map<number, Workout[]>> {
  const ids = [...new Set(programIds)];
  const out = new Map<number, Workout[]>();
  if (!ids.length) return out;
  const [stepped, slots] = await Promise.all([
    programWorkouts(db, ids),
    db
      .select({ programId: programExercises.programId, n: count() })
      .from(programExercises)
      .innerJoin(programs, eq(programs.id, programExercises.programId))
      .where(and(inArray(programExercises.programId, ids), liveProgramExercises, livePrograms))
      .groupBy(programExercises.programId),
  ]);
  for (const id of ids) {
    const ws = stepped.get(id) ?? [];
    const n = slots.find((s) => s.programId === id)?.n ?? 0;
    out.set(id, n > 0 && ws.length === n ? ws.map((p) => p.workout) : []);
  }
  return out;
}

/**
 * The session a day card or a program change in the chat may touch, and the
 * plan it is checked against: the template program and what the day runs
 * now. Refused: not the user's, a rotation session (no date), a past day or a
 * later week, not planned, a brick leg, a workout in progress, or done by any
 * match (Garmin included).
 */
type DaySession = { row: typeof plannedSessions.$inferSelect; refs: (DayReference & { key: "plan" | "day" })[]; name: string };

async function daySession(userId: string, sessionId: number, today: string, opts: { thisWeek: boolean }): Promise<DaySession | Refusal> {
  if (!(await enduranceEnabledFor(userId))) return { error: "Endurance features are not on for this account." } satisfies Refusal;
  const [row] = await db
    .select()
    .from(plannedSessions)
    .where(and(eq(plannedSessions.id, sessionId), eq(plannedSessions.userId, userId), livePlannedSessions));
  if (!row) return { error: "No such session." } satisfies Refusal;
  if (row.date == null) {
    return { error: "This session is in a rotation cycle. Its sessions have no date, so one day cannot change on its own. Change it in the Plan tab." } satisfies Refusal;
  }
  if (row.date < today) return { error: "That day has passed. Only today or a later day can change." } satisfies Refusal;
  if (opts.thisWeek && row.date > addDaysStr(mondayOf(today), 6)) {
    return { error: "Only a session of this week, up to Sunday, can change for one day. The weekly sync sets the lengths of later weeks." } satisfies Refusal;
  }
  if (row.status !== "planned") return { error: `This session is ${row.status}. Only a planned session can change.` } satisfies Refusal;
  const [child] = await db
    .select({ id: plannedSessions.id })
    .from(plannedSessions)
    .where(and(eq(plannedSessions.brickParentId, row.id), livePlannedSessions))
    .limit(1);
  if (row.brickParentId != null || child) return { error: "This session is part of a brick. A brick leg cannot change on its own." } satisfies Refusal;
  const [open] = await db
    .select({ id: workoutSessions.id })
    .from(workoutSessions)
    .where(and(eq(workoutSessions.userId, userId), eq(workoutSessions.plannedSessionId, row.id), eq(workoutSessions.isCompleted, false)))
    .limit(1);
  if (open) return { error: "A workout of this session is in progress." } satisfies Refusal;
  const view = (await sessionCompliance(userId, row.date, row.date)).find((s) => s.id === row.id);
  if (view && (view.state === "done" || view.matchedBy != null)) return { error: "This session is already done." } satisfies Refusal;

  const [slot] = row.slotId != null ? await db.select({ programId: trainingCycleSlots.programId }).from(trainingCycleSlots).where(eq(trainingCycleSlots.id, row.slotId)) : [];
  const templateId = slot?.programId ?? null;
  const ids = [templateId, row.programId].filter((id): id is number => id != null);
  if (!ids.length) return { error: "This session runs no program." } satisfies Refusal;
  const workouts = await enduranceWorkouts(ids);
  // A deleted template program is no plan to compare with; the day's own program still is.
  const liveIds = new Set((await db.select({ id: programs.id }).from(programs).where(and(inArray(programs.id, ids), livePrograms))).map((p) => p.id));
  const refs: DaySession["refs"] = [];
  if (templateId != null && liveIds.has(templateId)) refs.push({ key: "plan", name: "the plan", workouts: workouts.get(templateId) ?? [] });
  if (row.programId != null && row.programId !== templateId) refs.push({ key: "day", name: "this day now", workouts: workouts.get(row.programId) ?? [] });
  if (!refs.length) return { error: "This session's program is gone." } satisfies Refusal;
  const [name] = row.programId != null ? await db.select({ name: programs.name }).from(programs).where(and(eq(programs.id, row.programId), livePrograms)) : [];
  return { row, refs, name: row.label ?? name?.name ?? "Session" };
}

/** A step of a past ride is steady when it is work, not free, and holds one power range (not a ramp). */
function steadySample(c: StepCheck): RideStepSample | null {
  const power = c.rows.find((r) => r.metric === "power");
  const watts = c.measured.power;
  const hr = c.measured.hr;
  // A ramp's target moves, so it says nothing about one power at one heart rate.
  if (!c.work || c.ramp || !power || c.seconds == null || watts == null || hr == null) return null;
  return { seconds: c.seconds, watts, hr };
}

/** Steady work steps of the user's last indoor rides (RIDE_CHECK), from the step check of each done ride. */
async function recentRideSamples(userId: string, today: string): Promise<RideStepSample[]> {
  const done = (await sessionCompliance(userId, addDaysStr(today, -RIDE_CHECK.days), today))
    .filter((s) => s.state === "done" && s.sport === "bike")
    .sort((a, b) => (a.date === b.date ? b.position - a.position : a.date < b.date ? 1 : -1));
  const out: RideStepSample[] = [];
  let rides_ = 0;
  for (const s of done) {
    if (rides_ >= RIDE_CHECK.rides) break;
    let indoor = false;
    if (s.loggedSessionId != null) {
      const modes = await db.select({ mode: rides.mode }).from(rides).where(and(eq(rides.userId, userId), eq(rides.sessionId, s.loggedSessionId)));
      indoor = modes.some((m) => m.mode === "indoor");
    }
    if (!indoor && s.garminActivityId != null) {
      const [a] = await db.select({ type: garminActivities.activityType }).from(garminActivities).where(and(eq(garminActivities.id, s.garminActivityId), eq(garminActivities.userId, userId)));
      indoor = a ? modeOfActivity(a.type) === "indoor" : false;
    }
    if (!indoor) continue;
    const check = await plannedSessionCheck(userId, s.id, s);
    const steps = (check?.parts ?? []).filter((p) => p.sport === "bike").flatMap((p) => p.steps);
    if (!steps.length) continue;
    rides_++;
    out.push(...steps.map(steadySample).filter((x): x is RideStepSample => x !== null && x.seconds >= RIDE_CHECK.minSeconds));
  }
  return out;
}

/** The model's workout as a checked step tree. The name and description are the server's, never the model's. */
function modelWorkout(raw: unknown): { workout: Workout } | Refusal {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "Give the workout as an object with sport and steps." };
  const { name: _n, description: _d, v: _v, ...rest } = raw as Record<string, unknown>;
  void _n;
  void _d;
  void _v;
  const parsed = parseWorkout({ ...rest, v: 2, name: "Day workout" });
  if (!parsed.ok) return { error: "The workout does not pass the step check.", problems: parsed.errors.map((e) => `${e.path}: ${e.message}`) };
  return { workout: parsed.workout };
}

/** Why a workout cannot go on the session's day, or the refs and values it was checked with. */
async function dayProblems(
  userId: string,
  sessionId: number,
  workout: Workout,
  today: string,
): Promise<Refusal | (DaySession & Awaited<ReturnType<typeof thresholdsOf>>)> {
  const s = await daySession(userId, sessionId, today, { thisWeek: true });
  if ("error" in s) return s;
  const { current, values } = await thresholdsOf(userId);
  const problems = [...dayWorkoutFieldProblems(workout, values), ...notHarderProblems([workout], s.refs, values)];
  if (problems.length) return { error: "The workout does not fit the day.", problems };
  return { ...s, current, values };
}

export type DayCard = { change: DayWorkoutChange; session: { name: string; date: string }; lines: ChatCardLines };

/**
 * A day card: the checked change, the session it names, and its lines (scope,
 * steps, thresholds and time, and the ride check's warning). A refusal says
 * why, for the model to fix.
 */
export async function dayWorkoutCard(userId: string, today: string, input: { sessionId: number; workout: unknown; reason: string }): Promise<DayCard | Refusal> {
  const m = modelWorkout(input.workout);
  if ("error" in m) return m;
  const s = await dayProblems(userId, input.sessionId, m.workout, today);
  if ("error" in s) return s;
  const { row, refs, current, values } = s;
  const workout: Workout = { ...m.workout, name: dayWorkoutName(m.workout, values) };
  const kinds = [...new Set(workoutAnchorKinds(workout))];
  const used = kinds.flatMap((k) => (current[k] ? [{ kind: k, value: current[k]!.value, measuredOn: current[k]!.measuredOn }] : []));
  const { units } = await getUserSettings(userId);
  const warning = workout.sport === "bike" ? rideCheck(workout, await recentRideSamples(userId, today), values) : null;
  const refTimes = refs.map((r) => ({ name: r.key, seconds: workoutProfile(r.workouts, values).seconds ?? 0 }));
  const lines: ChatCardLines = {
    scope: DAY_SCOPE,
    steps: dayCardSteps(workout, values, units),
    data: [thresholdsUsedLine(used, units), dayTimeLine(workoutProfile([workout], values).seconds ?? 0, refTimes)].filter((x): x is string => x !== null),
    ...(warning && { warning }),
  };
  return {
    change: {
      kind: "day_workout",
      sessionId: row.id,
      expectedVersion: row.version,
      workout,
      thresholds: Object.fromEntries(used.map((t) => [t.kind, t.value])),
      clearKey: row.priority === "key",
      reason: input.reason,
    },
    session: { name: s.name, date: row.date! },
    lines,
  };
}

/**
 * The same check on the chat's program change (D3): the program goes on the
 * day only when it is a swim, bike or run workout that is not harder and not
 * longer than the plan. Empty when it may.
 */
export async function programChangeProblems(userId: string, today: string, sessionId: number, programId: number): Promise<string[]> {
  // The check is for swim, bike and run days. A strength day, or a user with endurance off, swaps as before.
  if (!(await enduranceEnabledFor(userId))) return [];
  const [row] = await db
    .select({ programId: plannedSessions.programId, slotId: plannedSessions.slotId })
    .from(plannedSessions)
    .where(and(eq(plannedSessions.id, sessionId), eq(plannedSessions.userId, userId), livePlannedSessions));
  if (!row) return [];
  const [slot] = row.slotId != null ? await db.select({ programId: trainingCycleSlots.programId }).from(trainingCycleSlots).where(eq(trainingCycleSlots.id, row.slotId)) : [];
  const dayIds = [slot?.programId, row.programId].filter((id): id is number => id != null);
  if (!dayIds.length) return [];
  const [endurance] = await db
    .select({ id: programExercises.id })
    .from(programExercises)
    .innerJoin(exercises, eq(exercises.id, programExercises.exerciseId))
    .where(and(inArray(programExercises.programId, dayIds), liveProgramExercises, isNotNull(exercises.discipline)))
    .limit(1);
  if (!endurance) return [];
  const s = await daySession(userId, sessionId, today, { thisWeek: false });
  if ("error" in s) return [s.error];
  const [{ values }, workouts] = await Promise.all([thresholdsOf(userId), enduranceWorkouts([programId])]);
  const candidate = workouts.get(programId) ?? [];
  if (!candidate.length) return ["Only a swim, bike or run program with steps can go on a day from the chat."];
  return notHarderProblems(candidate, s.refs, values);
}

/**
 * The guards again at Apply, for a chat change that carries them. The card
 * may be old: the session, the plan or the thresholds can have changed since.
 * Null when the change may be written.
 */
export async function chatChangeRefusal(userId: string, change: ChatChange): Promise<string | null> {
  const today = toDateStr(await userToday(userId));
  if (change.kind === "day_workout") {
    const { values } = await thresholdsOf(userId);
    if (thresholdsChanged(change.thresholds, values).length) return "Your thresholds changed after this card. Ask the coach for a new one.";
    const s = await dayProblems(userId, change.sessionId, change.workout, today);
    return "error" in s ? [s.error, ...(s.problems ?? [])].join(" ") : null;
  }
  if (change.kind === "change_session" && change.programId != null) {
    const problems = await programChangeProblems(userId, today, change.sessionId, change.programId);
    return problems.length ? problems.join(" ") : null;
  }
  // strength_fix (package 5) and program_edit: their checks run inside the
  // write, against the plan as it is then (`writeStrengthFix` with
  // `guard: true` and `writeProgramEdit`, in apply.ts).
  return null;
}
