// @vitest-environment jsdom
import { CoachChatClient } from "@/components/features/CoachChatClient";
import type { CoachChatView } from "@/lib/actions/coach-chat";
import { sseEvent, type ChatTurnView } from "@/lib/utils/coach-chat";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The coach chat screen (docs/plans/coach-chat-and-swap.md, B3): a message
 * streams in, a failed answer offers Try again (also after the saved
 * conversation is read back), and a limit replaces the input from the start.
 */

const loadCoachChat = vi.fn();
vi.mock("@/lib/actions/coach-chat", () => ({
  loadCoachChat: (...a: unknown[]) => loadCoachChat(...a),
  applyChatProposal: vi.fn(),
  declineChatProposal: vi.fn(),
}));
vi.mock("@/lib/utils/stale-bundle", () => ({ callAction: (p: Promise<unknown>) => p }));
vi.mock("@/components/ui/BackLink", () => ({ BackLink: () => null }));

const user = (id: number, text: string): ChatTurnView => ({ id, role: "user", text, status: "done", proposals: [] });
const view = (turns: ChatTurnView[], blocked: string | null = null): CoachChatView => ({ chatId: turns.length ? 1 : null, turns, cost: { spent: 1.5, limit: 20 }, session: null, blocked });

function streamOf(...chunks: string[]): Response {
  const enc = new TextEncoder();
  return new Response(new ReadableStream({ start: (c) => (chunks.forEach((x) => c.enqueue(enc.encode(x))), c.close()) }), { status: 200 });
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  loadCoachChat.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe("CoachChatClient", () => {
  it("shows the streamed answer, then the saved one", async () => {
    loadCoachChat.mockResolvedValueOnce({ success: true, data: view([]) });
    loadCoachChat.mockResolvedValueOnce({ success: true, data: view([user(1, "Hi"), { id: 2, role: "assistant", text: "Rest today.", status: "done", proposals: [] }]) });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(streamOf(sseEvent("turn", { chatId: 1, turnId: 2 }), sseEvent("text", { delta: "Rest " }), sseEvent("text", { delta: "today." }), sseEvent("done", { turnId: 2 }))));
    render(<CoachChatClient sessionId={null} />);
    fireEvent.change(await screen.findByRole("textbox", { name: "Message" }), { target: { value: "Hi" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Rest today.")).toBeTruthy();
    expect(await screen.findByText("This month $1.50 of $20")).toBeTruthy();
  });

  it("offers Try again after a failed answer, once the saved conversation is back", async () => {
    loadCoachChat.mockResolvedValueOnce({ success: true, data: view([]) });
    loadCoachChat.mockResolvedValue({ success: true, data: view([user(1, "Hi"), { id: 2, role: "assistant", text: "", status: "failed", proposals: [] }]) });
    const fetch = vi.fn().mockImplementation(async () => streamOf(sseEvent("turn", { chatId: 1, turnId: 2 }), sseEvent("error", { turnId: 2 })));
    vi.stubGlobal("fetch", fetch);
    render(<CoachChatClient sessionId={null} />);
    fireEvent.change(await screen.findByRole("textbox", { name: "Message" }), { target: { value: "Hi" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({ text: "Hi", chatId: 1 });
  });

  it("marks a failed answer in a saved conversation", async () => {
    loadCoachChat.mockResolvedValue({ success: true, data: view([user(1, "Hi"), { id: 2, role: "assistant", text: "", status: "failed", proposals: [] }]) });
    render(<CoachChatClient sessionId={null} />);
    expect(await screen.findByText("The coach could not answer.")).toBeTruthy();
  });

  it("shows a limit in place of the input from the start", async () => {
    loadCoachChat.mockResolvedValue({ success: true, data: view([], "That is 50 messages today. The coach answers again tomorrow.") });
    render(<CoachChatClient sessionId={null} />);
    expect(await screen.findByText("That is 50 messages today. The coach answers again tomorrow.")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  });
});
