"use client";
import { setSessionReadiness } from "@/lib/actions/workout-sessions";
import { currentUserSettings } from "@/contexts/user-settings-context";
import { requestNotificationPermission, sendNotification } from "@/lib/notifications";
import { REST_DONE_FALLBACK, REST_DONE_TITLE } from "@/lib/utils/rest-alert";
import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";

export type SetOverride = {
  targetReps: number;
  weightKg: number;
  durationSeconds?: number;
  /** Prep time (seconds) before the timed countdown; 0 = explicitly none. */
  startDelaySeconds?: number;
  distanceMeters?: number;
  /** Free-text per-set note captured in SetEditView; flushed on logWorkoutSet. */
  notes?: string | null;
  /** Set was taken to failure — logs isFailed and forces RIR 0. */
  isFailed?: boolean;
  /**
   * Reps actually achieved. Set by the miss sheet and by the set editor's reps
   * field during a workout; absent means "the target, as claimed by the tap".
   * Independent of isFailed: coming up short is not the same as going to
   * failure, and only the second one implies RIR 0.
   */
  actualReps?: number;
  /** Target hit and it felt easy — asks next session's suggestion to bump the load. */
  wasEasy?: boolean;
  /** Reps In Reserve the user logged for this set (0 = to failure, 5 = 5+). */
  rir?: number;
};

const STORAGE_KEY = "activeWorkout";

/**
 * How long a stored active workout stays resumable. Shared with
 * WorkoutSessionInitializer, which drops the same stored session; two copies
 * of this number had already drifted apart in their comments.
 */
export const ACTIVE_WORKOUT_TTL_MS = 8 * 60 * 60 * 1000;
const REST_TIMERS_KEY = "restTimerEnds";
const OVERRIDES_KEY = "workoutOverrides";
const READINESS_KEY = "workoutReadiness";

type WorkoutSessionContextValue = {
  sessionId: number | null;
  overrides: Record<number, SetOverride>;
  setOverride: (setId: number, data: SetOverride) => void;
  clearOverrides: () => void;
  /** Forget one set's override: the set was deleted from the plan, so the finish has nothing to write to it. */
  removeOverride: (setId: number) => void;
  completedSetIds: Set<number>;
  addCompletedSet: (id: number) => void;
  removeCompletedSet: (id: number) => void;
  /** How many toggles were made so far; pass it to hydrateCompletedSetIds. */
  completedSetsMark: () => number;
  hydrateCompletedSetIds: (ids: Set<number>, since: number) => void;
  restTimerEnds: Record<number, number>;
  /** `body` names the next set for the notification: null when none follows, left out to keep the one given before (a changed rest time). */
  setRestTimerEnd: (setId: number, endMs: number, body?: string | null) => void;
  clearRestTimerEnd: (setId: number) => void;
  lastWorkoutPath: string | null;
  updateLastWorkoutPath: (path: string) => void;
  programId: number | null;
  startTime: string | null;
  workoutPath: string | null;
  setActiveWorkout: (programId: number, startTime: string, sessionId?: number, planVersion?: number | null) => void;
  /**
   * The program's version when the workout started. The finish flush sends it
   * so the server can tell a plan changed in the meantime (T9). Null for a
   * workout started before this was stored.
   */
  planVersion: number | null;
  clearActiveWorkout: () => void;
  /**
   * False until the mount effect has restored the session, rest timers and
   * overrides from localStorage. Child effects and state initialisers run
   * before that effect, so anything that seeds local state from `overrides`
   * has to wait for this (see SetEditView).
   */
  restored: boolean;
  /** Pre-workout readiness (1=Drained → 5=Excellent). Null until the user answers. */
  readiness: number | null;
  confirmReadiness: (level: number) => void;
};

const WorkoutSessionContext = createContext<WorkoutSessionContextValue | null>(null);

export function WorkoutSessionProvider({ children }: { children: React.ReactNode }) {
  const [sessionId, setSessionId] = useState<number | null>(null);
  const [overrides, setOverrides] = useState<Record<number, SetOverride>>({});
  const [completedSetIds, setCompletedSetIds] = useState<Set<number>>(new Set());
  const [restTimerEnds, setRestTimerEnds] = useState<Record<number, number>>({});
  const [lastWorkoutPath, setLastWorkoutPath] = useState<string | null>(null);
  const restTimeoutRefs = useRef<Record<number, ReturnType<typeof setTimeout>>>({});
  // The next set of each running rest, for its notification. Not kept over a reload: the plain line is used then.
  const restBodies = useRef<Record<number, string>>({});
  const [programId, setProgramId] = useState<number | null>(null);
  const [planVersion, setPlanVersion] = useState<number | null>(null);
  const [startTime, setStartTime] = useState<string | null>(null);
  const [workoutPath, setWorkoutPath] = useState<string | null>(null);
  const [readiness, setReadinessState] = useState<number | null>(null);
  const [restored, setRestored] = useState(false);

  useEffect(() => {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      try {
        const { programId: pid, startTime: st, sessionId: sid, planVersion: pv } = JSON.parse(raw) as {
          programId: number;
          startTime: string;
          sessionId: number | null;
          planVersion?: number | null;
        };
        // Discard stale sessions: they would show a wildly incorrect elapsed
        // timer with no way to resume meaningfully.
        const ageMs = Date.now() - new Date(st).getTime();
        if (ageMs > ACTIVE_WORKOUT_TTL_MS) {
          localStorage.removeItem(STORAGE_KEY);
          localStorage.removeItem(REST_TIMERS_KEY);
          localStorage.removeItem(OVERRIDES_KEY);
          localStorage.removeItem(READINESS_KEY);
        } else {
          // eslint-disable-next-line react-hooks/set-state-in-effect -- restoring active session from localStorage on mount
          setProgramId(pid);
          setStartTime(st);
          setWorkoutPath(`/programs/${pid}/workout`);
          if (sid != null) setSessionId(sid);
          setPlanVersion(pv ?? null);
        }
      } catch {
        localStorage.removeItem(STORAGE_KEY);
      }
    }
    const rawTimers = localStorage.getItem(REST_TIMERS_KEY);
    if (rawTimers) {
      try {
        setRestTimerEnds(JSON.parse(rawTimers) as Record<number, number>);
      } catch {
        localStorage.removeItem(REST_TIMERS_KEY);
      }
    }
    const rawOverrides = localStorage.getItem(OVERRIDES_KEY);
    if (rawOverrides) {
      try {
        setOverrides(JSON.parse(rawOverrides) as Record<number, SetOverride>);
      } catch {
        localStorage.removeItem(OVERRIDES_KEY);
      }
    }
    const rawReadiness = localStorage.getItem(READINESS_KEY);
    if (rawReadiness) {
      const parsed = parseInt(rawReadiness, 10);
      if (!isNaN(parsed)) setReadinessState(parsed);
    }
    setRestored(true);
  }, []);

  // Schedule/cancel notification timeouts whenever restTimerEnds changes
  useEffect(() => {
    const refs = restTimeoutRefs.current;

    // Schedule new timers
    Object.entries(restTimerEnds).forEach(([id, endMs]) => {
      const setId = Number(id);
      if (refs[setId] !== undefined) return; // already scheduled
      const delay = endMs - Date.now();
      if (delay <= 0) return;
      refs[setId] = setTimeout(() => {
        // The Rest timer switch in Settings, read when the rest ends.
        if (currentUserSettings().restAlerts) sendNotification(REST_DONE_TITLE, restBodies.current[setId] ?? REST_DONE_FALLBACK);
        delete refs[setId];
      }, delay);
    });

    // Cancel timeouts for removed entries
    Object.keys(refs).forEach((id) => {
      const setId = Number(id);
      if (restTimerEnds[setId] === undefined) {
        clearTimeout(refs[setId]);
        delete refs[setId];
        delete restBodies.current[setId];
      }
    });
  }, [restTimerEnds]);

  const setOverride = (setId: number, data: SetOverride) =>
    setOverrides((prev) => {
      const next = { ...prev, [setId]: data };
      localStorage.setItem(OVERRIDES_KEY, JSON.stringify(next));
      return next;
    });

  const removeOverride = (setId: number) =>
    setOverrides((prev) => {
      if (!(setId in prev)) return prev;
      const next = { ...prev };
      delete next[setId];
      localStorage.setItem(OVERRIDES_KEY, JSON.stringify(next));
      return next;
    });

  const clearOverrides = () => {
    localStorage.removeItem(OVERRIDES_KEY);
    setOverrides({});
    setCompletedSetIds(new Set());
  };

  // Every toggle made on this phone, in order. A pull from the server answers
  // with what was saved when it ran, so a toggle made while the pull was in
  // flight is missing from its answer; hydrateCompletedSetIds replays these.
  const toggles = useRef<{ id: number; done: boolean }[]>([]);

  const addCompletedSet = (id: number) => {
    toggles.current.push({ id, done: true });
    setCompletedSetIds((prev) => new Set(prev).add(id));
  };

  const removeCompletedSet = (id: number) => {
    toggles.current.push({ id, done: false });
    setCompletedSetIds((prev) => {
      const s = new Set(prev);
      s.delete(id);
      return s;
    });
  };

  const completedSetsMark = useCallback(() => toggles.current.length, []);

  // Replace the whole set, used to seed from the server on workout-page mount
  // (the JS context may have been evicted while the PWA was backgrounded, in
  // which case localStorage restores the session but completedSetIds is empty).
  // `since` is completedSetsMark() from when the pull started: the toggles
  // made after it go on top of the server's answer.
  const hydrateCompletedSetIds = useCallback((ids: Set<number>, since: number) => {
    const later = toggles.current.slice(since);
    setCompletedSetIds(() => {
      const s = new Set(ids);
      for (const t of later) {
        if (t.done) s.add(t.id);
        else s.delete(t.id);
      }
      return s;
    });
  }, []);

  const setRestTimerEnd = (setId: number, endMs: number, body?: string | null) => {
    if (body === null) delete restBodies.current[setId];
    else if (body !== undefined) restBodies.current[setId] = body;
    // Cancel any existing notification timeout so it can be rescheduled at the new end time
    const existing = restTimeoutRefs.current[setId];
    if (existing !== undefined) {
      clearTimeout(existing);
      delete restTimeoutRefs.current[setId];
    }
    setRestTimerEnds((prev) => {
      const next = { ...prev, [setId]: endMs };
      localStorage.setItem(REST_TIMERS_KEY, JSON.stringify(next));
      return next;
    });
  };

  const clearRestTimerEnd = (setId: number) => {
    delete restBodies.current[setId];
    setRestTimerEnds((prev) => {
      const next = { ...prev };
      delete next[setId];
      localStorage.setItem(REST_TIMERS_KEY, JSON.stringify(next));
      return next;
    });
  };

  const setActiveWorkout = (pid: number, st: string, sid?: number, pv?: number | null) => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ programId: pid, startTime: st, sessionId: sid ?? null, planVersion: pv ?? null }),
    );
    setProgramId(pid);
    setPlanVersion(pv ?? null);
    setStartTime(st);
    setWorkoutPath(`/programs/${pid}/workout`);
    if (sid != null) setSessionId(sid);
    void requestNotificationPermission();
  };

  const updateLastWorkoutPath = (path: string) => setLastWorkoutPath(path);

  const confirmReadiness = (level: number) => {
    setReadinessState(level);
    localStorage.setItem(READINESS_KEY, String(level));
    // Persist to DB asynchronously (non-blocking).
    //
    // Retried once, and never left unhandled: confirming readiness is followed
    // immediately by moving into the workout, and a reload or app-close in that
    // window cancels the in-flight request. The rejection surfaced as an
    // unhandled "TypeError: Load failed" (Sentry sees it as a page error), and
    // the value was lost server-side while localStorage still had it — so the
    // session looked answered but progression's readiness modulation, which
    // reads workout_sessions.readiness, silently stopped applying for it.
    if (sessionId != null) {
      const persist = () => setSessionReadiness(sessionId, level);
      void persist()
        .catch(persist)
        .catch(() => {
          console.warn("[confirmReadiness] readiness not persisted", { sessionId });
        });
    }
  };

  const clearActiveWorkout = () => {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(REST_TIMERS_KEY);
    localStorage.removeItem(OVERRIDES_KEY);
    localStorage.removeItem(READINESS_KEY);
    // Cancel all pending notification timeouts
    Object.values(restTimeoutRefs.current).forEach(clearTimeout);
    restTimeoutRefs.current = {};
    setProgramId(null);
    setPlanVersion(null);
    setStartTime(null);
    setWorkoutPath(null);
    setSessionId(null);
    setRestTimerEnds({});
    setLastWorkoutPath(null);
    setReadinessState(null);
    clearOverrides();
  };

  return (
    <WorkoutSessionContext.Provider
      value={{
        sessionId,
        restored,
        overrides,
        setOverride,
        clearOverrides,
        removeOverride,
        completedSetIds,
        addCompletedSet,
        removeCompletedSet,
        completedSetsMark,
        hydrateCompletedSetIds,
        restTimerEnds,
        setRestTimerEnd,
        clearRestTimerEnd,
        lastWorkoutPath,
        updateLastWorkoutPath,
        programId,
        planVersion,
        startTime,
        workoutPath,
        setActiveWorkout,
        clearActiveWorkout,
        readiness,
        confirmReadiness,
      }}
    >
      {children}
    </WorkoutSessionContext.Provider>
  );
}

// Returns null if used outside of a workout context (safe for shared components)
export function useWorkoutSession() {
  return useContext(WorkoutSessionContext);
}

const subscribeNever = () => () => {};

/**
 * Overrides for *rendering*: empty during the hydration pass, real afterwards.
 *
 * `overrides` is restored from localStorage in a mount effect, so the server
 * HTML never contains it. React hydrates Suspense boundaries selectively, and
 * the provider sits above the boundary the exercise/set lists render inside —
 * so its effect can populate `overrides` *before* those lists hydrate. The
 * hydration render then produced adjusted numbers ("8x85kg") against server
 * HTML holding program numbers ("8x80kg"), which React reports as a mismatch
 * and repairs by throwing away and re-rendering the whole subtree. Visibly,
 * every exercise row's numbers changed a beat after the screen appeared.
 *
 * `getServerSnapshot` is what makes this reliable: React is required to use it
 * for both the SSR render and the hydration render, so the first client paint
 * always matches the HTML, and the overrides land in a normal post-hydration
 * re-render. This is the same hazard `bottom-nav.tsx` documents for its dots.
 *
 * Only for rendered output. Anything writing to the database (logging a set,
 * flushing a note) must read `useWorkoutSession().overrides` directly — those
 * run on user interaction, long after hydration, and must never see `{}`.
 */
export function useRenderedOverrides(): Record<number, SetOverride> {
  const session = useWorkoutSession();
  const hydrated = useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );
  return hydrated ? (session?.overrides ?? {}) : {};
}

/**
 * True once local state may be seeded from `overrides`: after hydration (the
 * same reason as useRenderedOverrides) and after the provider has restored
 * them from localStorage (before that they are just empty). A component that
 * copies overrides into its own state mounts once this is true. The same holds
 * for anything else rendered from the stored workout, such as its start time
 * on the finish page.
 */
export function useOverridesReady(): boolean {
  const session = useWorkoutSession();
  const hydrated = useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );
  return hydrated && (session?.restored ?? true);
}
