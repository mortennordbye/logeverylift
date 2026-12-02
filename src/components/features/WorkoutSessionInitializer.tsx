"use client";

import { useSearchParams } from "next/navigation";
import { useEffect } from "react";
import { ACTIVE_WORKOUT_TTL_MS, useWorkoutSession } from "@/contexts/workout-session-context";
import { createWorkoutSession, isSessionResumable } from "@/lib/actions/workout-sessions";
import { getActiveSessionCompletedProgramSetIds } from "@/lib/actions/workout-sets";
import { localDateStr } from "@/lib/utils/user-date";

/**
 * The session this page load already checked or started. Each workout page
 * mounts the initializer, so a later page of the same workout skips the
 * server round trip.
 */
let checkedSessionId: number | null = null;
/**
 * The program a new session is being created for. A tap to the next page can
 * mount the initializer again before the first create answers; without this
 * it would create a second session.
 */
let startingProgramId: number | null = null;

/**
 * Mounted on every page under /programs/[id]/workout/* (WorkoutSessionStart)
 * — including deep links straight to an exercise — so a workout session
 * exists for the visited program. Without this, deep links would
 * inherit a stale session from a different program (or none at all), and
 * `logWorkoutSet` would silently fail when the user tapped a set.
 */
export function WorkoutSessionInitializer({
  programId,
  timeZone,
  planVersion,
  startNew = true,
}: {
  programId: number;
  /** The user's stored zone; null dates the session in the phone's zone. */
  timeZone: string | null;
  /** The program's version now; kept for a new workout as the version it started on. */
  planVersion: number | null;
  /**
   * False on a page that only shows a finished ride or run: it resumes an
   * open workout but never starts one, so opening a summary leaves no empty
   * workout behind.
   */
  startNew?: boolean;
}) {
  const workoutSession = useWorkoutSession();
  const hydrateCompletedSetIds = workoutSession?.hydrateCompletedSetIds;
  const completedSetsMark = workoutSession?.completedSetsMark;
  const sessionId = workoutSession?.sessionId ?? null;
  // Set when arriving via a "Make up" prompt (?makeup=YYYY-MM-DD): the original
  // missed day this session is making up for. Validated YYYY-MM-DD only.
  const searchParams = useSearchParams();
  const makeupParam = searchParams.get("makeup");
  const intendedDate = makeupParam && /^\d{4}-\d{2}-\d{2}$/.test(makeupParam)
    ? makeupParam
    : undefined;
  // Set when started for one of several sessions of a day (?planned=<id>,
  // docs/plans/sessions.md, 3.3). The server keeps it only if it is the
  // user's and on this program.
  const plannedParam = searchParams.get("planned");
  const plannedSessionId = plannedParam && /^\d+$/.test(plannedParam) ? Number(plannedParam) : undefined;

  // Rehydrate completed-set toggles from the server once the session id is
  // known. `completedSetIds` lives only in React state; if iOS evicted the
  // PWA's JS context while backgrounded, localStorage restores the session
  // but the toggles would otherwise come back empty and the workout would
  // look reset even though the DB still has the rows.
  useEffect(() => {
    if (sessionId == null || !hydrateCompletedSetIds || !completedSetsMark) return;
    let ignore = false;
    const pull = async () => {
      // A set tapped while this is in flight is not in the answer.
      const since = completedSetsMark();
      // A Server Action rejects (rather than returning an error) when the
      // request never reaches the server — offline, or the fetch is cut off by
      // a navigation. Keep the toggles we have; the next foreground re-pulls.
      const result = await getActiveSessionCompletedProgramSetIds(sessionId).catch(() => null);
      if (ignore || !result?.success) return;
      hydrateCompletedSetIds(new Set(result.data), since);
    };
    void pull();
    // Re-pull whenever the app returns to the foreground. After a long iOS
    // background the JS context can be evicted, leaving completedSetIds empty
    // until this fires — without it the workout looks reset even though the DB
    // still holds the rows. pageshow/focus cover standalone-PWA cases where
    // visibilitychange doesn't fire.
    const onVisible = () => { if (document.visibilityState === 'visible') void pull(); };
    const onResume = () => { void pull(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onResume);
    window.addEventListener('focus', onResume);
    return () => {
      ignore = true;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onResume);
      window.removeEventListener('focus', onResume);
    };
  }, [sessionId, hydrateCompletedSetIds, completedSetsMark]);

  useEffect(() => {
    const raw = localStorage.getItem("activeWorkout");
    let storedProgramId: number | null = null;
    let storedStart: string | null = null;
    let storedSessionId: number | null = null;
    let storedPlanVersion: number | null = null;
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as {
          programId: number;
          startTime: string;
          sessionId: number | null;
          planVersion?: number | null;
        };
        storedProgramId = parsed.programId;
        storedStart = parsed.startTime;
        storedSessionId = parsed.sessionId;
        storedPlanVersion = parsed.planVersion ?? null;
      } catch {
        // fall through and re-init
      }
    }

    // Drop a session that's been around longer than the activity window —
    // mirrors the rule in workout-session-context.tsx.
    if (storedStart != null && Date.now() - new Date(storedStart).getTime() > ACTIVE_WORKOUT_TTL_MS) {
      localStorage.removeItem("activeWorkout");
      localStorage.removeItem("restTimerEnds");
      localStorage.removeItem("workoutOverrides");
      localStorage.removeItem("workoutReadiness");
      storedProgramId = null;
      storedStart = null;
      storedSessionId = null;
    }

    const startFreshSession = async () => {
      if (startingProgramId === programId) return;
      startingProgramId = programId;
      const startTime = new Date();
      // Unreachable server: leave the session unset, and the next mount of the
      // workout layout tries again.
      const result = await createWorkoutSession({
        // The day in the user's zone, the same day the server calls today.
        date: localDateStr(startTime, timeZone),
        startTime: startTime.toISOString(),
        programId,
        intendedDate,
        ...(plannedSessionId != null && { plannedSessionId }),
      }).catch(() => null);
      startingProgramId = null;
      if (result?.success) {
        checkedSessionId = result.data.id;
        workoutSession?.setActiveWorkout(
          programId,
          // The server's start: an open workout it resumed started earlier.
          new Date(result.data.startTime).toISOString(),
          result.data.id,
          planVersion,
        );
      }
    };

    // Same program as last time — restore without a new DB session.
    if (
      storedProgramId === programId &&
      storedSessionId != null &&
      storedStart != null
    ) {
      // Restore first so the next tap isn't gated on a round trip, then confirm
      // the row is actually still there. A stored id can outlive its session
      // (deleted from history, database restored), and a dead one makes every
      // set write fail its ownership check with no way for the user to recover.
      // Only a definite `false` replaces it — a failed check means offline or
      // server down, where the session we have is the best we've got.
      const sessionId = storedSessionId;
      const start = storedStart;
      // The version the workout started on, not today's: a resumed workout
      // keeps comparing against the plan it was shown.
      const restore = () => workoutSession?.setActiveWorkout(programId, start, sessionId, storedPlanVersion);
      if (sessionId === checkedSessionId) {
        restore();
        return;
      }
      // A page that starts no workout restores only once the check says the
      // session is open, so a done one never shows as in progress.
      if (startNew) restore();
      void (async () => {
        const check = await isSessionResumable({ sessionId, programId }).catch(() => null);
        if (!check?.success) {
          if (!startNew) restore();
          return;
        }
        if (check.data) {
          checkedSessionId = sessionId;
          if (!startNew) restore();
        } else if (startNew) {
          await startFreshSession();
        } else {
          workoutSession?.clearActiveWorkout();
        }
      })();
      return;
    }

    // Already initialized for this program in-memory.
    if (
      workoutSession?.sessionId != null &&
      workoutSession.programId === programId
    ) {
      return;
    }

    // Different program (or none) — start a fresh session.
    if (startNew) void startFreshSession();
    // startNew too: a summary (no start) links to its exercise's start screen (Run again), the same component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [programId, startNew]);

  return null;
}
