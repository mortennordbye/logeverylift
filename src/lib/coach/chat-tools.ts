/**
 * The coach chat's tools (docs/plans/coach-chat-and-swap.md, B2, step 4).
 * Server-only. The read tools call the functions the MCP tools use
 * (src/lib/coach/reads.ts). The propose tools write nothing: each checks its
 * change against the user's own data, reads the version a write must quote,
 * and stores the change on the turn. The user applies it with a tap.
 */

import type Anthropic from "@anthropic-ai/sdk";
import { db } from "@/db";
import { plannedSessions, programs } from "@/db/schema";
import { getAthleteProfile, listInjuries } from "@/lib/athlete-profile";
import { listCoachMemory } from "@/lib/coach-memory";
import { activeCycle } from "@/lib/coach/facts";
import { complianceSummary, garminActivityList, plannedSessionsDetail, trainingCycleDetail } from "@/lib/coach/reads";
import { garminAllowedFor } from "@/lib/garmin/access";
import { livePlannedSessions, livePrograms } from "@/lib/plan-live";
import { missedReasonText } from "@/lib/utils/checkin";
import { COACH_MEMORY_KINDS_OUT, MAX_CHANGES, REASON_MAX, coachChangeSchema } from "@/lib/utils/coach";
import { chatProposalTitle, type ChatChange, type ChatProposal } from "@/lib/utils/coach-chat";
import { SET_VOLUME_MAX, SET_VOLUME_MIN } from "@/lib/utils/cycle-volume";
import { addDaysStr } from "@/lib/utils/planned-sessions";
import { and, eq, isNull, or } from "drizzle-orm";
import { z } from "zod";

/** The most days one get_sessions call reads. */
export const CHAT_SESSION_DAYS_MAX = 31;

const day = { type: "string", description: "YYYY-MM-DD" } as const;
const reason = { type: "string", description: "Why, in two or three short sentences: the data, the rule, what the athlete should do." } as const;
const sessionId = { type: "integer", description: "The session id from get_sessions." } as const;

export const CHAT_TOOLS: Anthropic.Tool[] = [
  {
    name: "get_sessions",
    description: `The athlete's planned sessions from one day to another (at most ${CHAT_SESSION_DAYS_MAX} days): id, version, date, name, sport, priority, state (planned, done, missed, unconfirmed, illness, sick, skipped), band, planned and done time and distance, missedReason, load, suggestedMoveTo, readinessSwap and heavy-legs notes.`,
    input_schema: { type: "object", properties: { from: day, to: day }, required: ["from", "to"] },
  },
  {
    name: "get_compliance",
    description: "Planned versus done per week over the last weeks (1-12), with the bands and the counts per sport.",
    input_schema: { type: "object", properties: { weeks: { type: "integer", minimum: 1, maximum: 12 } } },
  },
  {
    name: "get_cycle",
    description: "The active training cycle: name, week, goal, this week's volume percent, its race, its slots and the limit warnings of this week.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "get_garmin_activities",
    description: "The athlete's recent Garmin activities, newest first: date, sport, name, minutes, km, load, mean heart rate and cadence.",
    input_schema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 30 } } },
  },
  {
    name: "get_memory",
    description: "Coach memory: preferences, life limits, observations and decisions from earlier conversations.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "get_athlete",
    description: "The athlete profile (level, available days, hours a week, long day, strength goal) and the current injuries.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "propose_move",
    description: "Propose to move one session to another day (today or later). The athlete sees a card and taps Apply.",
    input_schema: { type: "object", properties: { sessionId, date: day, position: { type: "integer", minimum: 1, maximum: 3 }, reason }, required: ["sessionId", "date", "reason"] },
  },
  {
    name: "propose_skip",
    description: "Propose to skip one coming session.",
    input_schema: { type: "object", properties: { sessionId, reason }, required: ["sessionId", "reason"] },
  },
  {
    name: "propose_change",
    description: "Propose to change one session: another program (programId), a new label, or new notes.",
    input_schema: {
      type: "object",
      properties: { sessionId, programId: { type: "integer" }, label: { type: "string", maxLength: 100 }, notes: { type: "string", maxLength: 500 }, reason },
      required: ["sessionId", "reason"],
    },
  },
  {
    name: "propose_volume",
    description: `Propose this week's endurance volume as a percent of the plan (${SET_VOLUME_MIN}-${SET_VOLUME_MAX}). Lasts one week.`,
    input_schema: { type: "object", properties: { pct: { type: "integer", minimum: SET_VOLUME_MIN, maximum: SET_VOLUME_MAX }, reason }, required: ["pct", "reason"] },
  },
  {
    name: "propose_memory",
    description: "Propose a coach memory entry: a fact worth keeping for later conversations.",
    input_schema: {
      type: "object",
      properties: { memoryKind: { type: "string", enum: [...COACH_MEMORY_KINDS_OUT] }, text: { type: "string", maxLength: 500 }, reason },
      required: ["memoryKind", "text", "reason"],
    },
  },
  {
    name: "propose_swap",
    description:
      "Propose to record a planned session of today or earlier as swapped for another sport, such as a run done in place of a ride. It counts as missed with the reason, so the week stays honest. did: what the athlete did instead, short, such as 'Run 58 min'.",
    input_schema: { type: "object", properties: { sessionId, did: { type: "string", maxLength: 120 }, reason }, required: ["sessionId", "did", "reason"] },
  },
];

/** What a tool call needs: the caller, today, and the turn's proposals so far. */
export type ToolContext = { userId: string; today: string; proposals: ChatProposal[] };

const text = (max: number) => z.string().trim().min(1).max(max);
const ids = z.number().int().positive();
const inputs = {
  get_sessions: z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
  get_compliance: z.object({ weeks: z.number().int().min(1).max(12).optional() }),
  get_garmin_activities: z.object({ limit: z.number().int().min(1).max(30).optional() }),
  propose_move: z.object({ sessionId: ids, date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), position: z.number().int().min(1).max(3).optional(), reason: text(REASON_MAX) }),
  propose_skip: z.object({ sessionId: ids, reason: text(REASON_MAX) }),
  propose_change: z.object({ sessionId: ids, programId: ids.optional(), label: text(100).optional(), notes: text(500).optional(), reason: text(REASON_MAX) }),
  propose_volume: z.object({ pct: z.number().int().min(SET_VOLUME_MIN).max(SET_VOLUME_MAX), reason: text(REASON_MAX) }),
  propose_memory: z.object({ memoryKind: z.enum(COACH_MEMORY_KINDS_OUT), text: text(500), reason: text(REASON_MAX) }),
  propose_swap: z.object({ sessionId: ids, did: text(120), reason: text(REASON_MAX) }),
};

/** A planned session of the user's, with what a card needs. Null when it is not theirs. */
async function ownSession(userId: string, id: number) {
  const [s] = await db
    .select({ id: plannedSessions.id, version: plannedSessions.version, date: plannedSessions.date, label: plannedSessions.label, programName: programs.name })
    .from(plannedSessions)
    // plan-read: includes deleted programs, only for the session's name.
    .leftJoin(programs, eq(programs.id, plannedSessions.programId))
    .where(and(eq(plannedSessions.id, id), eq(plannedSessions.userId, userId), livePlannedSessions));
  return s ?? null;
}

/** A live program's name, when the session may run it: never another session's one-day copy. */
async function ownProgramName(userId: string, id: number, sessionId: number): Promise<string | null> {
  const [p] = await db
    .select({ name: programs.name })
    .from(programs)
    .where(and(eq(programs.id, id), eq(programs.userId, userId), livePrograms, or(isNull(programs.forPlannedSessionId), eq(programs.forPlannedSessionId, sessionId))));
  return p?.name ?? null;
}

/** Store a checked change as a proposal; the model gets the card's title back. */
async function propose(ctx: ToolContext, change: ChatChange, session: { name: string; date: string | null } | null, programName: string | null = null) {
  if (ctx.proposals.length >= MAX_CHANGES) return { error: `At most ${MAX_CHANGES} proposals in one answer.` };
  const sessions = new Map(session && "sessionId" in change ? [[change.sessionId, session]] : []);
  const progs = new Map(programName && change.kind === "change_session" && change.programId != null ? [[change.programId, programName]] : []);
  const card = chatProposalTitle(change, sessions, progs);
  ctx.proposals.push({ change, ...card });
  return { proposed: card.title, note: "The athlete sees this as a card and decides. Nothing has changed yet." };
}

/** Run one tool call. Returns what the model gets; never throws for bad input. */
export async function runChatTool(ctx: ToolContext, name: string, input: unknown): Promise<unknown> {
  const { userId, today } = ctx;
  switch (name) {
    case "get_sessions": {
      const a = inputs.get_sessions.safeParse(input);
      if (!a.success || a.data.to < a.data.from || a.data.to > addDaysStr(a.data.from, CHAT_SESSION_DAYS_MAX)) return { error: `from and to as YYYY-MM-DD, at most ${CHAT_SESSION_DAYS_MAX} days` };
      return { today, ...(await plannedSessionsDetail(userId, a.data.from, a.data.to)) };
    }
    case "get_compliance": {
      const a = inputs.get_compliance.safeParse(input ?? {});
      return complianceSummary(userId, a.success ? (a.data.weeks ?? 4) : 4);
    }
    case "get_cycle": {
      const c = await activeCycle(userId, today);
      if (!c) return { cycle: null };
      const d = await trainingCycleDetail(userId, c.id);
      if (!d) return { cycle: null };
      return {
        cycle: { id: c.id, version: c.version, name: c.name, week: c.week, durationWeeks: c.durationWeeks, goal: c.goal, phaseType: c.phaseType, volumePct: c.adaptationPct },
        race: d.race,
        slots: d.slots.map((s) => ({ dayOfWeek: s.dayOfWeek, order: s.orderIndex, label: s.label, program: s.program?.name ?? null })),
        limitWarnings: "limitWarnings" in d ? d.limitWarnings : undefined,
      };
    }
    case "get_garmin_activities": {
      if (!(await garminAllowedFor(userId))) return { error: "Garmin is not on for this account." };
      const a = inputs.get_garmin_activities.safeParse(input ?? {});
      return garminActivityList(userId, a.success ? (a.data.limit ?? 10) : 10);
    }
    case "get_memory":
      return (await listCoachMemory(userId)).map((m) => ({ kind: m.kind, date: m.entryDate, text: m.text }));
    case "get_athlete": {
      const [p, injuries] = await Promise.all([getAthleteProfile(userId), listInjuries(userId, false)]);
      return {
        profile: p && { enduranceLevel: p.enduranceLevel, strengthGoal: p.strengthGoal, hoursPerWeek: p.hoursPerWeek, availableDays: p.availableDays, longDay: p.longDay },
        injuries: injuries.map((i) => ({ area: i.area, side: i.side, description: i.description, avoid: i.avoid, status: i.status })),
      };
    }
    case "propose_move":
    case "propose_skip":
    case "propose_change":
    case "propose_swap": {
      const a = inputs[name].safeParse(input);
      if (!a.success) return { error: "Bad input", issues: a.error.issues.map((i) => i.path.join(".")) };
      const s = await ownSession(userId, a.data.sessionId);
      if (!s) return { error: "No such session." };
      const label = { name: s.label ?? s.programName ?? "Session", date: s.date };
      const base = { sessionId: s.id, expectedVersion: s.version, reason: a.data.reason };
      if (name === "propose_swap") {
        if (!s.date || s.date > today) return { error: "Only a session of today or earlier can be swapped." };
        const d = a.data as z.infer<typeof inputs.propose_swap>;
        return propose(ctx, { kind: "miss_session", ...base, missedReason: missedReasonText("Another sport", d.did) }, label);
      }
      if (name === "propose_move") {
        const d = a.data as z.infer<typeof inputs.propose_move>;
        if (d.date < today) return { error: "A session moves to today or later." };
        return propose(ctx, coachChangeSchema.parse({ kind: "move_session", ...base, date: d.date, position: d.position }), label);
      }
      if (name === "propose_skip") return propose(ctx, coachChangeSchema.parse({ kind: "skip_session", ...base }), label);
      const d = a.data as z.infer<typeof inputs.propose_change>;
      if (d.programId == null && d.label == null && d.notes == null) return { error: "Give a programId, a label or notes." };
      const program = d.programId != null ? await ownProgramName(userId, d.programId, s.id) : null;
      if (d.programId != null && !program) return { error: "No such program." };
      return propose(ctx, coachChangeSchema.parse({ kind: "change_session", ...base, programId: d.programId, label: d.label, notes: d.notes }), label, program);
    }
    case "propose_volume": {
      const a = inputs.propose_volume.safeParse(input);
      if (!a.success) return { error: "Bad input" };
      const c = await activeCycle(userId, today);
      if (!c) return { error: "There is no active cycle." };
      return propose(ctx, coachChangeSchema.parse({ kind: "set_volume", cycleId: c.id, expectedVersion: c.version, pct: a.data.pct, reason: a.data.reason }), null);
    }
    case "propose_memory": {
      const a = inputs.propose_memory.safeParse(input);
      if (!a.success) return { error: "Bad input" };
      return propose(ctx, coachChangeSchema.parse({ kind: "add_memory", memoryKind: a.data.memoryKind, text: a.data.text, reason: a.data.reason }), null);
    }
    default:
      return { error: `No tool named ${name}.` };
  }
}
