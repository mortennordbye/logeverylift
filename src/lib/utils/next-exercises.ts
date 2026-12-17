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
