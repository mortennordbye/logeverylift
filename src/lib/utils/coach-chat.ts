/**
 * The coach chat's rules (docs/plans/coach-chat-and-swap.md, B2). Pure: the
 * server code is src/lib/coach/chat.ts and src/lib/coach/chat-tools.ts.
 */

import { COACH_MODEL_DEFAULT, coachChangeTitle, type ChangeOutcome, type CoachChange, type SessionName, weekday } from "@/lib/utils/coach";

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
export type ChatChange = CoachChange | { kind: "miss_session"; sessionId: number; expectedVersion: number; missedReason: string; reason: string };

/** One proposal on an assistant turn: the change, its card text, and what the user did with it. */
export type ChatProposal = { change: ChatChange; title: string; detail: string | null; outcome?: ChangeOutcome | { status: "declined" } };

/** The card text of a proposal, built from the change, never from the model's words. */
export function chatProposalTitle(
  c: ChatChange,
  sessions: ReadonlyMap<number, SessionName>,
  programs: ReadonlyMap<number, string>,
): { title: string; detail: string | null } {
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
