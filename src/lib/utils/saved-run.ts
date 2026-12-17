/**
 * Where the guided player keeps a run on this phone, and when it expires.
 * Apart from workout-player.ts, so the Resume link on the home does not load
 * zod, which the player uses to read a run back.
 */

import type { PlayerState } from "@/lib/utils/workout-player";

export const PLAYER_STORAGE_KEY = "guidedWorkout";
/** A saved run older than this is dropped. */
export const PLAYER_TTL_MS = 24 * 60 * 60 * 1000;

/** An unfinished run older than PLAYER_TTL_MS. A finished run never expires: its results are not saved yet. */
export function runExpired(s: Pick<PlayerState, "status" | "startedAt">, now: number): boolean {
  return s.status !== "finished" && s.startedAt !== null && now - s.startedAt > PLAYER_TTL_MS;
}
