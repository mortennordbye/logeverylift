import { COACH_MODEL_DEFAULT, batchCostUsd, chatCostUsd } from "@/lib/utils/coach";
import { chatCostLine, chatProposalTitle, chatRequestProblem, chatToolLabel, chatTurnView, clipToolResult, parseSse, sseEvent } from "@/lib/utils/coach-chat";
import { describe, expect, it } from "vitest";

/** The coach chat's pure rules (docs/plans/coach-chat-and-swap.md, B2). */

describe("chatRequestProblem", () => {
  const ok = { loggedIn: true, allowed: true, origin: "https://app.example", host: "app.example" };
  it("passes a logged-in coach user posting from the app's own page", () => {
    expect(chatRequestProblem(ok)).toBeNull();
  });
  it("answers 401 logged out and 403 without the coach", () => {
    expect(chatRequestProblem({ ...ok, loggedIn: false })?.status).toBe(401);
    expect(chatRequestProblem({ ...ok, allowed: false })?.status).toBe(403);
  });
  it("refuses another site, a missing origin and a bad one", () => {
    expect(chatRequestProblem({ ...ok, origin: "https://evil.example" })?.status).toBe(403);
    expect(chatRequestProblem({ ...ok, origin: null })?.status).toBe(403);
    expect(chatRequestProblem({ ...ok, origin: "not a url" })?.status).toBe(403);
    expect(chatRequestProblem({ ...ok, origin: "https://app.example.evil.example" })?.status).toBe(403);
  });
});

describe("clipToolResult", () => {
  it("drops nulls and keeps a short result whole", () => {
    expect(clipToolResult({ a: 1, b: null })).toBe('{"a":1}');
  });
  it("cuts a long result and says so", () => {
    const out = clipToolResult({ s: "x".repeat(5_000) }, 1_000);
    expect(out.length).toBeLessThanOrEqual(1_000);
    expect(JSON.parse(out)).toMatchObject({ truncated: true });
  });
});

describe("chatCostUsd", () => {
  it("is twice the batch price for the same tokens", () => {
    const u = { input_tokens: 10_000, output_tokens: 3_000, cache_read_input_tokens: 15_000, cache_creation_input_tokens: 1_000 };
    expect(chatCostUsd(COACH_MODEL_DEFAULT, u)).toBeCloseTo(batchCostUsd(COACH_MODEL_DEFAULT, u) * 2, 3);
  });
});

describe("chatProposalTitle", () => {
  it("names a swap from the session, not from the model's words", () => {
    const t = chatProposalTitle(
      { kind: "miss_session", sessionId: 7, expectedVersion: 1, missedReason: "Another sport · Run 58 min", reason: "x" },
      new Map([[7, { name: "Endurance ride", date: "2026-11-05" }]]),
      new Map(),
    );
    expect(t.title).toMatch(/^Endurance ride on .+ as swapped$/);
    expect(t.detail).toBe("Another sport · Run 58 min");
  });
  it("gives a program edit a plain title: its card title is built from the program when it is proposed", () => {
    const t = chatProposalTitle({ kind: "program_edit", programId: 3, expectedVersion: 2, edit: { operation: "rename", name: "Lower A" }, reason: "x" }, new Map(), new Map());
    expect(t).toEqual({ title: "Program change", detail: null });
  });
});

describe("sseEvent", () => {
  it("writes one event", () => {
    expect(sseEvent("text", { delta: "Hi" })).toBe('event: text\ndata: {"delta":"Hi"}\n\n');
  });
});

describe("parseSse", () => {
  it("reads whole events, drops pings, and keeps a cut event for the next chunk", () => {
    const stream = sseEvent("turn", { chatId: 1 }) + ": ping\n\n" + sseEvent("text", { delta: "Hi" }) + "event: done\ndata: {\"turn";
    const first = parseSse(stream);
    expect(first.events).toEqual([
      { event: "turn", data: { chatId: 1 } },
      { event: "text", data: { delta: "Hi" } },
    ]);
    const second = parseSse(first.rest + 'Id":3}\n\n');
    expect(second.events).toEqual([{ event: "done", data: { turnId: 3 } }]);
    expect(second.rest).toBe("");
  });
  it("skips a broken event", () => {
    expect(parseSse("event: text\ndata: {oops\n\n").events).toEqual([]);
  });
});

describe("chatToolLabel", () => {
  it("names what the coach reads, and any proposal", () => {
    expect(chatToolLabel("get_garmin_activities")).toBe("Reading Garmin");
    expect(chatToolLabel("find_exercises")).toBe("Reading the exercise list");
    expect(chatToolLabel("propose_program_edit")).toBe("Writing a proposal");
    expect(chatToolLabel("other")).toBe("Working");
  });
});

describe("chatCostLine", () => {
  it("shows cents spent and a whole limit", () => {
    expect(chatCostLine(3.2, 20)).toBe("This month $3.20 of $20");
    expect(chatCostLine(0, 12.5)).toBe("This month $0.00 of $12.50");
  });
});

describe("chatTurnView", () => {
  it("keeps the card text and outcome, never the change", () => {
    const v = chatTurnView({
      id: 4,
      role: "assistant",
      text: "Rest.",
      status: "done",
      proposals: [{ change: { kind: "skip_session", sessionId: 9, expectedVersion: 1, reason: "Load is high." }, title: "Skip Run on Fri", detail: null, outcome: { status: "declined" } }],
    });
    expect(v.proposals).toEqual([{ title: "Skip Run on Fri", detail: null, reason: "Load is high.", outcome: { status: "declined" } }]);
  });
});
