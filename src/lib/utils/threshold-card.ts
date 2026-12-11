/**
 * The coach chat's threshold card (docs/plans/coach-gaps.md, package 4b,
 * decision D5). Pure: the reads are in src/lib/coach/threshold-card.ts.
 *
 * The card proposes an FTP or a threshold heart rate with source `coach`. It
 * says what the value reaches (every program that uses it), that Garmin then
 * stops updating it (the sync replaces only a current `garmin` row), the rides
 * or tests it comes from with their numbers, and the current value with its
 * source and date. Every number on it comes from the code, never from the
 * model's text.
 */

import type { ThresholdKind, ThresholdSource } from "@/db/schema";
import type { ChatCardLines } from "@/lib/utils/coach-chat";
import { dateLabel } from "@/lib/utils/date-label";
import { THRESHOLD_SOURCE_TEXT, formatThreshold, sameThresholdValue } from "@/lib/utils/thresholds";

export const THRESHOLD_CARD_KINDS = ["ftp", "lthr_bike", "lthr_run"] as const satisfies readonly ThresholdKind[];
export type ThresholdCardKind = (typeof THRESHOLD_CARD_KINDS)[number];

/** The sport a value is measured in: the rides or runs it may rest on. */
export const THRESHOLD_CARD_SPORT: Record<ThresholdCardKind, "bike" | "run"> = { ftp: "bike", lthr_bike: "bike", lthr_run: "run" };

/** The card's name for each value. */
export const THRESHOLD_CARD_NAME: Record<ThresholdCardKind, string> = { ftp: "FTP", lthr_bike: "Bike threshold HR", lthr_run: "Run threshold HR" };

/** The name inside a sentence: "bike threshold HR", and FTP as it is. */
const inSentence = (kind: ThresholdCardKind) => (kind === "ftp" ? "FTP" : THRESHOLD_CARD_NAME[kind].replace(/^\w/, (c) => c.toLowerCase()));

/** Rides, runs or tests a card rests on: at least one, at most this many. */
export const THRESHOLD_EVIDENCE_MAX = 5;
/** Only rides, runs and tests of the last this many days count, as for the Garmin estimates. */
export const THRESHOLD_EVIDENCE_DAYS = 90;

/**
 * A threshold value for the athlete (D5): the value, and the current row the
 * card showed. Apply refuses when the current row or its value changed since.
 */
export type ThresholdCardChange = {
  kind: "set_threshold";
  thresholdKind: ThresholdCardKind;
  value: number;
  current: { id: number; value: number } | null;
  reason: string;
};

/** One ride, run or test behind the value, as read on the server. */
export type ThresholdEvidence = {
  date: string;
  /** "Indoor ride", or the session's name. */
  what: string;
  test: boolean;
  /** The whole activity's time, or the work time of a session. */
  seconds: number | null;
  work: boolean;
  best20W?: number | null;
  npW?: number | null;
  avgW?: number | null;
  avgHr?: number | null;
  /** The mean HR of the last 20 minutes of the hardest 30. */
  hr30?: number | null;
};

const n = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/** Whether the ride or run has a number the value can rest on: power for FTP, heart rate for a threshold HR. */
export function evidenceFits(kind: ThresholdCardKind, e: ThresholdEvidence): boolean {
  return kind === "ftp" ? n(e.best20W) || n(e.npW) || n(e.avgW) : n(e.avgHr) || n(e.hr30);
}

/** "22 Nov" and "Indoor ride · 62 min · best 20 min 196 W · NP 170 W · HR 124". */
export function evidenceLine(e: ThresholdEvidence): { lead: string; text: string } {
  const parts = [e.test && !/test/i.test(e.what) ? `${e.what} · test` : e.what];
  if (n(e.seconds)) parts.push(`${e.work ? "work " : ""}${Math.round(e.seconds / 60)} min`);
  if (n(e.best20W)) parts.push(`best 20 min ${Math.round(e.best20W)} W`);
  if (n(e.npW)) parts.push(`NP ${Math.round(e.npW)} W`);
  if (n(e.avgW)) parts.push(`${Math.round(e.avgW)} W`);
  if (n(e.avgHr)) parts.push(`HR ${Math.round(e.avgHr)}`);
  if (n(e.hr30)) parts.push(`hardest 30 min HR ${Math.round(e.hr30)}`);
  return { lead: dateLabel(e.date, "d MMM"), text: parts.join(" · ") };
}

/** "FTP becomes 195 W". */
export function thresholdCardTitle(kind: ThresholdCardKind, value: number): string {
  return `${THRESHOLD_CARD_NAME[kind]} becomes ${formatThreshold(kind, value)}`;
}

/** What the value reaches: "Every program that uses FTP. 3 programs get new targets." */
export function thresholdScope(kind: ThresholdCardKind, programs: number): string {
  const name = inSentence(kind);
  if (programs === 0) return `Every program that uses ${name}. No program uses it now.`;
  return `Every program that uses ${name}. ${programs === 1 ? "1 program gets" : `${programs} programs get`} new targets.`;
}

/**
 * The value before the card, with its source and date: "Before 186 W · Garmin estimate · 22 Nov."
 * "Before" and not "Now", so the line stays true on the card after Apply.
 */
export function currentThresholdLine(kind: ThresholdCardKind, current: { value: number; source: ThresholdSource; measuredOn: string } | null, today: string): string {
  if (!current) return "Not set before.";
  const sameYear = current.measuredOn.slice(0, 4) === today.slice(0, 4);
  return `Before ${formatThreshold(kind, current.value)} · ${THRESHOLD_SOURCE_TEXT[current.source]} · ${dateLabel(current.measuredOn, sameYear ? "d MMM" : "d MMM yyyy")}.`;
}

/** D5: the sync replaces only a current `garmin` row, so a coach value stops it. True before and after Apply, with or without a value before. */
export function garminStopsWarning(kind: ThresholdCardKind): { label: string; text: string } {
  return { label: "Garmin", text: `does not change ${inSentence(kind)} after this. The sync only replaces a value Garmin set.` };
}

/** Why a value cannot be proposed: the same as the current one. Null when it can. */
export function sameValueRefusal(kind: ThresholdCardKind, value: number, current: { value: number } | null): string | null {
  if (!current || !sameThresholdValue(kind, current.value, value)) return null;
  return `${THRESHOLD_CARD_NAME[kind]} is already ${formatThreshold(kind, current.value)}. It needs no change.`;
}

/** The text Apply gives when the current value changed after the card. */
export function thresholdChangedText(kind: ThresholdCardKind): string {
  return `Your ${inSentence(kind)} changed after this card. Ask the coach for a new one.`;
}

/** The text Apply gives when a value dated after today stays current, so the card's value would not count. */
export function thresholdLaterText(kind: ThresholdCardKind): string {
  return `Your ${inSentence(kind)} has a value dated after today, so this value would not be used.`;
}

/** Whether the current row is still the one the card showed: the same row with the same value, or still none. */
export function sameCurrent(card: ThresholdCardChange["current"], now: { id: number; value: number } | null): boolean {
  if (!card || !now) return !card && !now;
  return card.id === now.id && Math.abs(card.value - now.value) < 1e-6;
}

/**
 * The card's lines: scope, the rides or tests behind the value, the current value, and the Garmin
 * note. The note shows only when the sync would still update the value: it is Garmin's, or there
 * is none. A typed, tested or coach value already stops the sync.
 */
export function thresholdCardLines(
  kind: ThresholdCardKind,
  input: { programs: number; evidence: ThresholdEvidence[]; current: { value: number; source: ThresholdSource; measuredOn: string } | null; today: string },
): ChatCardLines {
  return {
    scope: thresholdScope(kind, input.programs),
    steps: input.evidence.map(evidenceLine),
    data: [currentThresholdLine(kind, input.current, input.today)],
    ...((!input.current || input.current.source === "garmin") && { warning: garminStopsWarning(kind) }),
  };
}
