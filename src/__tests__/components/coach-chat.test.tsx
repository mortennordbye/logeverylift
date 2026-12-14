// @vitest-environment jsdom
import { CoachChatClient } from "@/components/features/CoachChatClient";
import type { CoachChatView } from "@/lib/actions/coach-chat";
import { sseEvent, type ChatTurnView } from "@/lib/utils/coach-chat";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The coach chat screen (docs/plans/coach-chat-and-swap.md, B3): a message
 * streams in, a failed answer offers Try again (also after the saved
 * conversation is read back), and a limit replaces the input from the start.
 */

const loadCoachChat = vi.fn();
const applyChatProposal = vi.fn();
vi.mock("@/lib/actions/coach-chat", () => ({
  loadCoachChat: (...a: unknown[]) => loadCoachChat(...a),
  applyChatProposal: (...a: unknown[]) => applyChatProposal(...a),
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

  it("does not send before the chat has loaded, so a message keeps its session", async () => {
    // CI: Send was tapped before loadCoachChat answered. The message went out
    // without plannedSessionId, and the load then replaced the sent turn.
    let finish!: (v: unknown) => void;
    // The read back after the answer.
    loadCoachChat.mockResolvedValue({ success: true, data: view([user(1, "Swap it")]) });
    loadCoachChat.mockReturnValueOnce(new Promise((r) => (finish = r)));
    const fetch = vi.fn().mockImplementation(async () => streamOf(sseEvent("turn", { chatId: 1, turnId: 2 }), sseEvent("done", { turnId: 2 })));
    vi.stubGlobal("fetch", fetch);
    render(<CoachChatClient sessionId={7} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Swap it" } });
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(screen.getByRole("button", { name: "Send" }).closest("form")!);
    expect(fetch).not.toHaveBeenCalled();
    await act(async () => finish({ success: true, data: { ...view([]), session: { id: 7, label: "Strength A" } } }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ text: "Swap it", plannedSessionId: 7 });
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

  it("shows a saved answer with bold text and a list, not Markdown signs", async () => {
    const text = "Du er uthvilt.\n\n**Hva slags prøve er det?**\n- **Eksamen:** Sov godt.\n- **Fysisk test:** Hopp over knebøyen.";
    loadCoachChat.mockResolvedValue({ success: true, data: view([user(1, "Hi"), { id: 2, role: "assistant", text, status: "done", proposals: [] }]) });
    render(<CoachChatClient sessionId={null} />);
    const answer = await screen.findByTestId("coach-chat-answer");
    expect(answer.textContent).not.toContain("**");
    expect(within(answer).getByText("Hva slags prøve er det?").tagName).toBe("STRONG");
    const items = within(answer).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual(["Eksamen: Sov godt.", "Fysisk test: Hopp over knebøyen."]);
  });

  it("keeps the message field above the keyboard once it is fully open", async () => {
    // iOS: the first visual viewport resize comes before the keyboard is fully
    // up, and no resize follows. The input stayed behind the keyboard.
    let vvHeight = 800;
    const vv = new EventTarget();
    Object.defineProperty(vv, "height", { get: () => vvHeight });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    Object.defineProperty(window, "visualViewport", { configurable: true, value: vv });
    loadCoachChat.mockResolvedValue({ success: true, data: view([]) });
    render(<CoachChatClient sessionId={null} />);
    const field = await screen.findByRole("textbox", { name: "Message" });
    const composer = field.closest("form")!.parentElement!;
    expect(composer.style.paddingBottom).toContain("4.75rem");

    vi.useFakeTimers();
    try {
      act(() => {
        field.focus();
        vvHeight = 700;
        vv.dispatchEvent(new Event("resize"));
      });
      vvHeight = 420;
      act(() => vi.advanceTimersByTime(400));
      expect(composer.style.paddingBottom).toBe("388px");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a limit in place of the input from the start", async () => {
    loadCoachChat.mockResolvedValue({ success: true, data: view([], "That is 50 messages today. The coach answers again tomorrow.") });
    render(<CoachChatClient sessionId={null} />);
    expect(await screen.findByText("That is 50 messages today. The coach answers again tomorrow.")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  });

  it("shows a strength card's scope, changes, data and Undo warning in the shared card lines, and keeps them after Apply", async () => {
    const card: ChatTurnView["proposals"][number] = {
      title: "Bench press · working weight 80 → 70 kg",
      detail: null,
      reason: "Your shoulder hurts on the press.",
      outcome: null,
      lines: {
        scope: "Strength A, every session · Mon 14 Dec and 5 more",
        steps: [
          { lead: "3 × 5", text: "70 kg (was 80 kg)" },
          { lead: "Warm-up", text: "20, 35, 52.5 kg (was 20, 40, 60)" },
        ],
        data: ["The engine would go to 82.5 kg next (2 of 2 sessions on target at 80 kg).", "Active injury · shoulder, since Sat 5 Dec"],
        warning: { label: "Undo", text: "puts 80 kg and the warm-ups back. After Undo, sessions before this change still do not count for the engine." },
      },
    };
    loadCoachChat.mockResolvedValue({ success: true, data: view([user(1, "Lower the bench"), { id: 2, role: "assistant", text: "I proposed it.", status: "done", proposals: [card] }]) });
    applyChatProposal.mockResolvedValue({ success: true, data: { outcome: { status: "applied" } } });
    render(<CoachChatClient sessionId={null} />);

    expect(await screen.findByText("Bench press · working weight 80 → 70 kg")).toBeTruthy();
    expect(screen.getByText("Strength A, every session · Mon 14 Dec and 5 more")).toBeTruthy();
    expect(screen.getByText("70 kg (was 80 kg)")).toBeTruthy();
    expect(screen.getByText("The engine would go to 82.5 kg next (2 of 2 sessions on target at 80 kg).")).toBeTruthy();
    expect(screen.getByText("Active injury · shoulder, since Sat 5 Dec")).toBeTruthy();
    expect(screen.getByText(/puts 80 kg and the warm-ups back/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(await screen.findByText("Applied")).toBeTruthy();
    expect(applyChatProposal).toHaveBeenCalledWith({ turnId: 2, index: 0 });
    // As on the 4a day card, an applied card keeps its data lines: they show what the change rested on.
    expect(screen.getByText("Active injury · shoulder, since Sat 5 Dec")).toBeTruthy();
    expect(screen.getByText("70 kg (was 80 kg)")).toBeTruthy();
    expect(screen.getByText(/puts 80 kg and the warm-ups back/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Undo in Changes" })).toBeTruthy();
  });
});
