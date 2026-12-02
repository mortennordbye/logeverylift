/**
 * The data of the bike exercise screen (docs/plans/bike-ride-logger.md,
 * section 5): the ride as `startRide` would freeze it now, in both modes, and
 * the mode it opens in (D6). Null when the exercise holds no steps to ride,
 * so the page keeps today's set list.
 *
 * Not a Server Action: it takes a resolved userId from a Server Component.
 */

import { db } from "@/db";
import { rides, workoutSessions, workoutSets, type RideMode, type RideSport } from "@/db/schema";
import { getRide, type RideView } from "@/lib/actions/rides";
import { garminAllowedFor } from "@/lib/garmin/access";
import { filledFromActivity, rideGarminView, type RideGarminView } from "@/lib/ride-garmin";
import { thresholdValues } from "@/lib/session-compliance";
import { getUserSettings, userToday } from "@/lib/user-settings";
import { bikeStepRows, defaultRideMode, plannedRideNumbers, rideChart, type BikeStepRow, type RideChart, type RideNumbers } from "@/lib/utils/bike-ride-view";
import { toDateStr } from "@/lib/utils/cycle-position";
import { rideFtpTest, type RideFtpTest } from "@/lib/ride-ftp";
import { buildWorkout, type StepRow } from "@/lib/utils/program-steps";
import type { StepLog } from "@/lib/utils/ride-results";
import { buildRidePlan, planSport, rideTimeline, type RideEventInput, type RidePlan } from "@/lib/utils/ride-timeline";
import { beltResults } from "@/lib/utils/run-screen";
import { parseWorkout, type RideTest } from "@/lib/utils/workout-steps";
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";

export type BikeModeView = { numbers: RideNumbers; chart: RideChart; rows: BikeStepRow[] };

export type BikeExerciseData = {
  defaultMode: RideMode;
  indoor: BikeModeView;
  outdoor: BikeModeView;
  ftp: number | null;
  lthr: number | null;
  /** The user's ride of this exercise is running or paused: the screen offers Resume, not Start ride. */
  liveRide: boolean;
  /** The last ride of this exercise ended in the last 12 hours: the screen says "Ride done". */
  doneRide: { endedEarly: boolean; sessionOpen: boolean } | null;
};

/** A ride counts as this workout's for this long after its start (step 3 choice, section 9). */
export const RIDE_RECENT_MS = 12 * 60 * 60 * 1000;

/** The user's latest ride (or run) of this program exercise started in the last 12 hours, with whether its workout is still open. */
export async function recentRide(userId: string, programExerciseId: number, sport: RideSport = "bike") {
  const [row] = await db
    .select({ id: rides.id, status: rides.status, sessionOpen: sql<boolean>`not ${workoutSessions.isCompleted}`, sessionStart: workoutSessions.startTime })
    .from(rides)
    .innerJoin(workoutSessions, eq(workoutSessions.id, rides.sessionId))
    .where(and(eq(rides.userId, userId), eq(rides.sport, sport), eq(rides.programExerciseId, programExerciseId), gt(rides.startedAt, new Date(Date.now() - RIDE_RECENT_MS))))
    .orderBy(desc(rides.startedAt))
    .limit(1);
  return row ?? null;
}

/**
 * The newest ride or run of any exercise of this program started in the last
 * 12 hours, and its workout is finished and dated the user's today (a run the
 * evening before is another day's). The workout page then starts no new
 * workout: it would stay open and empty, as the exercise page shows the
 * summary with Ride again or Run again (run restart fixes).
 */
export async function finishedRideWorkout(userId: string, programId: number): Promise<boolean> {
  const [row] = await db
    .select({ done: workoutSessions.isCompleted, date: workoutSessions.date })
    .from(rides)
    .innerJoin(workoutSessions, eq(workoutSessions.id, rides.sessionId))
    .where(and(eq(rides.userId, userId), eq(workoutSessions.programId, programId), gt(rides.startedAt, new Date(Date.now() - RIDE_RECENT_MS))))
    .orderBy(desc(rides.startedAt))
    .limit(1);
  return (row?.done ?? false) && row?.date === toDateStr(await userToday(userId));
}

/**
 * The ride ride mode shows for this exercise: the user's live ride of it, or
 * one that has ended while its workout is still open (the app was closed when
 * it ended), so ride mode saves its last steps and finishes the workout.
 * Null when there is none: the page shows the bike screen.
 */
export async function rideOfExercise(userId: string, programExerciseId: number, sport: RideSport = "bike"): Promise<{ view: RideView; sessionCompleted: boolean } | null> {
  const active = await getRide({});
  let view = active.success && active.data?.ride.programExerciseId === programExerciseId ? active.data : null;
  if (!view) {
    const recent = await recentRide(userId, programExerciseId, sport);
    if (!recent?.sessionOpen) return null;
    const r = await getRide({ rideId: recent.id });
    view = r.success ? r.data : null;
  }
  if (!view) return null;
  const [session] = await db
    .select({ isCompleted: workoutSessions.isCompleted })
    .from(workoutSessions)
    .where(and(eq(workoutSessions.id, view.ride.sessionId), eq(workoutSessions.userId, userId)));
  return { view, sessionCompleted: session?.isCompleted ?? false };
}

/** The mode of the user's last ride of this program exercise: Garmin's correction on the session first, else the ride's own. */
async function lastRideMode(userId: string, programExerciseId: number): Promise<RideMode | null> {
  const [row] = await db
    .select({ mode: sql<RideMode>`coalesce(${workoutSessions.rideMode}, ${rides.mode})` })
    .from(rides)
    .leftJoin(workoutSessions, eq(workoutSessions.id, rides.sessionId))
    .where(and(eq(rides.userId, userId), eq(rides.sport, "bike"), eq(rides.programExerciseId, programExerciseId)))
    .orderBy(desc(rides.startedAt))
    .limit(1);
  return row?.mode ?? null;
}

export async function bikeExerciseView(
  userId: string,
  programExerciseId: number,
  name: string,
  sets: (StepRow & { id: number })[],
  test: RideTest | null = null,
): Promise<BikeExerciseData | null> {
  // The order startRide reads the rows in, so each step keeps its program set.
  const rows = sets.filter((s) => s.stepKind != null).sort((a, b) => a.setNumber - b.setNumber || a.id - b.id);
  if (!rows.length) return null;
  const built = buildWorkout(rows, { sport: "bike", name, test });
  const tree = "workout" in built ? parseWorkout(built.workout) : null;
  if (!tree?.ok) return null;

  // getRide settles the active ride first, so one whose last step ran out is not live.
  const [thresholds, { units }, today, lastMode, active] = await Promise.all([
    thresholdValues(userId),
    getUserSettings(userId),
    userToday(userId),
    lastRideMode(userId, programExerciseId),
    getRide({}),
  ]);
  const view = (mode: RideMode): BikeModeView => {
    const plan = buildRidePlan(tree.workout, rows.map((r) => r.id), thresholds, mode);
    return { numbers: plannedRideNumbers(plan), chart: rideChart(plan), rows: bikeStepRows(plan, units) };
  };
  const liveRide = active.success && active.data?.ride.programExerciseId === programExerciseId;
  // After getRide settled the active ride, so a ride that ran out reads as ended.
  const recent = liveRide ? null : await recentRide(userId, programExerciseId);
  return {
    // Planned sessions hold no ride mode yet (no column, no writer): D6 starts at the last ride.
    defaultMode: defaultRideMode({ plannedMode: null, lastMode, month: Number(toDateStr(today).slice(5, 7)) }),
    indoor: view("indoor"),
    outdoor: view("outdoor"),
    ftp: thresholds.ftp ?? null,
    lthr: thresholds.lthr_bike ?? null,
    liveRide,
    doneRide:
      recent && (recent.status === "finished" || recent.status === "ended_early")
        ? { endedEarly: recent.status === "ended_early", sessionOpen: recent.sessionOpen }
        : null,
  };
}

// ── After the ride (step 4): the results table and the summary ──────────────

export type RideAfterData = {
  rideId: number;
  sessionId: number;
  /** When the workout started: Ride again keeps it as the active workout's start. */
  sessionStart: string;
  /** The workout is still open: a one-exercise program's "Save the ride" finishes it in ride mode. */
  sessionOpen: boolean;
  /** A step the timeline ended has no row on the server yet (the app was closed when the ride ended). */
  unsaved: boolean;
  status: "finished" | "ended_early";
  plan: RidePlan;
  /** Per program set: the logged step, else what the ride's timeline says of it. */
  logs: Record<number, StepLog>;
  /** "Done 17:12 · Indoor trainer", "Ended early 16:40 · Outdoor". */
  doneLine: string;
  /** The user has Garmin, no fill stands or was undone and no step holds a Garmin value yet: "Waiting for your Garmin ride". */
  garminWaiting: boolean;
  /** The ride's Garmin fill, matches and stream numbers (4.8). */
  garmin: RideGarminView;
  /** An FTP test ride: the FTP it gives and whether it is saved (4.9); null on other rides. */
  ftpTest: RideFtpTest | null;
};

/** The logged steps of a session for these program sets. */
async function stepLogs(userId: string, sessionId: number, programSetIds: number[]): Promise<Record<number, StepLog>> {
  if (!programSetIds.length) return {};
  const rows = await db
    .select({
      programSetId: workoutSets.programSetId,
      status: workoutSets.stepStatus,
      isCompleted: workoutSets.isCompleted,
      durationSeconds: workoutSets.durationSeconds,
      targetOffsetW: workoutSets.targetOffsetW,
      extendedSeconds: workoutSets.extendedSeconds,
      avgPower: workoutSets.avgPower,
      avgHr: workoutSets.avgHr,
      maxHr: workoutSets.maxHr,
      avgCadence: workoutSets.avgCadence,
      avgSpeed: workoutSets.avgSpeed,
      distanceMeters: workoutSets.distanceMeters,
      climbM: workoutSets.climbM,
      rpe: workoutSets.rpe,
      sources: workoutSets.sources,
      // A treadmill run step's incline (docs/plans/run-logger.md, 4.7); the run summary reads it.
      inclinePercent: workoutSets.inclinePercent,
    })
    .from(workoutSets)
    .innerJoin(workoutSessions, eq(workoutSessions.id, workoutSets.sessionId))
    .where(and(eq(workoutSets.sessionId, sessionId), eq(workoutSessions.userId, userId), inArray(workoutSets.programSetId, programSetIds)));
  const out: Record<number, StepLog> = {};
  for (const { programSetId, status, isCompleted, ...r } of rows) {
    if (programSetId === null) continue;
    const st = status === "partial" || status === "skipped" ? status : status === "not_done" || !isCompleted ? "skipped" : "done";
    out[programSetId] = { ...r, status: st };
  }
  return out;
}

/**
 * The logged steps of a ride, by program set, with its timeline. A step the
 * timeline ended whose save has not reached the server yet shows what the
 * timeline says of it, so a reader never waits on the phone's queue.
 */
export async function rideStepLogs(
  userId: string,
  view: Pick<RideView, "plan" | "serverNow"> & { events: RideEventInput[]; ride: Pick<RideView["ride"], "id" | "sessionId" | "heartbeatAt"> },
): Promise<{ logs: Record<number, StepLog>; timeline: ReturnType<typeof rideTimeline>; unsaved: boolean }> {
  const timeline = rideTimeline(view.plan, view.events, view.serverNow, { heartbeatAt: view.ride.heartbeatAt });
  // Only the steps this ride ran: after Ride again (or Run again) the session still holds the earlier ride's rows of steps this one did not reach.
  // A Garmin fill that took every step from the activity (the app run far shorter than the watch) makes all planned steps this ride's.
  const ran = [...new Set([...timeline.steps.map((t) => t.programSetId), ...(await filledFromActivity(userId, view.ride.id))])];
  const logs = await stepLogs(userId, view.ride.sessionId, ran);
  let unsaved = false;
  // A treadmill run's step not saved yet shows its belt numbers (docs/plans/run-logger.md, 4.7).
  const belt = planSport(view.plan) === "run" && view.plan.mode === "indoor";
  for (const t of timeline.steps) {
    const row = logs[t.programSetId];
    // A row whose time the clock saved but not this ride's time is the earlier ride's (Ride again): this ride's step is not saved yet.
    // A row with no clock time (the assistant's, logged with no time) is this ride's, as is a status the assistant changed.
    const earlier = row && row.sources?.durationSeconds === "clock" && row.durationSeconds !== t.activeSeconds;
    if (row && !earlier) {
      // Its time is the ride's clock when the row has none.
      if (row.durationSeconds === null) logs[t.programSetId] = { ...row, durationSeconds: t.activeSeconds };
      continue;
    }
    unsaved = true;
    const b = belt ? beltResults(t) : {};
    logs[t.programSetId] = {
      status: t.status,
      durationSeconds: t.activeSeconds,
      targetOffsetW: t.offsetW,
      extendedSeconds: t.extendedSeconds,
      avgPower: null,
      avgHr: null,
      maxHr: null,
      avgCadence: null,
      avgSpeed: null,
      distanceMeters: null,
      climbM: null,
      rpe: null,
      sources: null,
      ...(b.distanceMeters !== undefined && { distanceMeters: b.distanceMeters, avgSpeed: b.avgSpeed ?? null, sources: { distanceMeters: "belt" as const, avgSpeed: "belt" as const } }),
      ...(b.inclinePercent !== undefined && { inclinePercent: b.inclinePercent }),
    };
  }
  return { logs, timeline, unsaved };
}

const MODE_LINE: Record<RideMode, string> = { indoor: "Indoor trainer", outdoor: "Outdoor" };

/**
 * The user's ride of this program exercise that ended in the last 12 hours,
 * with its logged steps: the results table and the summary read it. A step
 * whose save has not reached the server yet shows what the timeline says.
 */
export async function rideAfterView(userId: string, programExerciseId: number): Promise<RideAfterData | null> {
  const recent = await recentRide(userId, programExerciseId);
  if (!recent || (recent.status !== "finished" && recent.status !== "ended_early")) return null;
  const r = await getRide({ rideId: recent.id });
  if (!r.success || !r.data) return null;
  const view = r.data;
  const status = view.ride.status as RideAfterData["status"];
  const [{ logs, timeline, unsaved }, garmin, fill, { timeZone }, thresholds] = await Promise.all([
    rideStepLogs(userId, view),
    garminAllowedFor(userId),
    rideGarminView(userId, view.ride.id),
    getUserSettings(userId),
    thresholdValues(userId),
  ]);
  const endedAt = view.ride.endedAt ?? timeline.endedAt;
  const at = endedAt
    ? new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...(timeZone && { timeZone }) }).format(new Date(endedAt))
    : null;
  return {
    rideId: view.ride.id,
    sessionId: view.ride.sessionId,
    sessionStart: recent.sessionStart.toISOString(),
    sessionOpen: recent.sessionOpen,
    unsaved,
    status,
    plan: view.plan,
    logs,
    doneLine: [`${status === "ended_early" ? "Ended early" : "Done"}${at ? ` ${at}` : ""}`, MODE_LINE[view.plan.mode], ...(fill.state === "filled" ? ["from Garmin"] : [])].join(" · "),
    garminWaiting: garmin && fill.state === "none" && !fill.declined && !Object.values(logs).some((l) => Object.values(l.sources ?? {}).includes("garmin")),
    garmin: fill,
    ftpTest: await rideFtpTest(userId, { plan: view.plan, startedAt: view.ride.startedAt, timeZone }, logs, fill.stream?.numbers ?? null, thresholds.ftp ?? null),
  };
}

/** As ACTIVE_WORKOUT_TTL_MS (src/contexts/workout-session-context.tsx), a client module the server cannot read values from. */
const OPEN_WORKOUT_MS = 8 * 60 * 60 * 1000;

/**
 * "Log by hand" with no ride: the plan in the chosen mode, and the steps
 * already logged to the user's open workout of this program (started in the
 * last 8 hours, as the active workout lasts), so a second visit shows them.
 */
export async function handResultsView(
  userId: string,
  programId: number,
  name: string,
  sets: (StepRow & { id: number })[],
  mode: RideMode,
): Promise<{ plan: RidePlan; logs: Record<number, StepLog>; sessionId: number | null; sessionStart: string | null } | null> {
  const rows = sets.filter((s) => s.stepKind != null).sort((a, b) => a.setNumber - b.setNumber || a.id - b.id);
  if (!rows.length) return null;
  const built = buildWorkout(rows, { sport: "bike", name });
  const tree = "workout" in built ? parseWorkout(built.workout) : null;
  if (!tree?.ok) return null;
  const plan = buildRidePlan(tree.workout, rows.map((r) => r.id), await thresholdValues(userId), mode);
  const [open] = await db
    .select({ id: workoutSessions.id, startTime: workoutSessions.startTime })
    .from(workoutSessions)
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.programId, programId),
        eq(workoutSessions.isCompleted, false),
        gt(workoutSessions.startTime, new Date(Date.now() - OPEN_WORKOUT_MS)),
      ),
    )
    .orderBy(desc(workoutSessions.startTime))
    .limit(1);
  const logs = open ? await stepLogs(userId, open.id, plan.steps.map((s) => s.programSetId)) : {};
  return { plan, logs, sessionId: open?.id ?? null, sessionStart: open?.startTime.toISOString() ?? null };
}
