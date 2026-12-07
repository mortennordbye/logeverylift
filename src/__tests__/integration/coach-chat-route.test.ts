import type Anthropic from "@anthropic-ai/sdk";
import { POST } from "@/app/api/coach/chat/route";
import { db } from "@/db";
import { coachChatTurns } from "@/db/schema";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createUser } from "./factories";
import { asUser } from "./setup";

/**
 * The coach chat's route (docs/plans/coach-chat-and-swap.md, B2, step 3):
 * the origin check, and the answer as server-sent events with the turn saved.
 */

vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  return { ...actual, env: new Proxy(actual.env, { get: (t, p) => (p === "ANTHROPIC_API_KEY" ? "sk-ant-test" : Reflect.get(t, p)) }) };
});

vi.mock("@/lib/coach/chat", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/coach/chat")>();
  return {
    ...actual,
    chatClient: () => ({
      messages: {
        stream: () => {
          const listeners: ((d: string) => void)[] = [];
          return {
            on: (_e: "text", fn: (d: string) => void) => listeners.push(fn),
            async finalMessage() {
              listeners.forEach((fn) => fn("Rest today."));
              return {
                model: "claude-sonnet-5-5",
                content: [{ type: "text", text: "Rest today." }],
                stop_reason: "end_turn",
                usage: { input_tokens: 100, output_tokens: 10 },
              } as unknown as Anthropic.Message;
            },
          };
        },
      },
    }),
  };
});

function post(body: unknown, origin: string | null = "http://app.test") {
  const headers: Record<string, string> = { host: "app.test", "content-type": "application/json" };
  if (origin) headers.origin = origin;
  return POST(new Request("http://app.test/api/coach/chat", { method: "POST", headers, body: JSON.stringify(body) }));
}

let me: string;
beforeEach(async () => {
  me = (await createUser({ role: "admin", timeZone: "UTC" })).id;
  asUser(me, "admin");
});

describe("POST /api/coach/chat", () => {
  it("refuses another site's page and a user without the coach", async () => {
    expect((await post({ text: "Hi" }, "https://evil.test")).status).toBe(403);
    expect((await post({ text: "Hi" }, null)).status).toBe(403);
    asUser(me, "user");
    expect((await post({ text: "Hi" })).status).toBe(403);
    expect(await db.select().from(coachChatTurns)).toEqual([]);
  });

  it("refuses empty text", async () => {
    expect((await post({ text: "  " })).status).toBe(400);
  });

  it("streams the answer and saves both turns", async () => {
    const res = await post({ text: "Should I rest?" });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("cache-control")).toBe("no-cache, no-transform");
    const body = await res.text();
    expect(body).toMatch(/^event: turn\n/);
    expect(body).toContain('event: text\ndata: {"delta":"Rest today."}');
    expect(body).toContain("event: done");
    const turns = await db.select().from(coachChatTurns).where(eq(coachChatTurns.userId, me));
    expect(turns.map((t) => [t.role, t.status, t.text])).toEqual([
      ["user", "done", "Should I rest?"],
      ["assistant", "done", "Rest today."],
    ]);
  });
});
