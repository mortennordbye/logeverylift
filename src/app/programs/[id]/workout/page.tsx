/**
 * Active Workout Session Page
 *
 * Shows the workout in progress for a selected program.
 * Users can check off exercises and see their progress.
 */

import { enduranceEnabledFor } from "@/lib/endurance";
import { WorkoutSessionClient } from "@/components/features/WorkoutSessionClient";
import { getProgramWithExercises } from "@/lib/actions/programs";
import {
  getProgramPeriodization,
  syncActiveCyclePeriodization,
} from "@/lib/actions/training-cycles";
import { getLastCompletedSession } from "@/lib/actions/workout-sessions";
import { getWorkoutInsight } from "@/lib/actions/workout-sets";
import { formatPeriodizationSummary } from "@/lib/utils/periodization";
import { programStepsView } from "@/lib/program-steps-view";
import { requireSession } from "@/lib/utils/session";
import { notFound, redirect } from "next/navigation";
import { finishedRideWorkout } from "@/lib/bike-exercise-view";
import { WorkoutSessionStart } from "./session-start";

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ planned?: string; makeup?: string }>;
};

export default async function WorkoutSessionPage({ params, searchParams }: Props) {
  const [{ id }, { planned, makeup }] = await Promise.all([params, searchParams]);
  const programId = Number(id);
  if (isNaN(programId)) notFound();

  const { user } = await requireSession();
  // Before the reads below, not beside them: they show this week's targets, and
  // the sync is what writes them (PZ-29).
  await syncActiveCyclePeriodization();

  // Structured endurance steps (docs/plans/one-program-model.md, 3): a summary
  // per exercise, the session's totals, and the guided player when today's
  // planned session runs this program. They need none of the other reads, so
  // they run beside them; a program the user does not own redirects below
  // before any of it is shown. The read of a finished ride or run of today also
  // runs here: only startNew below uses it, and only for an endurance user.
  const [result, lastSessionResult, insight, periodizationResult, steps, endurance, finishedToday] = await Promise.all([
    getProgramWithExercises(programId),
    getLastCompletedSession(programId),
    getWorkoutInsight(programId),
    getProgramPeriodization(programId),
    programStepsView(user.id, programId),
    enduranceEnabledFor(user.id),
    enduranceEnabledFor(user.id).then((on) =>
      on && planned === undefined && makeup === undefined ? finishedRideWorkout(user.id, programId) : false,
    ),
  ]);

  if (!result.success) {
    // The Workout tab persists a pointer to this program; if the program was
    // deleted out from under it, don't dead-end on a 404 — send the user home and
    // signal the client to clear the stale active-workout pointer. A transient DB
    // error (a different message) still 404s, leaving the active workout intact.
    if (result.error === "Program not found") {
      redirect("/?staleWorkout=1");
    }
    notFound();
  }

  const program = result.data;

  const periodization = periodizationResult.success ? periodizationResult.data : null;
  // Precompute plain strings in the server body (Turbopack SWC chokes on complex
  // inline JSX expressions — see cycles/[id]/page.tsx).
  const periodizationSummary = periodization
    ? formatPeriodizationSummary(periodization)
    : null;

  const exercises = program.programExercises.map((pe) => ({
    id: pe.id,
    name: pe.exercise.name,
    exerciseId: pe.exercise.id,
    isTimed: pe.exercise.isTimed,
    isRunning: pe.exercise.name === "Running" || pe.exercise.discipline != null,
    discipline: pe.exercise.discipline,
    sets: pe.programSets,
    stepSummary: steps?.summaries.get(pe.id) ?? null,
    // A ride or a run (docs/plans/bike-ride-logger.md, docs/plans/run-logger.md): the ring opens the exercise screen.
    opensExercise: endurance && (pe.exercise.discipline === "bike" || pe.exercise.discipline === "run") && pe.programSets.some((s) => s.stepKind != null),
  }));

  // A program of only rides and runs whose newest one is in a finished workout of today starts no new, empty
  // workout: each exercise shows its summary with Ride again or Run again. A planned session or a make-up
  // (?planned, ?makeup) always starts its own workout.
  const startNew =
    planned !== undefined || makeup !== undefined || !(exercises.length > 0 && exercises.every((e) => e.opensExercise) && finishedToday);

  return (
    <>
      <WorkoutSessionStart programId={programId} startNew={startNew} />
      <WorkoutSessionClient
        programId={programId}
        programName={program.name}
        exercises={exercises}
        lastSession={lastSessionResult.success ? lastSessionResult.data : null}
        insight={insight}
        periodization={periodizationSummary}
        guided={steps?.guided ?? null}
      />
    </>
  );
}
