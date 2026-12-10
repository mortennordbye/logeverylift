/**
 * The adaptive coach's pure rules (docs/plans/adaptive-coach.md): what one
 * check sends to the model, whether a check needs a call at all, and which
 * model it uses. No database here; src/lib/coach/facts.ts collects the facts.
 */

import type { SessionCompliance } from "@/lib/session-compliance";
import type { OffPlanPattern } from "@/lib/utils/off-plan";
import type { Mark } from "@/lib/utils/session-check";
import type { ReadinessFlag } from "@/lib/utils/training-limits";
import { SET_VOLUME_MAX, SET_VOLUME_MIN } from "@/lib/utils/cycle-volume";
import { addDaysStr } from "@/lib/utils/planned-sessions";
import { mondayOf } from "@/lib/utils/session-compliance";
import type { PushPayload } from "@/lib/utils/ride-pushes";
import { z } from "zod";

export const COACH_MODEL_DEFAULT = "claude-sonnet-5-5";
export const COACH_MODEL_HARD = "claude-opus-5-5";
export type CoachModel = typeof COACH_MODEL_DEFAULT | typeof COACH_MODEL_HARD;

/** Days of planned vs done the coach reads, back from today. */
export const COACH_HISTORY_DAYS = 14;
/** Days ahead the coach reads, so it can move a session into them. */
export const COACH_AHEAD_DAYS = 7;
/** A race this close makes every check a hard one (D5). */
export const COACH_RACE_SOON_DAYS = 28;

/** The client id on the adaptive coach's revisions. */
export const COACH_CLIENT_ID = "adaptive-coach";
/** The client id on the coach chat's revisions (docs/plans/coach-chat-and-swap.md, B). */
export const COACH_CHAT_CLIENT_ID = "coach-chat";
/** Their names in Changes. They are the app's own writers, so they have no OAuth client row. */
export const COACH_CLIENT_NAMES: Record<string, string> = { [COACH_CLIENT_ID]: "Coach check", [COACH_CHAT_CLIENT_ID]: "Coach chat" };

export type CoachTrigger =
  | { kind: "workout"; workoutSessionIds: number[] }
  | { kind: "missed"; plannedSessionIds: number[] }
  /** Bike or run sessions done on the watch alone, once Garmin has the activity (docs/plans/coach-gaps.md, package 2). */
  | { kind: "garmin"; plannedSessionIds: number[] };

/**
 * The step check of one ride or run the check is about (docs/plans/coach-gaps.md,
 * package 2): each metric's average over the work steps against the plan, and
 * the time, as the Home "Last session" widget shows them.
 */
export type SessionCheckFact = {
  sessionId: number | null;
  name: string;
  sport: "bike" | "run";
  test?: true;
  metrics: { metric: string; value: string; plan: string; mark: Mark }[];
  time: { value: string; plan: string; mark: Mark } | null;
};

export type CoachFacts = {
  today: string;
  trigger: CoachTrigger;
  athlete: {
    enduranceLevel: string | null;
    strengthGoal: string | null;
    hoursPerWeek: number | null;
    availableDays: number[] | null;
    longDay: number | null;
  } | null;
  injuries: { area: string; side: string | null; description: string; avoid: string | null; status: string }[];
  memory: { id: number; kind: string; date: string; text: string }[];
  cycle: {
    id: number;
    name: string;
    week: number;
    durationWeeks: number;
    phaseType: string | null;
    goal: string | null;
    adaptationPct: number;
    version: number;
  } | null;
  race: { name: string; date: string; distance: string | null; priority: string } | null;
  /** Planned sessions from COACH_HISTORY_DAYS back to COACH_AHEAD_DAYS ahead. */
  sessions: SessionCompliance[];
  readiness: ReadinessFlag | null;
  /** The step check of the rides and runs the trigger is about; empty for a miss check. */
  check: SessionCheckFact[];
  /** Off-plan patterns not told yet (src/lib/utils/off-plan.ts); empty for a miss check. */
  offPlan: OffPlanPattern[];
  /** The keys of every pattern that holds now, kept on the check when it goes out (told); null when none were read. Not sent. */
  patternKeys: string[] | null;
};

/** The sessions the trigger is about: the one the workout counted for, or the missed ones. */
export function triggerSessions(f: CoachFacts): SessionCompliance[] {
  const t = f.trigger;
  if (t.kind === "workout") return f.sessions.filter((s) => s.loggedSessionId != null && t.workoutSessionIds.includes(s.loggedSessionId));
  return f.sessions.filter((s) => t.plannedSessionIds.includes(s.id));
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/**
 * Whether a check is worth a call (section 7, rule 2). A miss check with no
 * miss, or a workout that ran as planned on a day with no readiness flag, has
 * nothing to decide. A workout that counted for no planned session is extra
 * load, so it is checked. An off-plan pattern not told yet is worth a call
 * (docs/plans/coach-gaps.md, package 2); one step out alone is not.
 */
export function needsCall(f: CoachFacts): boolean {
  const mine = triggerSessions(f);
  if (f.trigger.kind === "missed") return mine.some((s) => s.state === "missed" || s.state === "planned" || s.state === "unconfirmed");
  if (f.offPlan.length) return true;
  if (f.readiness) return true;
  // A workout that counted for no planned session is extra load.
  const t = f.trigger;
  if (t.kind === "workout" && t.workoutSessionIds.some((id) => !mine.some((s) => s.loggedSessionId === id))) return true;
  return mine.some((s) => s.band !== "green" && s.band !== "done");
}

/** Sonnet by default; Opus for the hard cases of D5. */
export function pickModel(f: CoachFacts): CoachModel {
  const mine = triggerSessions(f);
  if (f.trigger.kind === "missed" && mine.some((s) => s.priority === "key")) return COACH_MODEL_HARD;
  const monday = mondayOf(f.today);
  const missedThisWeek = f.sessions.filter(
    (s) => s.date >= monday && s.date <= f.today && (s.state === "missed" || (f.trigger.kind === "missed" && mine.includes(s))),
  ).length;
  if (missedThisWeek >= 2) return COACH_MODEL_HARD;
  if (f.readiness) return COACH_MODEL_HARD;
  if (f.race && f.race.date >= f.today && daysBetween(f.today, f.race.date) <= COACH_RACE_SOON_DAYS) return COACH_MODEL_HARD;
  return COACH_MODEL_DEFAULT;
}

/** One session, short: only what the coach decides on, with the version a change must quote. */
export function compactSession(s: SessionCompliance) {
  return {
    id: s.id,
    version: s.version,
    date: s.date,
    pos: s.position,
    name: s.label ?? s.programName,
    programId: s.programId,
    sport: s.sport,
    priority: s.priority,
    hard: s.hard,
    state: s.state,
    band: s.band,
    planned: s.planned,
    done: s.done,
    ratio: s.ratio,
    missedReason: s.missedReason,
    skipReason: s.skipReason,
    touched: s.touched,
  };
}

/** The user message of one check: compact JSON, nulls left out (section 7, rule 4). */
export function coachUserMessage(f: CoachFacts): string {
  const from = addDaysStr(f.today, -COACH_HISTORY_DAYS);
  const to = addDaysStr(f.today, COACH_AHEAD_DAYS);
  const body = {
    today: f.today,
    trigger: { ...f.trigger, sessions: triggerSessions(f).map((s) => s.id) },
    athlete: f.athlete,
    injuries: f.injuries,
    memory: f.memory,
    cycle: f.cycle,
    race: f.race,
    readiness: f.readiness,
    sessions: f.sessions.filter((s) => s.date >= from && s.date <= to).map(compactSession),
    check: f.check.length ? f.check : undefined,
    // The key is the app's own bookkeeping.
    offPlan: f.offPlan.length ? f.offPlan.map((p) => ({ ...p, key: undefined })) : undefined,
  };
  return JSON.stringify(body, (_k, v) => (v === null ? undefined : v));
}

// ── The proposal the model returns (section 2) ───────────────────────────────

export const COACH_CHANGE_KINDS = ["move_session", "skip_session", "change_session", "set_volume", "add_memory"] as const;
export const COACH_MEMORY_KINDS_OUT = ["preference", "limit", "observation", "decision"] as const;
export const SUMMARY_MAX = 280;
export const REASON_MAX = 400;
export const MAX_CHANGES = 6;

const nullable = (type: string, extra: Record<string, unknown> = {}) => ({ type: [type, "null"], ...extra });

/**
 * The JSON schema of `output_config.format`. Flat on purpose: one object per
 * change with every field present and null where the kind does not use it,
 * so the model has one shape to fill. The kinds are checked again in code.
 */
export function proposalJsonSchema() {
  return {
    type: "object",
    additionalProperties: false,
    required: ["summary", "changes"],
    properties: {
      summary: { type: "string", description: `One or two plain sentences, at most ${SUMMARY_MAX} characters: what you saw and what you propose.` },
      changes: {
        type: "array",
        description: `At most ${MAX_CHANGES} changes. An empty list when the plan should stay as it is.`,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["kind", "sessionId", "cycleId", "expectedVersion", "date", "position", "programId", "label", "notes", "pct", "memoryKind", "text", "reason"],
          properties: {
            kind: { type: "string", enum: [...COACH_CHANGE_KINDS] },
            sessionId: nullable("integer"),
            cycleId: nullable("integer"),
            expectedVersion: nullable("integer"),
            date: nullable("string", { description: "YYYY-MM-DD" }),
            position: nullable("integer"),
            programId: nullable("integer"),
            label: nullable("string"),
            notes: nullable("string"),
            pct: nullable("integer"),
            memoryKind: { anyOf: [{ type: "string", enum: [...COACH_MEMORY_KINDS_OUT] }, { type: "null" }] },
            text: nullable("string"),
            reason: { type: "string", description: `Why, for the athlete, at most ${REASON_MAX} characters. Name the data and the rule.` },
          },
        },
      },
    },
  };
}

const reason = z.string().trim().min(1).max(REASON_MAX);
const id = z.number().int().positive();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const coachChangeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("move_session"), sessionId: id, expectedVersion: id, date: day, position: z.number().int().min(1).max(3).nullish(), reason }),
  z.object({ kind: z.literal("skip_session"), sessionId: id, expectedVersion: id, reason }),
  z.object({
    kind: z.literal("change_session"),
    sessionId: id,
    expectedVersion: id,
    programId: id.nullish(),
    label: z.string().max(100).nullish(),
    notes: z.string().max(500).nullish(),
    reason,
  }),
  z.object({ kind: z.literal("set_volume"), cycleId: id, expectedVersion: id, pct: z.number().int().min(SET_VOLUME_MIN).max(SET_VOLUME_MAX), reason }),
  z.object({ kind: z.literal("add_memory"), memoryKind: z.enum(COACH_MEMORY_KINDS_OUT), text: z.string().trim().min(1).max(500), reason }),
]);
export type CoachChange = z.infer<typeof coachChangeSchema>;
export type DroppedChange = { change: unknown; why: string };

/** The model's JSON, checked: the changes that parse, and the ones that do not with why. */
export function parseProposal(text: string): { summary: string; changes: CoachChange[]; dropped: DroppedChange[] } | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const top = z.object({ summary: z.string().trim().min(1), changes: z.array(z.unknown()) }).safeParse(raw);
  if (!top.success) return null;
  const changes: CoachChange[] = [];
  const dropped: DroppedChange[] = [];
  for (const c of top.data.changes.slice(0, MAX_CHANGES)) {
    // The flat schema sends every field; a null the kind does not use must not fail it.
    const clean = c && typeof c === "object" ? Object.fromEntries(Object.entries(c).filter(([, v]) => v !== null)) : c;
    const parsed = coachChangeSchema.safeParse(clean);
    if (parsed.success) changes.push(parsed.data);
    else dropped.push({ change: c, why: "invalid" });
  }
  for (const c of top.data.changes.slice(MAX_CHANGES)) dropped.push({ change: c, why: "too_many" });
  return { summary: top.data.summary.slice(0, SUMMARY_MAX), changes, dropped };
}

// ── Cost (section 7) ─────────────────────────────────────────────────────────

/** US dollars per million tokens, standard rates; batches pay half. */
const PRICES: Record<CoachModel, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  [COACH_MODEL_DEFAULT]: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  [COACH_MODEL_HARD]: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
};

export type CoachUsage = {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
};

/** Standard-rate cost in US dollars, not rounded. An unknown model is priced as the dearest. */
function fullCostUsd(model: string, u: CoachUsage): number {
  const p = PRICES[model as CoachModel] ?? PRICES[COACH_MODEL_HARD];
  const full =
    u.input_tokens * p.input + u.output_tokens * p.output + (u.cache_read_input_tokens ?? 0) * p.cacheRead + (u.cache_creation_input_tokens ?? 0) * p.cacheWrite;
  return full / 1_000_000;
}

/** The cost of one batch result in US dollars, rounded to 4 decimals. */
export function batchCostUsd(model: string, u: CoachUsage): number {
  return Math.round((fullCostUsd(model, u) / 2) * 10_000) / 10_000;
}

/** The cost of one chat model call at full price (the chat streams, no batch), rounded to 4 decimals. */
export function chatCostUsd(model: string, u: CoachUsage): number {
  return Math.round(fullCostUsd(model, u) * 10_000) / 10_000;
}

// ── The Home card and review sheet (section 5, step 5) ───────────────────────

/** What happened to one change at Accept. */
export type ChangeOutcome = { status: "applied" } | { status: "not_picked" } | { status: "refused"; why: string };
export type StoredChange = CoachChange & { outcome?: ChangeOutcome };

export type CoachCardChange = { index: number; title: string; detail: string | null; reason: string };
export type CoachCardView = { id: number; headline: string; meta: string; summary: string; changes: CoachCardChange[] };

/** A planned session as a label: its name and its day. */
export type SessionName = { name: string; date: string | null };

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function weekday(date: string, short = false): string {
  const name = WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
  return short ? name.slice(0, 3) : name;
}

export function modelLabel(model: string | null): string | null {
  if (model === COACH_MODEL_DEFAULT) return "Sonnet 5.5";
  if (model === COACH_MODEL_HARD) return "Opus 5.5";
  return null;
}

/** "After Tuesday's Bike intervals", "Missed today's Tempo run", "Swapped Saturday's Long ride". */
export function coachHeadline(trigger: string, day: string, names: string[], today?: string): string {
  const when = day === today ? "today's" : day === (today && addDaysStr(today, -1)) ? "yesterday's" : `${weekday(day)}'s`;
  if (trigger === "workout" || trigger === "garmin") return names.length ? `After ${when} ${names.join(" and ")}` : `After ${when} workout`;
  const verb = trigger === "swap" ? "Swapped" : "Missed";
  if (names.length === 0) return `${verb} a session on ${weekday(day)}`;
  if (names.length === 1) return `${verb} ${when} ${names[0]}`;
  return `${verb} ${names.length} sessions on ${weekday(day)}`;
}

/** One line per change, as the sheet shows it. No colons (UI copy rule). */
export function coachChangeTitle(
  c: CoachChange,
  sessions: ReadonlyMap<number, SessionName>,
  programs: ReadonlyMap<number, string>,
): { title: string; detail: string | null } {
  const s = "sessionId" in c ? sessions.get(c.sessionId) : undefined;
  const name = s?.name ?? "the session";
  const on = s?.date ? ` on ${weekday(s.date, true)}` : "";
  switch (c.kind) {
    case "move_session":
      return { title: `Move ${name}${s?.date ? ` from ${weekday(s.date, true)}` : ""} to ${weekday(c.date, true)}`, detail: null };
    case "skip_session":
      return { title: `Skip ${name}${on}`, detail: null };
    case "change_session": {
      const program = c.programId != null ? programs.get(c.programId) : undefined;
      if (program) return { title: `${s?.date ? weekday(s.date, true) : "The session"} becomes ${program}`, detail: c.notes ?? null };
      if (c.label) return { title: `Rename ${name}${on} to ${c.label}`, detail: c.notes ?? null };
      return { title: `New notes for ${name}${on}`, detail: c.notes ?? null };
    }
    case "set_volume":
      return { title: `This week's endurance volume at ${c.pct}% of plan`, detail: null };
    case "add_memory":
      return { title: "Keep a note for the coach", detail: c.text };
  }
}

/**
 * The push when a proposal with changes opens (section 3, step 6). Only the
 * count: the summary can name health details and stays in the app. A
 * proposal with no changes sends no push. The body never repeats the title.
 */
export function coachPushPayload(id: number, changes: number): PushPayload {
  return {
    title: "Coach",
    body: `${changes} plan ${changes === 1 ? "change" : "changes"} for this week · Tap to review`,
    tag: "coach",
    url: `/?coach=${id}`,
  };
}
