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
 * The sets a lifter most likely opens next on an exercise screen: the first
 * ones not logged yet, whose weight or reps they check before the lift. Two,
 * because the lifter can log one set and tap the next within a second, before
 * a load started after the log could come in. Fewer near the end, none when
 * every set is logged.
 */
export function nextSetsToLog<S extends { id: number }>(sets: S[], completedSetIds: ReadonlySet<number>, count = 2): S[] {
  return sets.filter((s) => !completedSetIds.has(s.id)).slice(0, count);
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
