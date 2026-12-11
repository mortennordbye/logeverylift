// @vitest-environment jsdom
import { CoachChatClient } from "@/components/features/CoachChatClient";
import type { CoachChatView } from "@/lib/actions/coach-chat";
import type { ChatTurnView } from "@/lib/utils/coach-chat";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The coach chat's day card (docs/plans/coach-gaps.md, 4a and section 6): the
 * scope line, the steps, the data lines and the warning box show under the
 * title; Apply sends the card through callAction; an applied card keeps its
 * lines and links to Changes; a refused one shows why, without the lines.
 */

const loadCoachChat = vi.fn();
const applyChatProposal = vi.fn();
vi.mock("@/lib/actions/coach-chat", () => ({
  loadCoachChat: (...a: unknown[]) => loadCoachChat(...a),
  applyChatProposal: (...a: unknown[]) => applyChatProposal(...a),
  declineChatProposal: vi.fn(),
}));
const callAction = vi.fn();
vi.mock("@/lib/utils/stale-bundle", () => ({ callAction: (p: Promise<unknown>) => callAction(p) }));
vi.mock("@/components/ui/BackLink", () => ({ BackLink: () => null }));

const plain = (t: string | null) => (t ?? "").replace(/\u00a0/g, " ").replace(/\u2011/g, "-");

const DAY_CARD: ChatTurnView["proposals"][number] = {
  title: "Run aerobic on Thu becomes Easy ride Z2",
  detail: null,
  reason: "You forgot your running shoes.",
  lines: {
    scope: "This day only. The program and other days stay.",
    steps: [
      { lead: "10 min", text: "Warm-up · 90-108 W" },
      { lead: "45 min", text: "120-144 W · HR 130-143 · 80-90 rpm" },
    ],
    data: ["From FTP 200 W (1 Oct) and Threshold HR, bike 160 bpm (1 Oct).", "This card 55 min · the plan 65 min."],
    warning: { label: "Check", text: "Your steady rides at HR 132 to 138 averaged 165 W." },
  },
  outcome: null,
};

const view = (proposals: ChatTurnView["proposals"]): CoachChatView => ({
  chatId: 1,
  turns: [
    { id: 1, role: "user", text: "Can I ride today?", status: "done", proposals: [] },
    { id: 2, role: "assistant", text: "Yes, an easy ride.", status: "done", proposals },
  ],
  cost: { spent: 0.5, limit: 20 },
  session: null,
  blocked: null,
});

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  loadCoachChat.mockReset();
  applyChatProposal.mockReset();
  callAction.mockReset().mockImplementation((p: Promise<unknown>) => p);
});

describe("the day card", () => {
  it("shows the scope, the steps, the data and the warning, and Apply goes through callAction", async () => {
    loadCoachChat.mockResolvedValue({ success: true, data: view([DAY_CARD]) });
    applyChatProposal.mockResolvedValue({ success: true, data: { outcome: { status: "applied" } } });
    render(<CoachChatClient sessionId={null} />);
    const card = await screen.findByTestId("coach-chat-card");
    expect(within(card).getByText("Proposed change")).toBeTruthy();
    expect(within(card).getByText("Run aerobic on Thu becomes Easy ride Z2")).toBeTruthy();
    expect(within(card).getByTestId("card-scope").textContent).toBe("This day only. The program and other days stay.");
    expect(within(card).getAllByRole("listitem").map((li) => plain(li.textContent))).toEqual(["10 minWarm-up · 90-108 W", "45 min120-144 W · HR 130-143 · 80-90 rpm"]);
    expect(plain(within(card).getByTestId("card-data").textContent)).toContain("From FTP 200 W (1 Oct)");
    expect(plain(within(card).getByTestId("card-warning").textContent)).toBe("Check Your steady rides at HR 132 to 138 averaged 165 W.");

    fireEvent.click(within(card).getByRole("button", { name: "Apply" }));
    expect(await within(card).findByText("Applied")).toBeTruthy();
    expect(applyChatProposal).toHaveBeenCalledWith({ turnId: 2, index: 0 });
    expect(callAction).toHaveBeenCalledTimes(2);
    // The applied card keeps what it changed, and links to Undo.
    expect(within(card).getByTestId("card-steps")).toBeTruthy();
    expect(within(card).getByRole("link", { name: "Undo in Changes" }).getAttribute("href")).toBe("/more/assistants/changes");
    expect(within(card).queryByRole("button", { name: "Apply" })).toBeNull();
  });

  it("shows Could not apply with the reason, and no lines", async () => {
    loadCoachChat.mockResolvedValue({ success: true, data: view([DAY_CARD]) });
    applyChatProposal.mockResolvedValue({ success: true, data: { outcome: { status: "refused", why: "Your thresholds changed after this card. Ask the coach for a new one." } } });
    render(<CoachChatClient sessionId={null} />);
    const card = await screen.findByTestId("coach-chat-card");
    fireEvent.click(within(card).getByRole("button", { name: "Apply" }));
    expect(await within(card).findByText("Could not apply")).toBeTruthy();
    expect(within(card).getByRole("alert").textContent).toBe("Your thresholds changed after this card. Ask the coach for a new one.");
    expect(within(card).queryByTestId("card-steps")).toBeNull();
  });

  it("keeps a number on one line with its unit or month, a range in one piece, and a middle dot at a line end", async () => {
    loadCoachChat.mockResolvedValue({ success: true, data: view([DAY_CARD]) });
    render(<CoachChatClient sessionId={null} />);
    const card = await screen.findByTestId("coach-chat-card");
    expect(within(card).getByTestId("card-data").textContent).toContain("From FTP 200\u00a0W (1\u00a0Oct) and Threshold HR, bike 160\u00a0bpm (1\u00a0Oct).This card 55\u00a0min\u00a0· the plan 65\u00a0min.");
    expect(within(card).getByTestId("card-warning").textContent).toContain("averaged 165 W.");
    expect(within(card).getAllByRole("listitem")[1].textContent).toBe("45\u00a0min120\u2011144\u00a0W\u00a0· HR\u00a0130\u2011143\u00a0· 80\u201190\u00a0rpm");
  });

  it("labels the reason, and keeps the numbers of the title together (strength card, journey review)", async () => {
    loadCoachChat.mockResolvedValue({ success: true, data: view([{ ...DAY_CARD, title: "Bench press · working weight 80 → 70 kg" }]) });
    render(<CoachChatClient sessionId={null} />);
    const card = await screen.findByTestId("coach-chat-card");
    expect(within(card).getByTestId("card-reason").textContent).toBe("Why You forgot your running shoes.");
    expect(within(card).getByText(/working weight/).textContent).toBe("Bench press\u00a0· working weight 80\u00a0→\u00a070\u00a0kg");
  });

  it("keeps a number with its unit in a refusal too (strength card, journey review)", async () => {
    loadCoachChat.mockResolvedValue({ success: true, data: view([DAY_CARD]) });
    applyChatProposal.mockResolvedValue({ success: true, data: { outcome: { status: "refused", why: "The engine already lowers Squat to 90 kg next session. No change is needed." } } });
    render(<CoachChatClient sessionId={null} />);
    const card = await screen.findByTestId("coach-chat-card");
    fireEvent.click(within(card).getByRole("button", { name: "Apply" }));
    expect((await within(card).findByRole("alert")).textContent).toBe("The engine already lowers Squat to 90\u00a0kg next session. No change is needed.");
  });

  it("shows a card without lines as before", async () => {
    loadCoachChat.mockResolvedValue({ success: true, data: view([{ title: "Skip Easy run on Fri", detail: null, reason: "Rest.", outcome: null }]) });
    render(<CoachChatClient sessionId={null} />);
    const card = await screen.findByTestId("coach-chat-card");
    expect(within(card).queryByTestId("card-scope")).toBeNull();
    expect(within(card).getByText("Rest.")).toBeTruthy();
  });
});
