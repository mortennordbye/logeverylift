"use client";

import { WorkoutExerciseList } from "@/components/features/WorkoutExerciseList";
import { IdlePrefetch } from "@/components/features/IdlePrefetch";
import { ReadinessSheet } from "@/components/features/ReadinessSheet";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { EnduranceScreensPreload } from "@/components/features/EnduranceScreensPreload";
import { useToast } from "@/contexts/toast-context";
import { useWorkoutSession } from "@/contexts/workout-session-context";
import { callAction } from "@/lib/utils/stale-bundle";
import type { ExerciseInsight, WorkoutInsight } from "@/lib/actions/workout-sets";
import { formatTime, formatDateShort } from "@/lib/utils/format";
import { allSetsLogged, nextExercisesToOpen } from "@/lib/utils/next-exercises";
import {
    removeExerciseFromProgram,
    reorderProgramExercises,
} from "@/lib/actions/programs";
import { clearAddedRows, useAddedRows } from "@/lib/utils/added-rows";
import { type WorkoutRow, withAdded } from "@/lib/utils/workout-row";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";


const NO_SETS: ReadonlySet<number> = new Set();

type LastSession = {
  feeling: string | null;
  notes: string | null;
  date: string;
  durationMinutes: number;
};

const FEELING_COLORS: Record<string, string> = {
  Tired: "bg-red-500/20 text-red-500",
  OK: "bg-yellow-500/20 text-yellow-500",
  Good: "bg-green-500/20 text-green-500",
  Awesome: "bg-blue-500/20 text-blue-500",
};

const EXERCISE_INSIGHT_COLORS: Record<ExerciseInsight["status"], string> = {
  progressing: "bg-emerald-500/15 text-emerald-600",
  held: "bg-muted text-muted-foreground",
  near_deload: "bg-amber-500/15 text-amber-600",
  deloading: "bg-red-500/15 text-red-500",
};

const EXERCISE_INSIGHT_ICON: Record<ExerciseInsight["status"], string> = {
  progressing: "↑",
  held: "→",
  near_deload: "⚠",
  deloading: "↓",
};

type Props = {
  programId: number;
  programName: string;
  exercises: WorkoutRow[];
  lastSession?: LastSession | null;
  insight?: WorkoutInsight | null;
  periodization?: { headline: string; note: string } | null;
  /** Structured endurance steps: the planned totals, and the guided player for today's planned session. */
  guided?: { totals: string; href: string | null } | null;
};

export function WorkoutSessionClient({
  programId,
  programName,
  exercises: initial,
  lastSession = null,
  insight = null,
  periodization = null,
  guided = null,
}: Props) {
  const router = useRouter();
  const [isEditing, setIsEditing] = useState(false);
  const [showReadiness, setShowReadiness] = useState(false);
  const workoutSession = useWorkoutSession();

  // Session creation/restore is handled by WorkoutSessionInitializer, mounted
  // by each workout page (WorkoutSessionStart) so deep links to
  // /workout/exercises/... also get a session. Don't duplicate the effect here — it would race.

  // Show readiness check-in once the session is live and readiness is unknown
  useEffect(() => {
    if (workoutSession?.sessionId != null && workoutSession.readiness === null) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- opens the check-in once the session from the context has an id; keep the timing of the workout screen as it is
      setShowReadiness(true);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workoutSession?.sessionId]);

  const startTime = useMemo(() => new Date(), []);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    const origin = workoutSession?.startTime
      ? new Date(workoutSession.startTime)
      : startTime;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the clock reads Date.now, so the first value is set after mount like each tick
    setElapsed(Math.floor((Date.now() - origin.getTime()) / 1000));
    const id = setInterval(() => {
      setElapsed(Math.floor((Date.now() - origin.getTime()) / 1000));
    }, 1000);
    return () => clearInterval(id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workoutSession?.startTime]);

  const [showActionSheet, setShowActionSheet] = useState(false);
  const [showFinishConfirm, setShowFinishConfirm] = useState(false);
  const [held, setExercises] = useState(initial);
  // An exercise just added from the Add exercise screen shows from the first
  // frame, before the list takes it in below (src/lib/utils/added-rows.ts).
  const added = useAddedRows(programId);
  const exercises = withAdded(held, added);
  useEffect(() => {
    if (added.length === 0) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- takes in the rows the Add screen handed over; they already show through `added`, so the screen does not change
    setExercises((prev) => withAdded(prev, added));
    clearAddedRows(programId);
    // The Add screen saved without revalidating, so this page came from the
    // router's copy from before the add, and the router still holds other
    // pages without the exercise. The refresh fetches this page and drops them.
    if (added.some((a) => !initial.some((e) => e.id === a.id))) router.refresh();
  }, [added, initial, programId, router]);
  const { showToast } = useToast();
  const [noteDismissed, setNoteDismissed] = useState(false);
  const exercisePath = (id: number) => `/programs/${programId}/workout/exercises/${id}`;
  const finishPath = `/programs/${programId}/workout/finish?start=${startTime.toISOString()}`;
  const completedSetIds = workoutSession?.completedSetIds ?? NO_SETS;
  // Once every set is logged, Finish is the next tap: its screen loads in full
  // too, so it opens with no skeleton.
  const finishNext = allSetsLogged(exercises, completedSetIds) ? [finishPath] : [];
  const addPath = `/programs/${programId}/workout/add-exercise`;
  const [nextUp, afterThat] = nextExercisesToOpen(exercises, completedSetIds).map((e) => exercisePath(e.id));
  // At most 3 full loads, likeliest tap first: the next exercise, Finish once
  // every set is logged, then Add exercise, a rare tap whose screen took
  // 667 ms to come on the owner's phone. The exercise after the next comes
  // last: before Finish is due there is room for all three, and once it is
  // due, the exercises left are those with no sets.
  const full = [nextUp, ...finishNext, addPath, afterThat].filter((p) => p !== undefined).slice(0, 3);

  // Both edits show at once and save behind. If the save fails, put back the
  // list the server sent rather than leave the screen showing a change the
  // database doesn't have.
  function restoreAfterFailedSave() {
    setExercises(initial);
    showToast({ variant: "error", message: "Couldn't save the change — try again" });
  }

  async function handleDeleteExercise(peId: number) {
    setExercises((prev) => prev.filter((e) => e.id !== peId));
    const r = await callAction(removeExerciseFromProgram(peId, programId));
    // A save re-renders this page in its own response (it revalidates). A
    // failed one does not: the refresh shows what the server has, or sends
    // the user home when the program is gone.
    if (!r.success) {
      restoreAfterFailedSave();
      router.refresh();
    }
  }

  async function handleReorder(orderedIds: number[]) {
    setExercises((prev) =>
      orderedIds.map((id) => prev.find((e) => e.id === id)!),
    );
    const r = await callAction(reorderProgramExercises(programId, orderedIds));
    if (!r.success) restoreAfterFailedSave();
  }

  return (
    <div className="h-[100dvh] pb-nav-safe bg-background flex flex-col overflow-hidden">
      {/* Warm the per-exercise routes. From this screen the next tap is almost
          always one of these rows, and nothing prefetched them before — the
          dashboard CTA only prefetched the workout route itself. The routes
          in `full` come in full, so they open with their content. */}
      <IdlePrefetch paths={[...exercises.map((e) => exercisePath(e.id)), ...finishNext, addPath]} full={full} />
      {/* Header */}
      {/* Fixed-width side slots. With justify-between the title was positioned
          by whatever the sides happened to measure, so it sat 4px off centre and
          slid 8px sideways every time Edit was toggled (Finished⇄Done on the
          left, Edit+＋⇄＋ on the right). Same structure as WorkoutSetsClient. */}
      <div className="flex items-center px-4 pt-6 pb-2 shrink-0">
        {/* Narrower sides and title under 360 px, so the + stays on a 320 px screen. */}
        <div className="w-20 min-[360px]:w-24 shrink-0 flex items-center">
          {isEditing ? (
            <button
              type="button"
              onClick={() => setIsEditing(false)}
              className="text-primary text-sm font-medium"
            >
              Done
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setShowFinishConfirm(true)}
              className="text-primary text-sm font-medium"
            >
              Finished
            </button>
          )}
        </div>
        <h1 className="flex-1 min-w-0 text-center text-2xl min-[360px]:text-3xl font-bold tracking-tight">Workout</h1>
        <div className="w-20 min-[360px]:w-24 shrink-0 flex items-center justify-end gap-3">
          {!isEditing && (
            <button
              type="button"
              onClick={() => setIsEditing(true)}
              className="text-primary text-sm font-medium"
            >
              Edit
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowActionSheet(true)}
            aria-label="Workout actions"
            className="tap-slop w-7 h-7 rounded-full border-2 border-primary flex items-center justify-center shrink-0"
          >
            <Plus className="w-4 h-4 text-primary" />
          </button>
        </div>
      </div>
      {/* Program name + elapsed time */}
      <div className="px-4 pb-3 shrink-0 flex flex-col items-center gap-0.5">
        <p className="text-sm text-muted-foreground">{programName}</p>
        <p className="text-xs text-muted-foreground/60 tabular-nums">{formatTime(elapsed)}</p>
      </div>

      {guided && (
        <div className="px-4 pb-3 shrink-0 flex flex-col items-center gap-2" data-testid="guided-entry">
          {guided.totals && <p className="text-xs text-muted-foreground tabular-nums">{guided.totals}</p>}
          {guided.href && (
            <Link href={guided.href} className="min-h-11 w-full rounded-2xl bg-primary px-4 py-3 text-center text-sm font-semibold text-primary-foreground active:opacity-80">
              Start guided
            </Link>
          )}
        </div>
      )}

      {/* Periodization phase note — only for programs in an active periodized cycle */}
      {periodization && (
        <div className="px-4 pb-3 shrink-0 flex flex-col items-center gap-0.5 text-center">
          <p className="text-xs font-semibold text-primary">{periodization.headline}</p>
          <p className="text-[10px] text-muted-foreground">{periodization.note}</p>
        </div>
      )}

      {/* Last session note */}
      {lastSession && !noteDismissed && (lastSession.notes || lastSession.feeling) && (
        <div className="px-4 pb-3 shrink-0">
          <div className="bg-card rounded-2xl px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Last session
              </span>
              <span className="text-[10px] text-muted-foreground">
                · {formatDateShort(lastSession.date)}
                {lastSession.durationMinutes > 0 && ` · ${lastSession.durationMinutes}m`}
              </span>
              {lastSession.feeling && FEELING_COLORS[lastSession.feeling] && (
                <span className={`text-[10px] font-semibold rounded-full px-2 py-0.5 ${FEELING_COLORS[lastSession.feeling]}`}>
                  {lastSession.feeling}
                </span>
              )}
              <button
                onClick={() => setNoteDismissed(true)}
                className="ml-auto text-muted-foreground/50 active:opacity-60 text-base leading-none"
                aria-label="Dismiss"
              >
                ×
              </button>
            </div>
            {lastSession.notes && (
              <p className="text-sm text-foreground/80 mt-1.5 line-clamp-3">{lastSession.notes}</p>
            )}
          </div>
        </div>
      )}

      {/* Workout-level insight banner */}
      {insight && insight.type !== "on_track" && (
        <div className="px-4 pb-3 shrink-0">
          <div className="bg-card rounded-2xl px-4 py-3">
            <p className="text-sm font-semibold">{insight.headline}</p>
            {insight.detail && (
              <p className="text-xs text-muted-foreground mt-0.5">{insight.detail}</p>
            )}
          </div>
        </div>
      )}

      {/* Exercise insight pills — only show non-held exercises */}
      {insight?.exerciseInsights && insight.exerciseInsights.length > 0 && (() => {
        const notable = insight.exerciseInsights.filter((ex) => ex.status !== "held");
        const heldCount = insight.exerciseInsights.length - notable.length;
        if (notable.length === 0 && heldCount === 0) return null;
        return (
          <div className="px-4 pb-3 shrink-0">
            <div className="flex gap-2 overflow-x-auto pb-0.5 items-center">
              {notable.map((ex) => (
                <span
                  key={ex.exerciseName}
                  className={`flex-shrink-0 inline-flex items-center gap-1 text-xs font-semibold rounded-full px-2.5 py-1 ${EXERCISE_INSIGHT_COLORS[ex.status]}`}
                >
                  <span>{EXERCISE_INSIGHT_ICON[ex.status]}</span>
                  {ex.exerciseName}
                </span>
              ))}
              {heldCount > 0 && (
                <span className="flex-shrink-0 text-xs text-muted-foreground">{heldCount} on track</span>
              )}
            </div>
          </div>
        );
      })()}

      {/* Exercises list + History */}
      <div className="flex-1 px-4 overflow-y-auto">
        <WorkoutExerciseList
          programId={programId}
          exercises={exercises}
          isEditing={isEditing}
          onDeleteExercise={handleDeleteExercise}
          onReorderExercises={handleReorder}
        />

      </div>

      {/* The bike and run screens load on their own; start their chunk while this page is idle. */}
      <EnduranceScreensPreload
        sports={exercises.flatMap((e) => (e.opensExercise && (e.discipline === "bike" || e.discipline === "run") ? [e.discipline] : []))}
      />

      {/* Finish confirmation sheet */}
      <BottomSheet
        open={showFinishConfirm}
        onClose={() => setShowFinishConfirm(false)}
      >
        <div className="w-full px-4 pb-8 space-y-2">
          <div className="bg-card rounded-2xl overflow-hidden text-center">
            <div className="px-4 pt-5 pb-4 border-b border-border">
              <p className="font-semibold text-base">Finish workout?</p>
              <p className="text-sm text-muted-foreground mt-1">You&apos;ll be taken to the summary screen.</p>
            </div>
            <button
              onClick={() => setShowFinishConfirm(false)}
              className="w-full py-4 text-base font-semibold text-primary active:bg-muted/50 transition-colors border-b border-border"
            >
              Cancel
            </button>
            <button
              onClick={() => router.push(finishPath)}
              data-prefetch-href={finishPath}
              className="w-full py-4 text-base font-semibold text-primary active:bg-muted/50 transition-colors"
            >
              Yes, finish
            </button>
          </div>
        </div>
      </BottomSheet>

      {/* Pre-workout readiness check-in */}
      {showReadiness && (
        <ReadinessSheet
          onConfirm={(level) => {
            workoutSession?.confirmReadiness(level);
            setShowReadiness(false);
          }}
        />
      )}

      {/* Action Sheet */}
      <BottomSheet
        open={showActionSheet}
        onClose={() => setShowActionSheet(false)}
      >
        <div className="w-full px-4 pb-8 space-y-2">
          <div className="bg-card rounded-2xl overflow-hidden">
            <Link
              href={`/programs/${programId}/workout/add-exercise`}
              onClick={() => setShowActionSheet(false)}
              className="flex items-center justify-center py-4 text-base font-medium active:bg-muted/50 transition-colors"
            >
              Add Exercise
            </Link>
          </div>
          <div className="bg-card rounded-2xl overflow-hidden">
            <button
              onClick={() => setShowActionSheet(false)}
              className="w-full flex items-center justify-center py-4 text-base font-semibold text-primary active:bg-muted/50 transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      </BottomSheet>
    </div>
  );
}

