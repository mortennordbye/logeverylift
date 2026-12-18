import type { Discipline } from "@/lib/utils/discipline";
import type { ProgramSet } from "@/types/workout";

/** One exercise of the workout list (WorkoutSessionClient). */
export type WorkoutRow = {
  id: number;
  exerciseId: number;
  name: string;
  sets: ProgramSet[];
  isTimed?: boolean;
  isRunning?: boolean;
  discipline?: Discipline | null;
  /** A structured endurance exercise's steps in one line (docs/plans/one-program-model.md). */
  stepSummary?: string | null;
  /** A ride's bike exercise: the ring opens it (docs/plans/bike-ride-logger.md). */
  opensExercise?: boolean;
};

/**
 * The workout list's row for a program exercise. The workout page builds its
 * list with it, and the Add exercise screen builds the row of an exercise it
 * just added, so the row it shows is the one the server sends next.
 */
export function workoutRow(
  programExerciseId: number,
  exercise: { id: number; name: string; isTimed: boolean; discipline: Discipline | null },
  sets: ProgramSet[],
  { stepSummary = null, opensExercise = false }: { stepSummary?: string | null; opensExercise?: boolean } = {},
): WorkoutRow {
  return {
    id: programExerciseId,
    name: exercise.name,
    exerciseId: exercise.id,
    isTimed: exercise.isTimed,
    isRunning: exercise.name === "Running" || exercise.discipline != null,
    discipline: exercise.discipline,
    sets,
    stepSummary,
    opensExercise,
  };
}

/** `list` with the rows of `added` it does not have yet at the end, as the save places them. */
export function withAdded<T extends { id: number }>(list: T[], added: readonly T[]): T[] {
  const fresh = added.filter((a) => !list.some((e) => e.id === a.id));
  return fresh.length === 0 ? list : [...list, ...fresh];
}
