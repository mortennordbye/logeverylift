import { useSyncExternalStore } from "react";
import type { WorkoutRow } from "@/lib/utils/workout-row";

/*
 * Exercises added from the Add exercise screen that the workout list has not
 * taken in yet, by program. The Add screen saves without revalidating, so the
 * router keeps the workout page it showed before; it puts the new row here
 * and steps back, and the workout list shows the row from its first frame.
 */
const NONE: WorkoutRow[] = [];
const added = new Map<number, WorkoutRow[]>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Hands a just-added exercise to the workout list of `programId`. */
export function addToWorkoutList(programId: number, row: WorkoutRow): void {
  added.set(programId, [...(added.get(programId) ?? NONE), row]);
  emit();
}

/** Forgets the rows handed to `programId`'s list, once it holds them itself. */
export function clearAddedRows(programId: number): void {
  if (!added.delete(programId)) return;
  emit();
}

/** The rows handed to `programId`'s workout list and not cleared yet. */
export function useAddedRows(programId: number): WorkoutRow[] {
  return useSyncExternalStore(
    subscribe,
    () => added.get(programId) ?? NONE,
    () => NONE,
  );
}
