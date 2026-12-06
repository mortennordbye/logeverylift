/**
 * The rest timer's notification (src/contexts/workout-session-context.tsx):
 * "Rest done", and a body that names the next set. Pure.
 */

import { pushTime } from "@/lib/utils/ride-pushes";

export const REST_DONE_TITLE = "Rest done";
/** The body when the next set is not known (the last set of an exercise, or after a reload). */
export const REST_DONE_FALLBACK = "Time for the next set";

/**
 * "Next · Bench press set 3 of 4 · 80 kg × 8". A timed set gives its time
 * ("45 s", with its load when it has one); a set with no weight its reps.
 * The body never repeats the title.
 */
export function restDoneBody(next: {
  exerciseName: string;
  setNumber: number;
  setCount: number;
  weightKg: number | null;
  targetReps: number | null;
  durationSeconds: number | null;
}): string {
  const kg = next.weightKg != null && next.weightKg > 0 ? `${+next.weightKg.toFixed(2)} kg` : null;
  let what: string | null;
  if (next.durationSeconds != null) what = [pushTime(next.durationSeconds), kg].filter(Boolean).join(" · ");
  else if (next.targetReps != null) what = kg ? `${kg} × ${next.targetReps}` : `${next.targetReps} reps`;
  else what = kg;
  return ["Next", `${next.exerciseName} set ${next.setNumber} of ${next.setCount}`, what].filter(Boolean).join(" · ");
}
