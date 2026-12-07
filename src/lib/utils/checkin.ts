/**
 * The evening check-in's text (src/lib/checkin.ts) and the reasons its
 * answer sheet offers. Pure.
 */

import type { Sport } from "@/lib/garmin/analytics/sport";
import { SPORT_LABEL } from "@/lib/garmin/charts/theme";
import { formatSessionLength } from "@/lib/utils/format";
import type { PushPayload } from "@/lib/utils/ride-pushes";

/**
 * The reasons for a missed workout, in the order the sheet shows them.
 * "Another sport" is a session swapped for another sport (docs/plans/coach-chat-and-swap.md, A1).
 */
export const MISSED_REASONS = ["Sick", "Pain or injury", "Party or social", "No time", "Tired", "Travel", "Another sport", "Other"] as const;
export type MissedReason = (typeof MISSED_REASONS)[number];

/** The longest missed reason the server stores (the `miss` op's limit). */
export const MISSED_REASON_MAX = 200;

/**
 * The stored missed reason: the chosen reason and the note, "No time · Late
 * meeting". "Other" with a note is the note alone. The note is cut to fit.
 */
export function missedReasonText(reason: MissedReason, note: string): string {
  const n = note.trim().replace(/\s+/g, " ");
  if (!n) return reason;
  if (reason === "Other") return n.slice(0, MISSED_REASON_MAX);
  return `${reason} · ${n}`.slice(0, MISSED_REASON_MAX);
}

const SWAP: MissedReason = "Another sport";

/**
 * True when a stored missed reason says the session was swapped for another
 * sport (docs/plans/coach-chat-and-swap.md, A2): "Another sport" alone or
 * with its note. "Other" stores its note alone, so a note such as "Another
 * sporty day" is not a swap.
 */
export function isSwap(reason: string | null | undefined): boolean {
  return reason === SWAP || !!reason?.startsWith(`${SWAP} · `);
}

/** An activity's time in words: "58 min", "1 h 5 min". */
export function activityLength(seconds: number): string {
  return seconds < 3600 ? `${Math.round(seconds / 60)} min` : formatSessionLength(seconds);
}

/** An activity done in place of the session, as the note of "Another sport": "Run 58 min". */
export function activityNote(a: { sport: Sport; durationS: number }): string {
  return `${SPORT_LABEL[a.sport]} ${activityLength(a.durationS)}`;
}

/**
 * The push for the sessions of today that are open. Null when there are
 * none. One session names its workout; more give their count. The body never
 * repeats the title.
 */
export function checkinPayload(open: { id: number; name: string | null }[]): PushPayload | null {
  if (!open.length) return null;
  const body = open.length === 1 ? `${open[0].name ?? "Your workout"} is not logged · Tap to answer` : `${open.length} workouts are not logged · Tap to answer`;
  return { title: "Did you train today?", body, tag: "checkin", url: `/?checkin=${open[0].id}` };
}
