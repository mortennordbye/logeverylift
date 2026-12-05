"use server";

import { db } from "@/db";
import { exercises, programs, workoutSessions, workoutSets } from "@/db/schema";
import { ForbiddenError, assertOwner, requireSession } from "@/lib/utils/session";
import { learnWeightStacks } from "@/lib/weight-stack-learning";
import {
  completeWorkoutSessionSchema,
  createWorkoutSessionSchema,
  isSessionResumableSchema,
} from "@/lib/validators/workout";
import type { ActionResult, ExportedSessions, WorkoutSession } from "@/types/workout";
import { and, asc, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { livePrograms } from "@/lib/plan-live";
import { startablePlannedId } from "@/lib/planned-sessions";
import { endRidesOfFinishedSession } from "@/lib/ride-settle";
import { queueWorkoutCheck } from "@/lib/coach/jobs";
import { revalidatePath } from "next/cache";

/**
 * Close the user's open sessions started before `olderThan`, which both
 * sweeps below call. Each ends at its last logged set, not now, so a
 * forgotten workout does not last 11 hours; a session with no sets yet ends
 * at its start, with no duration.
 *
 * It never deletes. A session with no sets on the server may still have its
 * sets in the phone's offline queue (started online, logged offline, app
 * killed), and the queue replays them after this runs on the home render;
 * deleting the session would make every replayed set fail its ownership
 * check and be dropped. Empty sessions are left out of the weekly sync's
 * adherence instead (cycleAdaptationSignals), and old ones are removed only
 * by the owner-run scripts/cleanup-ghost-sessions.ts. Returns the ids closed.
 *
 * Not exported: every export of a "use server" file is a callable action.
 */
async function closeStaleSessions(userId: string, olderThan: Date): Promise<number[]> {
  const closed = await db
    .update(workoutSessions)
    .set({
      isCompleted: true,
      endTime: sql`GREATEST(${workoutSessions.startTime}, COALESCE((SELECT MAX(${workoutSets.createdAt}) FROM ${workoutSets} WHERE ${workoutSets.sessionId} = ${workoutSessions.id}), ${workoutSessions.startTime}))`,
    })
    .where(
      and(
        eq(workoutSessions.userId, userId),
        eq(workoutSessions.isCompleted, false),
        lt(workoutSessions.startTime, olderThan),
      ),
    )
    .returning({ id: workoutSessions.id });
  return closed.map((c) => c.id);
}

export async function createWorkoutSession(
  data: unknown,
): Promise<ActionResult<WorkoutSession>> {
  const auth = await requireSession();

  const validation = createWorkoutSessionSchema.safeParse(data);
  if (!validation.success) {
    return {
      success: false,
      error: "Invalid input data",
      fieldErrors: validation.error.flatten().fieldErrors,
    };
  }

  try {
    const { date, startTime, notes, programId, intendedDate } = validation.data;
    if (programId != null) {
      const [program] = await db
        .select({ id: programs.id })
        .from(programs)
        .where(and(eq(programs.id, programId), eq(programs.userId, auth.user.id), livePrograms));
      if (!program) return { success: false, error: "Program not found" };
    }
    const plannedSessionId = await startablePlannedId(auth.user.id, validation.data.plannedSessionId, programId);

    // Sweep orphaned open sessions for this user. Without this, a user who
    // closes the tab mid-workout leaves a `isCompleted=false` row that
    // lingers forever; subsequent `createWorkoutSession` calls compound the
    // mess. Bound to >1h to avoid clobbering a legitimate concurrent start.
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    const swept = await closeStaleSessions(auth.user.id, oneHourAgo);
    for (const id of swept) await learnWeightStacks(id, auth.user.id);

    // A workout already open on this program is resumed, not doubled. A
    // fresh sign-in (or a second phone) has no stored session, so its workout
    // page asks for a new one while the open one is still going.
    if (programId != null) {
      const [open] = await db
        .select()
        .from(workoutSessions)
        .where(
          and(
            eq(workoutSessions.userId, auth.user.id),
            eq(workoutSessions.programId, programId),
            eq(workoutSessions.isCompleted, false),
            eq(workoutSessions.source, "app"),
          ),
        )
        .orderBy(desc(workoutSessions.startTime))
        .limit(1);
      if (open) return { success: true, data: open };
    }

    const [session] = await db
      .insert(workoutSessions)
      .values({
        userId: auth.user.id,
        date,
        startTime: startTime ? new Date(startTime) : new Date(),
        notes,
        programId,
        intendedDate,
        plannedSessionId,
        isCompleted: false,
      })
      .returning();

    // There is no `/workout` route — the workout screen lives at
    // /programs/[id]/workout. Revalidating the old path invalidated nothing,
    // which is why callers had to fall back to router.refresh().
    if (programId != null) {
      revalidatePath(`/programs/${programId}/workout`);
    }
    return { success: true, data: session };
  } catch (error) {
    console.error("[createWorkoutSession] failed", error);
    return { success: false, error: "Failed to create workout session." };
  }
}

/**
 * Confirms a session id restored from localStorage still points at a live
 * session the caller owns for this program.
 *
 * The client keeps `activeWorkout.sessionId` across reloads and restores it
 * without asking the server. If that row is gone — deleted from history, or the
 * database restored underneath a running client — every later set write fails
 * its ownership check and the user is stuck on "Set didn't save" with no way
 * out but clearing site data.
 *
 * `data: false` means "definitely dead, replace it". A failed result means the
 * check itself didn't complete (offline, server down) and the caller must keep
 * the session it has.
 */
export async function isSessionResumable(
  data: unknown,
): Promise<ActionResult<boolean>> {
  const auth = await requireSession();

  const validation = isSessionResumableSchema.safeParse(data);
  if (!validation.success) {
    return { success: false, error: "Invalid input data" };
  }

  try {
    const [row] = await db
      .select({ id: workoutSessions.id })
      .from(workoutSessions)
      .where(
        and(
          eq(workoutSessions.id, validation.data.sessionId),
          eq(workoutSessions.userId, auth.user.id),
          eq(workoutSessions.programId, validation.data.programId),
          eq(workoutSessions.isCompleted, false),
        ),
      )
      .limit(1);
    return { success: true, data: row != null };
  } catch (error) {
    console.error("[isSessionResumable] failed", error);
    return { success: false, error: "Failed to verify workout session" };
  }
}

export async function completeWorkoutSession(
  data: unknown,
): Promise<ActionResult<WorkoutSession>> {
  const auth = await requireSession();

  const validation = completeWorkoutSessionSchema.safeParse(data);
  if (!validation.success) {
    return {
      success: false,
      error: "Invalid input data",
      fieldErrors: validation.error.flatten().fieldErrors,
    };
  }

  try {
    const { sessionId, endTime, notes, feeling } = validation.data;

    const [existing] = await db
      .select({ userId: workoutSessions.userId, isCompleted: workoutSessions.isCompleted })
      .from(workoutSessions)
      .where(eq(workoutSessions.id, sessionId));
    assertOwner(existing, auth.user.id);

    const [session] = await db
      .update(workoutSessions)
      .set({
        endTime: endTime ? new Date(endTime) : new Date(),
        notes,
        feeling,
        isCompleted: true,
      })
      .where(eq(workoutSessions.id, sessionId))
      .returning();

    // Logging a day the cycle already auto-completed replaces the auto row, so
    // the day isn't counted twice: the auto row of this program and day, and
    // the one of the planned session this workout was started for.
    if (session.programId != null || session.plannedSessionId != null) {
      await db
        .delete(workoutSessions)
        .where(
          and(
            eq(workoutSessions.userId, auth.user.id),
            eq(workoutSessions.source, "auto"),
            or(
              session.programId != null
                ? and(eq(workoutSessions.programId, session.programId), eq(workoutSessions.date, session.date))
                : undefined,
              session.plannedSessionId != null ? eq(workoutSessions.plannedSessionId, session.plannedSessionId) : undefined,
            ),
          ),
        );
    }

    // Once per session: finishing it again must not undo a forget.
    if (!existing.isCompleted) await learnWeightStacks(sessionId, auth.user.id);

    // A ride still live on this workout ends now (4.3): its done steps stay,
    // its alerts go, and the next workout can ride. A failure here does not
    // undo the finish: the next read of the ride ends it (settle).
    try {
      await endRidesOfFinishedSession(auth.user.id, sessionId);
    } catch {
      console.error("[completeWorkoutSession] ride_end_failed", { sessionId });
    }

    // The adaptive coach checks the workout 30 minutes from now (admins with
    // the API key only; docs/plans/adaptive-coach.md). Never throws.
    if (!existing.isCompleted) await queueWorkoutCheck(auth.user.id, sessionId);

    // Session detail lives at /history/[sessionId]; `/workout` does not exist.
    revalidatePath(`/history/${sessionId}`);
    revalidatePath("/history");
    return { success: true, data: session };
  } catch (e) {
    if (e instanceof ForbiddenError) return { success: false, error: e.message };
    console.error("[completeWorkoutSession] failed", e);
    return { success: false, error: "Failed to complete workout session." };
  }
}

/**
 * Failsafe: auto-complete the current user's workout sessions that have been
 * left open (isCompleted=false) for more than 10 hours. A user who forgets to
 * tap "Finish" — or whose tab was evicted mid-workout — would otherwise leave a
 * row open indefinitely. Logged sets are kept; see closeStaleSessions for how
 * the session is closed.
 *
 * Called on home-screen load so it runs without needing a new workout to start
 * (the createWorkoutSession sweep only fires on the next start).
 */
export async function closeStaleOpenSessions(): Promise<void> {
  const auth = await requireSession();
  try {
    const tenHoursAgo = new Date(Date.now() - 10 * 60 * 60 * 1000);
    const closed = await closeStaleSessions(auth.user.id, tenHoursAgo);
    for (const id of closed) await learnWeightStacks(id, auth.user.id);
  } catch (e) {
    console.error("[closeStaleOpenSessions] failed", e);
  }
}

type LastSession = {
  feeling: string | null;
  notes: string | null;
  date: string;
  durationMinutes: number;
};

export async function getLastCompletedSession(
  programId: number,
): Promise<ActionResult<LastSession | null>> {
  const auth = await requireSession();
  try {
    const session = await db.query.workoutSessions.findFirst({
      where: (s, { eq, and }) =>
        and(
          eq(s.userId, auth.user.id),
          eq(s.programId, programId),
          eq(s.isCompleted, true),
        ),
      orderBy: (s, { desc }) => [desc(s.startTime)],
    });
    if (!session) return { success: true, data: null };
    const durationMinutes =
      session.endTime && session.startTime
        ? Math.max(1, Math.round((session.endTime.getTime() - session.startTime.getTime()) / 60000))
        : 0;
    return {
      success: true,
      data: {
        feeling: session.feeling ?? null,
        notes: session.notes ?? null,
        date: session.date,
        durationMinutes,
      },
    };
  } catch (error) {
    console.error("[getLastCompletedSession] failed", error);
    return { success: false, error: "Failed to fetch last session" };
  }
}

/**
 * Bulk export of every completed session + its sets for the authenticated user.
 * The client renders this as a JSON download for backup / analysis / migration
 * to another tool. Mirrors the program export pattern in actions/programs.ts.
 */
export async function exportAllSessions(): Promise<ActionResult<ExportedSessions>> {
  const auth = await requireSession();
  const userId = auth.user.id;
  try {
    const sessions = await db
      .select({
        id: workoutSessions.id,
        date: workoutSessions.date,
        startTime: workoutSessions.startTime,
        endTime: workoutSessions.endTime,
        notes: workoutSessions.notes,
        feeling: workoutSessions.feeling,
        readiness: workoutSessions.readiness,
        programName: programs.name,
      })
      .from(workoutSessions)
      // plan-read: includes deleted (history keeps the name of a deleted program)
      .leftJoin(programs, eq(workoutSessions.programId, programs.id))
      .where(
        and(
          eq(workoutSessions.userId, userId),
          eq(workoutSessions.isCompleted, true),
        ),
      )
      .orderBy(desc(workoutSessions.startTime));

    if (sessions.length === 0) {
      return {
        success: true,
        data: { version: 1, exportedAt: new Date().toISOString(), sessions: [] },
      };
    }

    const sessionIds = sessions.map((s) => s.id);
    const setsAll = await db
      .select({
        sessionId: workoutSets.sessionId,
        exerciseName: exercises.name,
        setNumber: workoutSets.setNumber,
        targetReps: workoutSets.targetReps,
        actualReps: workoutSets.actualReps,
        weightKg: workoutSets.weightKg,
        durationSeconds: workoutSets.durationSeconds,
        distanceMeters: workoutSets.distanceMeters,
        inclinePercent: workoutSets.inclinePercent,
        heartRateZone: workoutSets.heartRateZone,
        rpe: workoutSets.rpe,
        restTimeSeconds: workoutSets.restTimeSeconds,
        isCompleted: workoutSets.isCompleted,
      })
      .from(workoutSets)
      .innerJoin(exercises, eq(workoutSets.exerciseId, exercises.id))
      .where(inArray(workoutSets.sessionId, sessionIds))
      .orderBy(asc(workoutSets.sessionId), asc(workoutSets.setNumber));

    const setsBySession = new Map<number, ExportedSessions["sessions"][number]["sets"]>();
    for (const r of setsAll) {
      const list = setsBySession.get(r.sessionId) ?? [];
      list.push({
        exerciseName: r.exerciseName,
        setNumber: r.setNumber,
        targetReps: r.targetReps ?? null,
        actualReps: r.actualReps,
        weightKg: Number(r.weightKg),
        durationSeconds: r.durationSeconds ?? null,
        distanceMeters: r.distanceMeters ?? null,
        inclinePercent: r.inclinePercent ?? null,
        heartRateZone: r.heartRateZone ?? null,
        rpe: r.rpe ?? null,
        restTimeSeconds: r.restTimeSeconds,
        isCompleted: r.isCompleted,
      });
      setsBySession.set(r.sessionId, list);
    }

    return {
      success: true,
      data: {
        version: 1,
        exportedAt: new Date().toISOString(),
        sessions: sessions.map((s) => ({
          id: s.id,
          date: s.date,
          startTime: s.startTime.toISOString(),
          endTime: s.endTime ? s.endTime.toISOString() : null,
          notes: s.notes ?? null,
          feeling: s.feeling ?? null,
          readiness: s.readiness ?? null,
          programName: s.programName ?? null,
          sets: setsBySession.get(s.id) ?? [],
        })),
      },
    };
  } catch (error) {
    console.error("[exportAllSessions] failed", error);
    return { success: false, error: "Failed to export sessions" };
  }
}

/**
 * Record the user's pre-workout readiness score (1–5) on the active session.
 * Called once when the user responds to the readiness check-in sheet.
 */
export async function setSessionReadiness(
  sessionId: number,
  readiness: number,
): Promise<ActionResult<undefined>> {
  const auth = await requireSession();

  if (!Number.isInteger(readiness) || readiness < 1 || readiness > 5) {
    return { success: false, error: "Readiness must be an integer between 1 and 5" };
  }
  try {
    const [existing] = await db
      .select({ userId: workoutSessions.userId })
      .from(workoutSessions)
      .where(eq(workoutSessions.id, sessionId));
    assertOwner(existing, auth.user.id);

    await db
      .update(workoutSessions)
      .set({ readiness })
      .where(eq(workoutSessions.id, sessionId));
    return { success: true, data: undefined };
  } catch (e) {
    if (e instanceof ForbiddenError) return { success: false, error: e.message };
    console.error("[setSessionReadiness] failed", e);
    return { success: false, error: "Failed to set readiness" };
  }
}
