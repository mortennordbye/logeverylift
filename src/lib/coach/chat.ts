/**
 * The coach chat (docs/plans/coach-chat-and-swap.md, B2). Server-only.
 *
 * One message is one turn pair: the user's turn and a pending assistant turn
 * are saved before the model is called, so a deploy loses at most the answer
 * in progress. The answer streams from the Messages API with the chat's tools
 * (src/lib/coach/chat-tools.ts), at most CHAT_MAX_ROUNDS model calls. Tokens
 * and cost are saved after each call. The chat has its own monthly limit and
 * a daily message cap per user (D4); the evening checks keep theirs.
 */

import Anthropic from "@anthropic-ai/sdk";
import { db } from "@/db";
import { coachChats, coachChatTurns, plannedSessions, programs } from "@/db/schema";
import { applyCoachChange, refusalText } from "@/lib/coach/apply";
import { coachSystem } from "@/lib/coach/claude";
import { CHAT_TOOLS, runChatTool, type ToolContext } from "@/lib/coach/chat-tools";
import { chatChangeRefusal } from "@/lib/coach/day-workout";
import { env } from "@/lib/env";
import { livePlannedSessions } from "@/lib/plan-live";
import { limitContext } from "@/lib/training-limits";
import { getUserSettings } from "@/lib/user-settings";
import { COACH_CHAT_CLIENT_ID, chatCostUsd } from "@/lib/utils/coach";
import { dateLabel } from "@/lib/utils/date-label";
import {
  CHAT_DAILY_MESSAGES,
  CHAT_ESTIMATE_USD,
  CHAT_HISTORY_TURNS,
  CHAT_KEEP_DAYS,
  CHAT_MAX_ROUNDS,
  CHAT_MAX_TOKENS,
  CHAT_MODEL,
  CHAT_STALE_MS,
  clipToolResult,
  type ChatProposal,
} from "@/lib/utils/coach-chat";
import { instantInZone, localDateStr } from "@/lib/utils/user-date";
import { and, asc, desc, eq, gte, inArray, isNotNull, lt, sql } from "drizzle-orm";

/** The stream the chat reads: text as it comes, then the whole message. */
export type ChatStream = { on(event: "text", listener: (delta: string) => void): unknown; finalMessage(): Promise<Anthropic.Message> };
/** The part of the SDK client the chat uses, so tests pass a fake. */
export type ChatClient = { messages: { stream(body: Anthropic.MessageStreamParams): ChatStream } };

export function chatClient(): ChatClient | null {
  if (!env.ANTHROPIC_API_KEY) return null;
  return new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, ...(env.COACH_CHAT_BASE_URL && { baseURL: env.COACH_CHAT_BASE_URL }) });
}

const CHAT_RULES = `You are the coach in LogEveryLift, a training log for a triathlete who also lifts, talking with the athlete in the app. The athlete trains for a race with a job and a life around it.

Your job: help the athlete train consistently and stay healthy. Answer what they ask, short and concrete.

How to work:
1. Read before you answer. Use the tools for the plan, compliance, the cycle, programs, thresholds, Garmin activities and power, training load, readiness, the step check of a done session, strength history, coach memory and the athlete profile. Never say the app has no data before you read the tool that holds it. Say which data you did not read.
2. Use the rules of the training reference below, and name the rule and its evidence label (Study, Consensus, Coach convention, Inference) when you give advice.
3. When the athlete names a cause ("the run made me tired"), check the data for and against it first, then give a verdict: supported, not supported or unknown, with the numbers.
4. Advice is not a change. To change the plan, call a propose tool. Each proposal becomes a card the athlete applies or declines. Nothing changes without their tap. Propose only what the athlete asked for or agreed to, and change as little as you can.
5. A missed session is skipped, not stacked. A moved session goes to today or later, never next to another hard session.
6. The progression engine owns strength weights and reps. Change them only when its prescription is clearly wrong for the athlete (pain or an injury, a break, logged sets far from the plan) and the athlete asks or agrees: read get_exercise_history and get_program first, then use propose_strength_fix for that one exercise (weight, reps, rep range, RIR, rest, one set more or less). A hotel gym, travel or one bad day is a skip, not a correction: a correction reaches every coming session.
7. Follow coach memory and active injuries. Pain, illness or chest symptoms: tell the athlete to stop and see a doctor.
8. Before a session, to change that day's workout (another sport, or an easier version), use propose_day_workout: read the session's program and get_thresholds first. After a session, when the athlete did another sport in its place, read the Garmin activities, then use propose_swap for that session.
9. Take FTP, threshold heart rates, max HR, threshold paces and cadences only from get_thresholds, never from coach memory or earlier messages: those can be out of date. Give watts, bpm and paces as get_program or get_thresholds give them, and say which threshold and date they come from.
10. To change FTP or a threshold heart rate, use propose_threshold, only when the athlete asks or agrees. Name the rides, runs or tests the value comes from; the card shows their numbers.
11. For a change to the structure of a program, when the athlete asks or agrees, use propose_program_edit: swap an exercise, add, remove or reorder exercises, a new set scheme such as a pyramid or back-off sets, progression settings, or a new name. Read get_program first, and find_exercises for a new exercise. Never edit swim, bike or run steps from the chat.

Writing: plain English, short sentences, active voice, no jargon, no colons in headings, no em dashes. Use weekday names, not dates. Keep answers under 150 words unless the athlete asks for more. Do not repeat a card's text in your answer; say in one line that you proposed it.`;

let systemCache: Anthropic.TextBlockParam[] | null = null;

/** The rules and the training reference, cached at Anthropic: they are the same for every message. */
async function chatSystem(): Promise<Anthropic.TextBlockParam[]> {
  if (!systemCache) {
    const [, reference] = await coachSystem(false);
    systemCache = [{ type: "text", text: CHAT_RULES }, { ...reference, cache_control: { type: "ephemeral" } }];
  }
  return systemCache;
}

/** The tool list with the cache marker on the last tool, so tools and system cache as one prefix. */
const TOOLS: Anthropic.Tool[] = CHAT_TOOLS.map((t, i) => (i === CHAT_TOOLS.length - 1 ? { ...t, cache_control: { type: "ephemeral" } } : t));

// ── Limits (D4) ──────────────────────────────────────────────────────────────

/** Messages the user sent today, in their time zone. */
async function messagesToday(userId: string, now: Date): Promise<number> {
  const { timeZone } = await getUserSettings(userId);
  const midnight = instantInZone(localDateStr(now, timeZone), 0, 0, timeZone);
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(coachChatTurns)
    .where(and(eq(coachChatTurns.userId, userId), eq(coachChatTurns.role, "user"), gte(coachChatTurns.createdAt, midnight)));
  return row?.n ?? 0;
}

// ── A message ────────────────────────────────────────────────────────────────

const DAILY_CAP_TEXT = `That is ${CHAT_DAILY_MESSAGES} messages today. The coach answers again tomorrow.`;
const MONTHLY_LIMIT_TEXT = "The coach chat has used this month's budget. It opens again next month.";

/** This month's cost of every chat, with an estimate for each answer still in progress. */
async function monthSpend(q: Pick<typeof db, "select">, now: Date): Promise<number> {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [spend] = await q
    .select({
      cost: sql<string | null>`sum(${coachChatTurns.costUsd})`,
      pending: sql<string | null>`sum(case when ${coachChatTurns.status} = 'pending' then ${coachChatTurns.estimateUsd} else 0 end)`,
    })
    .from(coachChatTurns)
    .where(gte(coachChatTurns.createdAt, start));
  return Number(spend?.cost ?? 0) + Number(spend?.pending ?? 0);
}

/** Why the user cannot send now (the daily cap or the monthly limit), or null. For the screen. */
export async function chatBlocked(userId: string, now: Date = new Date()): Promise<string | null> {
  if ((await messagesToday(userId, now)) >= CHAT_DAILY_MESSAGES) return DAILY_CAP_TEXT;
  if ((await monthSpend(db, now)) + CHAT_ESTIMATE_USD > env.COACH_CHAT_MONTHLY_USD) return MONTHLY_LIMIT_TEXT;
  return null;
}

export type StartedTurn = { chatId: number; userTurnId: number; turnId: number; userId: string };
export type StartRefusal = { refused: "daily_cap" | "monthly_limit" | "not_found"; message: string };

/**
 * Save the user's message and a pending answer, after the limits. One lock
 * for the whole check and insert, so two tabs cannot both pass the monthly
 * limit with the last few cents.
 */
export async function startChatTurn(p: { userId: string; text: string; chatId?: number; plannedSessionId?: number; now?: Date }): Promise<StartedTurn | StartRefusal> {
  const now = p.now ?? new Date();
  if ((await messagesToday(p.userId, now)) >= CHAT_DAILY_MESSAGES) {
    return { refused: "daily_cap", message: DAILY_CAP_TEXT };
  }
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('coach_chat_spend'))`);
    if ((await monthSpend(tx, now)) + CHAT_ESTIMATE_USD > env.COACH_CHAT_MONTHLY_USD) {
      return { refused: "monthly_limit", message: MONTHLY_LIMIT_TEXT } satisfies StartRefusal;
    }
    let chatId = p.chatId;
    if (chatId != null) {
      const [own] = await tx.select({ id: coachChats.id }).from(coachChats).where(and(eq(coachChats.id, chatId), eq(coachChats.userId, p.userId)));
      if (!own) return { refused: "not_found", message: "That conversation is gone." } satisfies StartRefusal;
      await tx.update(coachChats).set({ updatedAt: now }).where(eq(coachChats.id, chatId));
    } else {
      let sessionId: number | null = null;
      if (p.plannedSessionId != null) {
        const [s] = await tx
          .select({ id: plannedSessions.id })
          .from(plannedSessions)
          .where(and(eq(plannedSessions.id, p.plannedSessionId), eq(plannedSessions.userId, p.userId), livePlannedSessions));
        sessionId = s?.id ?? null;
      }
      [{ id: chatId }] = await tx.insert(coachChats).values({ userId: p.userId, plannedSessionId: sessionId, createdAt: now, updatedAt: now }).returning({ id: coachChats.id });
    }
    const [user] = await tx.insert(coachChatTurns).values({ chatId, userId: p.userId, role: "user", text: p.text, status: "done", createdAt: now, updatedAt: now }).returning({ id: coachChatTurns.id });
    const [answer] = await tx
      .insert(coachChatTurns)
      .values({ chatId, userId: p.userId, role: "assistant", status: "pending", model: CHAT_MODEL, estimateUsd: CHAT_ESTIMATE_USD.toFixed(4), createdAt: now, updatedAt: now })
      .returning({ id: coachChatTurns.id });
    return { chatId, userTurnId: user.id, turnId: answer.id, userId: p.userId };
  });
}

/** The conversation before a turn as model messages: done turns only, one role after the other. */
async function history(chatId: number, beforeTurnId: number): Promise<Anthropic.MessageParam[]> {
  const rows = await db
    .select({ role: coachChatTurns.role, text: coachChatTurns.text, status: coachChatTurns.status, proposals: coachChatTurns.proposals })
    .from(coachChatTurns)
    .where(and(eq(coachChatTurns.chatId, chatId), lt(coachChatTurns.id, beforeTurnId)))
    .orderBy(desc(coachChatTurns.id))
    .limit(CHAT_HISTORY_TURNS);
  const out: Anthropic.MessageParam[] = [];
  for (const r of rows.reverse()) {
    if (r.status !== "done") continue;
    const cards = ((r.proposals ?? []) as ChatProposal[]).map((c) => `[Card: ${c.title} · ${c.outcome?.status ?? "open"}]`);
    const text = [r.text, ...cards].filter(Boolean).join("\n");
    if (!text) continue;
    const last = out[out.length - 1];
    if (last && last.role === r.role) last.content = `${last.content}\n\n${text}`;
    else out.push({ role: r.role, content: text });
  }
  while (out[0]?.role === "assistant") out.shift();
  return out;
}

/** The context line of a chat opened from a session ("Ask the coach"). */
async function sessionContext(chatId: number, userId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: plannedSessions.id, date: plannedSessions.date, label: plannedSessions.label, program: programs.name })
    .from(coachChats)
    .innerJoin(plannedSessions, and(eq(plannedSessions.id, coachChats.plannedSessionId), eq(plannedSessions.userId, userId), livePlannedSessions))
    // plan-read: includes deleted programs, only for the session's name.
    .leftJoin(programs, eq(programs.id, plannedSessions.programId))
    .where(eq(coachChats.id, chatId));
  return row ? `(The athlete opened this chat from the planned session ${row.id}, ${row.label ?? row.program ?? "a session"} on ${row.date}.)` : null;
}

export type ChatEvents = { onText(delta: string): void; onTool(name: string): void };

type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number };

/**
 * Answer one saved message: stream the model, run its tools, store the
 * answer with its proposals. Never throws: a failure marks the turn failed
 * and keeps what was said and paid so far.
 */
export async function runChatTurn(turn: StartedTurn, client: ChatClient, events: ChatEvents, now: Date = new Date()): Promise<{ status: "done" | "failed"; text: string; proposals: ChatProposal[] }> {
  const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  const ctx: ToolContext = { userId: turn.userId, today: localDateStr(now, (await getUserSettings(turn.userId)).timeZone), proposals: [] };
  const toolCalls: { name: string }[] = [];
  let text = "";
  const saveUsage = (extra: Partial<typeof coachChatTurns.$inferInsert> = {}) =>
    db
      .update(coachChatTurns)
      .set({
        inputTokens: usage.input,
        outputTokens: usage.output,
        cacheReadTokens: usage.cacheRead,
        cacheWriteTokens: usage.cacheWrite,
        costUsd: usage.cost.toFixed(4),
        updatedAt: new Date(),
        ...extra,
      })
      .where(eq(coachChatTurns.id, turn.turnId));
  try {
    const [system, messages, context] = await Promise.all([chatSystem(), history(turn.chatId, turn.userTurnId), sessionContext(turn.chatId, turn.userId)]);
    const [mine] = await db.select({ text: coachChatTurns.text }).from(coachChatTurns).where(eq(coachChatTurns.id, turn.userTurnId));
    const now_ = `Today is ${ctx.today}.${context ? ` ${context}` : ""}\n\n${mine.text}`;
    // A message after a failed answer follows the earlier message: one user message, not two in a row.
    const last = messages[messages.length - 1];
    if (last?.role === "user") last.content = `${last.content}\n\n${now_}`;
    else messages.push({ role: "user", content: now_ });

    for (let round = 1; round <= CHAT_MAX_ROUNDS; round++) {
      let started = false;
      const stream = client.messages.stream({ model: CHAT_MODEL, max_tokens: CHAT_MAX_TOKENS, system, tools: TOOLS, messages });
      stream.on("text", (delta) => {
        if (!started && text) {
          text += "\n\n";
          events.onText("\n\n");
        }
        started = true;
        text += delta;
        events.onText(delta);
      });
      const msg = await stream.finalMessage();
      usage.input += msg.usage.input_tokens;
      usage.output += msg.usage.output_tokens;
      usage.cacheRead += msg.usage.cache_read_input_tokens ?? 0;
      usage.cacheWrite += msg.usage.cache_creation_input_tokens ?? 0;
      usage.cost += chatCostUsd(msg.model, msg.usage);
      await saveUsage();

      const uses = msg.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
      if (msg.stop_reason !== "tool_use" || uses.length === 0) break;
      messages.push({ role: "assistant", content: msg.content as Anthropic.ContentBlockParam[] });
      if (round === CHAT_MAX_ROUNDS) {
        text = text || "I could not finish reading the data for this answer. Ask again with a narrower question.";
        break;
      }
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const u of uses) {
        events.onTool(u.name);
        toolCalls.push({ name: u.name });
        let result: unknown;
        try {
          result = await runChatTool(ctx, u.name, u.input);
        } catch (e) {
          console.error("[runChatTurn] tool_failed", { turnId: turn.turnId, tool: u.name, error: e instanceof Error ? e.name : "unknown" });
          result = { error: "The tool failed." };
        }
        results.push({ type: "tool_result", tool_use_id: u.id, content: clipToolResult(result) });
      }
      messages.push({ role: "user", content: results });
    }
    await saveUsage({ status: "done", text, toolCalls, proposals: ctx.proposals, estimateUsd: null });
    return { status: "done", text, proposals: ctx.proposals };
  } catch (e) {
    console.error("[runChatTurn] failed", { turnId: turn.turnId, error: e instanceof Error ? e.name : "unknown" });
    await saveUsage({ status: "failed", note: "model_error", text, toolCalls, proposals: ctx.proposals, estimateUsd: null }).catch(() => {});
    return { status: "failed", text, proposals: ctx.proposals };
  }
}

// ── Apply and decline (the cards) ────────────────────────────────────────────

export class ChatProposalClosedError extends Error {}

/**
 * Apply one proposal of an answer, or decline it. The turn row is locked, so
 * a double tap applies once. Returns the outcome stored on the card.
 */
export async function decideChatProposal(userId: string, turnId: number, index: number, apply: boolean): Promise<NonNullable<ChatProposal["outcome"]>> {
  return db.transaction(async (tx) => {
    const [t] = await tx
      .select({ proposals: coachChatTurns.proposals })
      .from(coachChatTurns)
      .where(and(eq(coachChatTurns.id, turnId), eq(coachChatTurns.userId, userId), eq(coachChatTurns.role, "assistant"), eq(coachChatTurns.status, "done")))
      .for("update");
    const proposals = (t?.proposals ?? []) as ChatProposal[];
    const p = proposals[index];
    if (!p) throw new ChatProposalClosedError("This card is gone.");
    if (p.outcome) throw new ChatProposalClosedError("This card is already answered.");
    let outcome: NonNullable<ChatProposal["outcome"]> = { status: "declined" };
    // The card's guards again: the session, the plan or the thresholds can have changed since (docs/plans/coach-gaps.md, 4a).
    const refused = apply ? await chatChangeRefusal(userId, p.change) : null;
    if (refused) outcome = { status: "refused", why: refused };
    else if (apply) {
      try {
        await applyCoachChange(userId, COACH_CHAT_CLIENT_ID, p.change, await limitContext(userId));
        outcome = { status: "applied" };
      } catch (e) {
        const why = refusalText(e);
        if (why === null) console.error("[decideChatProposal] change_failed", { turnId, index, kind: p.change.kind, error: e instanceof Error ? e.name : "unknown" });
        outcome = { status: "refused", why: why ?? "This change could not be saved." };
      }
    }
    proposals[index] = { ...p, outcome };
    await tx.update(coachChatTurns).set({ proposals, updatedAt: new Date() }).where(eq(coachChatTurns.id, turnId));
    return outcome;
  });
}

// ── Housekeeping (from coachTick) ────────────────────────────────────────────

/** An answer still pending long after it started was cut by a deploy or a crash: mark it failed. */
export async function failStaleChatTurns(now: Date = new Date()): Promise<void> {
  await db
    .update(coachChatTurns)
    .set({ status: "failed", note: "cut", estimateUsd: null, updatedAt: now })
    .where(and(eq(coachChatTurns.status, "pending"), lt(coachChatTurns.updatedAt, new Date(now.getTime() - CHAT_STALE_MS))));
}

/** Delete turns older than 90 days, then the conversations left with none (D5). */
export async function purgeOldChatTurns(now: Date = new Date()): Promise<void> {
  const cut = new Date(now.getTime() - CHAT_KEEP_DAYS * 24 * 60 * 60 * 1000);
  await db.delete(coachChatTurns).where(lt(coachChatTurns.createdAt, cut));
  const empty = await db
    .select({ id: coachChats.id })
    .from(coachChats)
    .where(and(lt(coachChats.updatedAt, cut), sql`not exists (select 1 from ${coachChatTurns} where ${coachChatTurns.chatId} = ${coachChats.id})`));
  if (empty.length) await db.delete(coachChats).where(inArray(coachChats.id, empty.map((c) => c.id)));
}

// ── Reads for the screen (B3) ────────────────────────────────────────────────

/** The user's latest conversation with its turns, oldest first. */
export async function latestChat(userId: string): Promise<{ id: number; turns: (typeof coachChatTurns.$inferSelect)[] } | null> {
  const [chat] = await db.select({ id: coachChats.id }).from(coachChats).where(eq(coachChats.userId, userId)).orderBy(desc(coachChats.updatedAt)).limit(1);
  if (!chat) return null;
  const turns = await db
    .select()
    .from(coachChatTurns)
    .where(and(eq(coachChatTurns.chatId, chat.id), eq(coachChatTurns.userId, userId)))
    .orderBy(asc(coachChatTurns.id));
  return { id: chat.id, turns };
}

/** "About Endurance ride · Mon" for a chat opened from a session; null when it is not the user's. */
export async function chatSessionLabel(userId: string, sessionId: number): Promise<string | null> {
  const [row] = await db
    .select({ date: plannedSessions.date, label: plannedSessions.label, program: programs.name })
    .from(plannedSessions)
    // plan-read: includes deleted programs, only for the session's name.
    .leftJoin(programs, eq(programs.id, plannedSessions.programId))
    .where(and(eq(plannedSessions.id, sessionId), eq(plannedSessions.userId, userId), livePlannedSessions));
  if (!row) return null;
  return `About ${row.label ?? row.program ?? "this session"}${row.date ? ` · ${dateLabel(row.date, "EEE d MMM")}` : ""}`;
}

/** This month's chat cost, for the coach page. */
export async function chatMonthCostUsd(now: Date = new Date()): Promise<number> {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [row] = await db
    .select({ cost: sql<string | null>`sum(${coachChatTurns.costUsd})` })
    .from(coachChatTurns)
    .where(and(gte(coachChatTurns.createdAt, start), isNotNull(coachChatTurns.costUsd)));
  return Number(row?.cost ?? 0);
}
