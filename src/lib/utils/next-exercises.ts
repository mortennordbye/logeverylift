/**
 * The exercises a lifter most likely opens next from the workout list: the
 * first one in workout order with a set still to do, and the one after it
 * that also has one. The first is usually the exercise in progress, the
 * second the one after it. An exercise with no sets counts as still to do,
 * as the list shows it (`isExerciseCompleted` in WorkoutExerciseList).
 */
export function nextExercisesToOpen<T extends { sets: { id: number }[] }>(
  exercises: T[],
  completedSetIds: ReadonlySet<number>,
  count = 2,
): T[] {
  return exercises
    .filter((e) => e.sets.length === 0 || e.sets.some((s) => !completedSetIds.has(s.id)))
    .slice(0, count);
}

/**
 * The set a lifter most likely opens next on an exercise screen: the first one
 * not logged yet, whose weight or reps they check before the lift. None when
 * every set is logged.
 */
export function nextSetToLog<S extends { id: number }>(sets: S[], completedSetIds: ReadonlySet<number>): S | undefined {
  return sets.find((s) => !completedSetIds.has(s.id));
}

/**
 * Whether every set of the workout is logged, so Finish is the next tap.
 * False for a workout with no sets at all.
 */
export function allSetsLogged(exercises: { sets: { id: number }[] }[], completedSetIds: ReadonlySet<number>): boolean {
  const sets = exercises.flatMap((e) => e.sets);
  return sets.length > 0 && sets.every((s) => completedSetIds.has(s.id));
}

/**
 * Where Back goes from an exercise screen (`to`, from useBack), as a list of
 * one to load early, when that is the workout list (`workoutPath`, with any
 * query it was opened with). None when Back goes anywhere else.
 */
export function backToWorkoutList(to: string, workoutPath: string): string[] {
  return to.split("?")[0] === workoutPath ? [to] : [];
}
