/**
 * The coach chat's rules (docs/plans/coach-chat-and-swap.md, B2). Pure: the
 * server code is src/lib/coach/chat.ts and src/lib/coach/chat-tools.ts.
 */

import type { ThresholdKind } from "@/db/schema";
import type { ProgramEditInput } from "@/lib/coach/program-edit";
import { COACH_MODEL_DEFAULT, coachChangeTitle, type ChangeOutcome, type CoachChange, type SessionName, weekday } from "@/lib/utils/coach";
import { thresholdCardTitle, type ThresholdCardChange } from "@/lib/utils/threshold-card";
import type { Workout } from "@/lib/utils/workout-steps";
import type { StrengthPatch } from "@/lib/utils/strength-fix";

/** Sonnet 5.5 at full price; the chat never picks Opus (D4 holds the cost). */
export const CHAT_MODEL = COACH_MODEL_DEFAULT;
export const CHAT_MAX_TOKENS = 4_000;
/** Model calls in one answer: the first, and at most four more after tool results. */
export const CHAT_MAX_ROUNDS = 5;
/** The longest tool result sent to the model, in characters. */
export const CHAT_TOOL_RESULT_MAX = 12_000;
/** The longest message a user can send. */
export const CHAT_TEXT_MAX = 2_000;
/** Messages a user can send in one day (D4). */
export const CHAT_DAILY_MESSAGES = 50;
/** What an answer in progress counts against the monthly limit until its real cost is in. */
export const CHAT_ESTIMATE_USD = 0.15;
/** Earlier turns sent with a message, so a long chat stays cheap. */
export const CHAT_HISTORY_TURNS = 20;
/** Turns are deleted this many days after they were made (D5). */
export const CHAT_KEEP_DAYS = 90;
/** A pending turn older than this was cut (a deploy or a crash) and is marked failed. */
export const CHAT_STALE_MS = 10 * 60 * 1000;
/** The route sends a keep-alive comment this often while the model or a tool works. */
export const CHAT_KEEPALIVE_MS = 5_000;

/**
 * A change the chat may propose: the adaptive coach's kinds, plus a session
 * answered as swapped for another sport. The same shape as `ApplyChange` in
 * src/lib/coach/apply.ts, which writes it.
 */
export type ChatChange =
  | CoachChange
  | { kind: "miss_session"; sessionId: number; expectedVersion: number; missedReason: string; reason: string }
  | DayWorkoutChange
  | StrengthFixChange
  | ProgramEditChange
  // The threshold card (docs/plans/coach-gaps.md, 4b).
  | ThresholdCardChange;

/**
 * A workout for one dated session, that day only (docs/plans/coach-gaps.md,
 * 4a): a hidden one-day program through `day_steps`. The name is built from
 * the steps; `thresholds` are the values the card's numbers used, and Apply
 * refuses when they changed; `clearKey` drops a stored key priority.
 */
export type DayWorkoutChange = {
  kind: "day_workout";
  sessionId: number;
  expectedVersion: number;
  workout: Workout;
  thresholds: Partial<Record<ThresholdKind, number>>;
  clearKey: boolean;
  reason: string;
};

/**
 * A strength correction: a patch to one exercise of one program
 * (docs/plans/coach-gaps.md, package 5). Written by `writeStrengthFix`.
 */
export type StrengthFixChange = { kind: "strength_fix"; programId: number; programExerciseId: number; expectedVersion: number; patch: StrengthPatch; reason: string };

/**
 * A structural edit of one program: swap, add, remove or reorder exercises, a
 * new set list, progression settings or a note, or a new name. The chat's
 * input as the model sent it, run again by `writeProgramEdit` at Apply.
 */
export type ProgramEditChange = { kind: "program_edit"; reason: string } & ProgramEditInput;

/**
 * The extra lines of a card (docs/plans/coach-gaps.md, section 6), built on
 * the server from the code's numbers, never from the model's text: what the
 * change reaches, its steps, the data it rests on, and a warning box.
 */
export type ChatCardLines = {
  scope?: string;
  steps?: { lead: string; text: string }[];
  data?: string[];
  warning?: { label: string; text: string };
};

/** One proposal on an assistant turn: the change, its card text, and what the user did with it. */
export type ChatProposal = { change: ChatChange; title: string; detail: string | null; lines?: ChatCardLines; outcome?: ChangeOutcome | { status: "declined" } };

/** The card text of a proposal, built from the change, never from the model's words. */
export function chatProposalTitle(
  c: ChatChange,
  sessions: ReadonlyMap<number, SessionName>,
  programs: ReadonlyMap<number, string>,
): { title: string; detail: string | null } {
  if (c.kind === "day_workout") {
    const s = sessions.get(c.sessionId);
    return { title: `${s?.name ?? "The session"}${s?.date ? ` on ${weekday(s.date, true)}` : ""} becomes ${c.workout.name}`, detail: null };
  }
  // A strength card's title is built from the slot when it is proposed.
  if (c.kind === "strength_fix") return { title: "Strength correction", detail: null };
  // So is a program edit's, from the program before and after the edit.
  if (c.kind === "program_edit") return { title: "Program change", detail: null };
  if (c.kind === "set_threshold") return { title: thresholdCardTitle(c.thresholdKind, c.value), detail: null };
  if (c.kind !== "miss_session") return coachChangeTitle(c, sessions, programs);
  const s = sessions.get(c.sessionId);
  return { title: `${s?.name ?? "The session"}${s?.date ? ` on ${weekday(s.date, true)}` : ""} as swapped`, detail: c.missedReason };
}

/**
 * A tool result as the model gets it: compact JSON with nulls left out, cut
 * to `max` characters. A cut result says so, so the model can ask for less.
 */
export function clipToolResult(value: unknown, max = CHAT_TOOL_RESULT_MAX): string {
  const json = JSON.stringify(value, (_k, v) => (v === null ? undefined : v)) ?? "null";
  if (json.length <= max) return json;
  return JSON.stringify({ truncated: true, note: "The result was too long. Ask for a shorter range.", part: json.slice(0, max - 120) });
}

/**
 * The route's checks, in order: logged in (401), an admin with the coach on
 * (403), and a request from the app's own page (403), since a cookie alone
 * would let another site post in the user's name.
 */
export function chatRequestProblem(p: { loggedIn: boolean; allowed: boolean; origin: string | null; host: string | null }): { status: 401 | 403; error: string } | null {
  if (!p.loggedIn) return { status: 401, error: "Log in first." };
  if (!p.allowed) return { status: 403, error: "The coach chat is not on for this account." };
  if (!p.origin || !p.host) return { status: 403, error: "Bad origin." };
  let originHost: string;
  try {
    originHost = new URL(p.origin).host;
  } catch {
    return { status: 403, error: "Bad origin." };
  }
  return originHost === p.host ? null : { status: 403, error: "Bad origin." };
}

/** One server-sent event. */
export function sseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** What the screen says while a tool runs. */
const TOOL_LABELS: Record<string, string> = {
  get_sessions: "Reading your plan",
  get_compliance: "Reading your weeks",
  get_cycle: "Reading your cycle",
  get_garmin_activities: "Reading Garmin",
  get_garmin_activity: "Reading a Garmin activity",
  get_memory: "Reading coach memory",
  get_athlete: "Reading your profile",
  get_thresholds: "Reading your thresholds",
  get_program: "Reading a program",
  get_session_check: "Checking a session",
  get_training_load: "Reading your training load",
  get_readiness: "Reading your readiness",
  get_exercise_history: "Reading your lifts",
  find_exercises: "Reading the exercise list",
};
export function chatToolLabel(name: string): string {
  return TOOL_LABELS[name] ?? (name.startsWith("propose_") ? "Writing a proposal" : "Working");
}

/** A server-sent event read back on the screen. */
export type SseMessage = { event: string; data: unknown };

/**
 * Split a stream's text into whole events. Returns the events and the text
 * left over, which is the start of an event still coming. Comments (the
 * keep-alive pings) are dropped.
 */
export function parseSse(buffer: string): { events: SseMessage[]; rest: string } {
  const parts = buffer.split("\n\n");
  const rest = parts.pop() ?? "";
  const events: SseMessage[] = [];
  for (const part of parts) {
    let event = "message";
    const data: string[] = [];
    for (const line of part.split("\n")) {
      if (line.startsWith("event: ")) event = line.slice(7);
      else if (line.startsWith("data: ")) data.push(line.slice(6));
    }
    if (!data.length) continue;
    try {
      events.push({ event, data: JSON.parse(data.join("\n")) });
    } catch {
      // A broken event is skipped; the saved answer is reloaded at the end.
    }
  }
  return { events, rest };
}

/** The month's cost line under the input. */
export function chatCostLine(spent: number, limit: number): string {
  return `This month $${spent.toFixed(2)} of $${limit % 1 === 0 ? limit : limit.toFixed(2)}`;
}

/** One turn as the screen shows it: the change itself stays on the server. */
export type ChatTurnView = {
  id: number;
  role: "user" | "assistant";
  text: string;
  status: "pending" | "done" | "failed";
  proposals: { title: string; detail: string | null; reason: string; lines?: ChatCardLines; outcome: ChatProposal["outcome"] | null }[];
};

export function chatTurnView(t: { id: number; role: "user" | "assistant"; text: string; status: "pending" | "done" | "failed"; proposals: unknown }): ChatTurnView {
  const proposals = ((t.proposals ?? []) as ChatProposal[]).map((p) => ({ title: p.title, detail: p.detail, reason: p.change.reason, ...(p.lines && { lines: p.lines }), outcome: p.outcome ?? null }));
  return { id: t.id, role: t.role, text: t.text, status: t.status, proposals };
}
