import type Anthropic from "@anthropic-ai/sdk";
import { db } from "@/db";
import { coachChats, coachChatTurns, planRevisions, plannedSessions, trainingCycleSlots, trainingCycles } from "@/db/schema";
import { applyChatProposal, declineChatProposal, loadCoachChat } from "@/lib/actions/coach-chat";
import { getAssistantChanges, restorePlanRevision } from "@/lib/actions/plan-revisions";
import { getActiveCycleForUser } from "@/lib/actions/training-cycles";
import { failStaleChatTurns, purgeOldChatTurns, runChatTurn, startChatTurn, type ChatClient, type StartedTurn } from "@/lib/coach/chat";
import { CHAT_DAILY_MESSAGES, CHAT_MAX_ROUNDS, type ChatProposal } from "@/lib/utils/coach-chat";
import { and, asc, eq, isNull } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExercise, createProgram, createUser } from "./factories";
import { asUser } from "./setup";

/**
 * The coach chat's back end (docs/plans/coach-chat-and-swap.md, B2): a
 * message is saved before the model runs, the tools read only the user's own
 * data, proposals change nothing until Apply, and the limits hold. The model
 * is a fake client that plays a script of answers. The clock is fixed at
 * Thu 2026-11-05 12:00 UTC.
 */

const KEY = vi.hoisted(() => ({ value: "sk-ant-test" as string | undefined }));
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  return {
    ...actual,
    env: new Proxy(actual.env, {
      get: (t, p) => (p === "ANTHROPIC_API_KEY" ? KEY.value : p === "COACH_CHAT_MONTHLY_USD" ? 20 : Reflect.get(t, p)),
    }),
  };
});

const TODAY = "2026-11-05";
let me: string;

beforeEach(async () => {
  KEY.value = "sk-ant-test";
  me = (await createUser({ role: "admin", timeZone: "UTC", enduranceEnabled: true })).id;
  asUser(me, "admin");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`));
});

afterEach(() => vi.useRealTimers());

/** A block with an easy 30-minute run on Thu and Fri. */
async function week(userId = me) {
  const runEx = (await createExercise({ name: `Run ${Math.random()}`, category: "cardio", discipline: "run" })).id;
  const { program } = await createProgram(userId, [{ exerciseId: runEx, sets: [{ durationSeconds: 1800, targetReps: null, weightKg: null }] }]);
  const [c] = await db.insert(trainingCycles).values({ userId, name: "Block", durationWeeks: 4, status: "active", startDate: "2026-11-02" }).returning();
  await db.insert(trainingCycleSlots).values([4, 5].map((dayOfWeek) => ({ trainingCycleId: c.id, daySlot: 1, dayOfWeek, programId: program.id })));
  asUser(userId, "admin");
  await getActiveCycleForUser();
  asUser(me, "admin");
  const rows = await db
    .select()
    .from(plannedSessions)
    .where(and(eq(plannedSessions.cycleId, c.id), isNull(plannedSessions.deletedAt)))
    .orderBy(asc(plannedSessions.date));
  const on = (d: string) => rows.find((r) => r.date === d)!;
  return { thu: on("2026-11-05"), fri: on("2026-11-06") };
}

type Round = { text?: string; tools?: { name: string; input: unknown }[] } | "throw";

/** A fake model: each call plays the next round of the script and records the request. */
function fakeModel(script: Round[]) {
  const requests: Anthropic.MessageStreamParams[] = [];
  const client: ChatClient = {
    messages: {
      stream(body) {
        requests.push(structuredClone(body));
        const round = script[requests.length - 1] ?? { text: "Done." };
        const listeners: ((d: string) => void)[] = [];
        return {
          on: (_e: "text", fn: (d: string) => void) => listeners.push(fn),
          async finalMessage() {
            if (round === "throw") throw new Error("overloaded");
            for (const piece of (round.text ?? "").match(/[^]{1,8}/g) ?? []) listeners.forEach((fn) => fn(piece));
            const content = [
              ...(round.text ? [{ type: "text", text: round.text }] : []),
              ...(round.tools ?? []).map((t, i) => ({ type: "tool_use", id: `tu_${requests.length}_${i}`, name: t.name, input: t.input })),
            ];
            return {
              id: `msg_${requests.length}`,
              type: "message",
              role: "assistant",
              model: "claude-sonnet-5-5",
              content,
              stop_reason: round.tools?.length ? "tool_use" : "end_turn",
              stop_sequence: null,
              usage: { input_tokens: 1_000, output_tokens: 200, cache_read_input_tokens: 10_000, cache_creation_input_tokens: 0 },
            } as unknown as Anthropic.Message;
          },
        };
      },
    },
  };
  return { client, requests };
}

async function send(text: string, script: Round[], chatId?: number) {
  const started = await startChatTurn({ userId: me, text, chatId });
  if ("refused" in started) throw new Error(started.refused);
  const model = fakeModel(script);
  const streamed: string[] = [];
  const tools: string[] = [];
  const result = await runChatTurn(started, model.client, { onText: (d) => streamed.push(d), onTool: (n) => tools.push(n) });
  return { started, result, streamed: streamed.join(""), tools, requests: model.requests };
}

async function turn(id: number) {
  const [t] = await db.select().from(coachChatTurns).where(eq(coachChatTurns.id, id));
  return t;
}

describe("runChatTurn", () => {
  it("reads with the tools, stores a swap proposal that changes nothing, and Apply writes it once as the coach chat", async () => {
    const { thu } = await week();
    const { started, result, streamed, tools, requests } = await send("I ran instead of the ride today", [
      { tools: [{ name: "get_sessions", input: { from: TODAY, to: TODAY } }] },
      { text: "You ran 58 minutes.", tools: [{ name: "propose_swap", input: { sessionId: thu.id, did: "Run 58 min", reason: "You ran instead." } }] },
      { text: "I proposed it as a card." },
    ]);

    expect(result.status).toBe("done");
    expect(streamed).toBe("You ran 58 minutes.\n\nI proposed it as a card.");
    expect(tools).toEqual(["get_sessions", "propose_swap"]);
    // The prompt prefix is cached: the system reference and the last tool carry the marker.
    expect(requests[0].system).toEqual(expect.arrayContaining([expect.objectContaining({ cache_control: { type: "ephemeral" } })]));
    expect(requests[0].tools?.at(-1)).toMatchObject({ cache_control: { type: "ephemeral" } });
    expect(JSON.stringify(requests[0].messages)).toContain(`Today is ${TODAY}.`);
    // The tool result went back to the model with the user's own session.
    expect(JSON.stringify(requests[1].messages.at(-1))).toContain(`\\"id\\":${thu.id}`);

    const saved = await turn(started.turnId);
    expect(saved).toMatchObject({ status: "done", text: "You ran 58 minutes.\n\nI proposed it as a card.", inputTokens: 3_000, outputTokens: 600, cacheReadTokens: 30_000, estimateUsd: null });
    expect(Number(saved.costUsd)).toBeGreaterThan(0);
    expect(saved.toolCalls).toEqual([{ name: "get_sessions" }, { name: "propose_swap" }]);
    const proposals = saved.proposals as ChatProposal[];
    expect(proposals).toHaveLength(1);
    expect(proposals[0].change).toMatchObject({ kind: "miss_session", sessionId: thu.id, expectedVersion: thu.version, missedReason: "Another sport · Run 58 min" });
    expect(proposals[0].title).toContain("as swapped");

    // A proposal changes nothing.
    const [before] = await db.select().from(plannedSessions).where(eq(plannedSessions.id, thu.id));
    expect(before.status).not.toBe("missed");

    expect(await applyChatProposal({ turnId: started.turnId, index: 0 })).toEqual({ success: true, data: { outcome: { status: "applied" } } });
    const [after] = await db.select().from(plannedSessions).where(eq(plannedSessions.id, thu.id));
    expect(after).toMatchObject({ status: "missed", missedReason: "Another sport · Run 58 min" });
    expect(((await turn(started.turnId)).proposals as ChatProposal[])[0].outcome).toEqual({ status: "applied" });

    // A second tap applies nothing.
    expect(await applyChatProposal({ turnId: started.turnId, index: 0 })).toEqual({ success: false, error: "This card is already answered." });
    const changes = await getAssistantChanges();
    expect(changes.success && changes.data.map((c) => c.clientName)).toEqual(["Coach chat"]);

    // Undo: restoring the revision before the chat's write puts the session back.
    const revs = await db
      .select()
      .from(planRevisions)
      .where(and(eq(planRevisions.objectType, "planned_session"), eq(planRevisions.objectId, thu.id)))
      .orderBy(asc(planRevisions.id));
    expect(revs.at(-1)).toMatchObject({ writer: "assistant", clientId: "coach-chat" });
    expect((await restorePlanRevision({ revisionId: revs.at(-2)!.id })).success).toBe(true);
    const [undone] = await db.select().from(plannedSessions).where(eq(plannedSessions.id, thu.id));
    expect(undone).toMatchObject({ status: before.status, missedReason: before.missedReason });
  });

  it("never reads or proposes on another user's session, and another user cannot apply my card", async () => {
    const { thu } = await week();
    const other = (await createUser({ role: "admin", timeZone: "UTC", enduranceEnabled: true })).id;
    const theirs = await week(other);

    const { started, requests } = await send("Move it", [
      { tools: [{ name: "propose_skip", input: { sessionId: theirs.fri.id, reason: "Skip." } }, { name: "propose_skip", input: { sessionId: thu.id, reason: "Rest." } }] },
      { text: "Done." },
    ]);
    expect(JSON.stringify(requests[1].messages.at(-1))).toContain("No such session.");
    const proposals = (await turn(started.turnId)).proposals as ChatProposal[];
    expect(proposals.map((p) => "sessionId" in p.change && p.change.sessionId)).toEqual([thu.id]);

    asUser(other, "admin");
    expect(await applyChatProposal({ turnId: started.turnId, index: 0 })).toEqual({ success: false, error: "This card is gone." });
    asUser(me, "admin");
    expect(await declineChatProposal({ turnId: started.turnId, index: 0 })).toEqual({ success: true, data: { outcome: { status: "declined" } } });
    const [row] = await db.select().from(plannedSessions).where(eq(plannedSessions.id, thu.id));
    expect(row.status).not.toBe("skipped");
  });

  it("sends the earlier turns of the chat with a new message, the cards marked with what the user did", async () => {
    const { fri } = await week();
    const first = await send("Should I rest tomorrow?", [{ tools: [{ name: "propose_skip", input: { sessionId: fri.id, reason: "Rest." } }] }, { text: "Yes, rest." }]);
    await declineChatProposal({ turnId: first.started.turnId, index: 0 });

    const second = await send("Why?", [{ text: "Your load is high." }], first.started.chatId);
    const msgs = second.requests[0].messages;
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(msgs[0].content).toBe("Should I rest tomorrow?");
    expect(msgs[1].content).toContain("Yes, rest.");
    expect(msgs[1].content).toContain("· declined]");
    expect(msgs[2].content).toContain("Why?");
  });

  it("stops after the last tool round", async () => {
    const loop = Array.from({ length: CHAT_MAX_ROUNDS + 2 }, () => ({ tools: [{ name: "get_memory", input: {} }] }));
    const { result, requests } = await send("Loop", loop);
    expect(requests).toHaveLength(CHAT_MAX_ROUNDS);
    expect(result.status).toBe("done");
    expect(result.text).toContain("Ask again");
  });

  it("marks the turn failed on a model error and keeps the cost already paid", async () => {
    const { started, result } = await send("Hi", [{ tools: [{ name: "get_memory", input: {} }] }, "throw"]);
    expect(result.status).toBe("failed");
    const saved = await turn(started.turnId);
    expect(saved).toMatchObject({ status: "failed", note: "model_error", inputTokens: 1_000, estimateUsd: null });
    expect(Number(saved.costUsd)).toBeGreaterThan(0);
  });
});

describe("startChatTurn limits", () => {
  it("refuses past the daily message cap", async () => {
    const [chat] = await db.insert(coachChats).values({ userId: me }).returning();
    await db.insert(coachChatTurns).values(Array.from({ length: CHAT_DAILY_MESSAGES }, () => ({ chatId: chat.id, userId: me, role: "user" as const, text: "x" })));
    expect(await startChatTurn({ userId: me, text: "One more" })).toMatchObject({ refused: "daily_cap" });
    // The screen shows the cap in place of the input from the start.
    expect(await loadCoachChat({})).toMatchObject({ success: true, data: { blocked: expect.stringContaining("50 messages today") } });
  });

  it("refuses when this month's cost and the answers in progress reach the limit", async () => {
    const [chat] = await db.insert(coachChats).values({ userId: me }).returning();
    await db.insert(coachChatTurns).values({ chatId: chat.id, userId: me, role: "assistant", costUsd: "19.7500", createdAt: new Date("2026-11-01T00:00:00Z") });
    // Last month's cost does not count.
    await db.insert(coachChatTurns).values({ chatId: chat.id, userId: me, role: "assistant", costUsd: "50.0000", createdAt: new Date("2026-10-31T23:00:00Z") });
    expect(await startChatTurn({ userId: me, text: "Fits" })).toMatchObject({ chatId: expect.any(Number) });
    // The pending answer above now counts with its estimate.
    expect(await startChatTurn({ userId: me, text: "Over" })).toMatchObject({ refused: "monthly_limit" });
  });

  it("refuses another user's conversation", async () => {
    const other = (await createUser({ role: "admin" })).id;
    const [chat] = await db.insert(coachChats).values({ userId: other }).returning();
    expect(await startChatTurn({ userId: me, text: "Hi", chatId: chat.id })).toMatchObject({ refused: "not_found" });
  });
});

describe("housekeeping", () => {
  it("fails answers cut by a deploy and deletes turns after 90 days with their empty chats", async () => {
    const started = (await startChatTurn({ userId: me, text: "Hi" })) as StartedTurn;
    vi.setSystemTime(new Date("2026-11-05T12:30:00Z"));
    await failStaleChatTurns();
    expect(await turn(started.turnId)).toMatchObject({ status: "failed", note: "cut", estimateUsd: null });

    const [old] = await db.insert(coachChats).values({ userId: me, updatedAt: new Date("2026-07-01T00:00:00Z") }).returning();
    await db.insert(coachChatTurns).values({ chatId: old.id, userId: me, role: "user", text: "Old", createdAt: new Date("2026-07-01T00:00:00Z") });
    await purgeOldChatTurns();
    expect(await db.select().from(coachChats).where(eq(coachChats.id, old.id))).toEqual([]);
    expect(await db.select().from(coachChats).where(eq(coachChats.id, started.chatId))).toHaveLength(1);
  });
});

describe("loadCoachChat", () => {
  it("returns the latest chat without the stored changes, the month's cost, and a session's label", async () => {
    const { fri } = await week();
    const { started } = await send("Rest tomorrow?", [{ tools: [{ name: "propose_skip", input: { sessionId: fri.id, reason: "Rest." } }] }, { text: "Yes." }]);
    const r = await loadCoachChat({});
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data.chatId).toBe(started.chatId);
    expect(r.data.turns.map((t) => [t.role, t.text])).toEqual([
      ["user", "Rest tomorrow?"],
      ["assistant", "Yes."],
    ]);
    expect(r.data.turns[1].proposals[0]).toEqual({ title: expect.stringContaining("Skip"), detail: null, reason: "Rest.", outcome: null });
    expect(JSON.stringify(r.data)).not.toContain("expectedVersion");
    expect(r.data.cost.spent).toBeGreaterThan(0);

    const s = await loadCoachChat({ sessionId: fri.id });
    expect(s.success && s.data).toMatchObject({ chatId: null, turns: [], session: { id: fri.id, label: expect.stringMatching(/^About .+ · Fri \d{1,2} [A-Z][a-z]{2}$/) } });
  });

  it("gives no other user's session label and refuses an account without the coach", async () => {
    const other = (await createUser({ role: "admin", timeZone: "UTC", enduranceEnabled: true })).id;
    const theirs = await week(other);
    const r = await loadCoachChat({ sessionId: theirs.fri.id });
    expect(r.success && r.data.session).toBeNull();
    asUser(me, "user");
    expect(await loadCoachChat({})).toMatchObject({ success: false });
  });
});
