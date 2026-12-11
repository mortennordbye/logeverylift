// @vitest-environment jsdom
import { CoachChatClient } from "@/components/features/CoachChatClient";
import type { CoachChatView } from "@/lib/actions/coach-chat";
import type { ChatTurnView } from "@/lib/utils/coach-chat";
import { thresholdCardLines, thresholdCardTitle } from "@/lib/utils/threshold-card";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The coach chat's threshold card (docs/plans/coach-gaps.md, 4b, D5): the
 * scope line, the rides or tests behind the value, the current value and the
 * Garmin note show under the title, built by the server's own line builder;
 * Apply goes through callAction; a card whose value changed shows why.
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

const plain = (t: string | null) => (t ?? "").replace(/ /g, " ").replace(/‑/g, "-");

const CARD: ChatTurnView["proposals"][number] = {
  title: thresholdCardTitle("ftp", 203),
  detail: null,
  reason: "Your steady rides hold more power at a zone 2 heart rate.",
  lines: thresholdCardLines("ftp", {
    programs: 3,
    evidence: [
      { date: "2026-11-25", what: "Ride", test: false, seconds: 95 * 60, work: false, npW: 176, avgHr: 128 },
      { date: "2026-12-01", what: "Indoor ride", test: false, seconds: 62 * 60, work: false, best20W: 214, npW: 182, avgHr: 131, hr30: 149 },
    ],
    current: { value: 190, source: "garmin", measuredOn: "2026-11-20" },
    today: "2026-12-10",
  }),
  outcome: null,
};

const view = (proposals: ChatTurnView["proposals"]): CoachChatView => ({
  chatId: 1,
  turns: [
    { id: 1, role: "user", text: "Is my FTP too low?", status: "done", proposals: [] },
    { id: 2, role: "assistant", text: "Your rides say so.", status: "done", proposals },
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

describe("the threshold card", () => {
  it("shows what the value reaches, the rides behind it, the current value and that Garmin stops, and Apply goes through callAction", async () => {
    loadCoachChat.mockResolvedValue({ success: true, data: view([CARD]) });
    applyChatProposal.mockResolvedValue({ success: true, data: { outcome: { status: "applied" } } });
    render(<CoachChatClient sessionId={null} />);
    const card = await screen.findByTestId("coach-chat-card");
    expect(within(card).getByText("FTP becomes 203 W")).toBeTruthy();
    expect(plain(within(card).getByTestId("card-scope").textContent)).toBe("Every program that uses FTP. 3 programs get new targets.");
    expect(within(card).getAllByRole("listitem").map((li) => plain(li.textContent))).toEqual([
      "25 NovRide · 95 min · NP 176 W · HR 128",
      "1 DecIndoor ride · 62 min · best 20 min 214 W · NP 182 W · HR 131 · hardest 30 min HR 149",
    ]);
    expect(plain(within(card).getByTestId("card-data").textContent)).toBe("Before 190 W · Garmin estimate · 20 Nov.");
    expect(plain(within(card).getByTestId("card-warning").textContent)).toBe("Garmin does not change FTP after this. The sync only replaces a value Garmin set.");
    // App copy: no colons, no em dashes.
    expect(plain(card.textContent)).not.toMatch(/[:—]/);

    fireEvent.click(within(card).getByRole("button", { name: "Apply" }));
    expect(await within(card).findByText("Applied")).toBeTruthy();
    expect(applyChatProposal).toHaveBeenCalledWith({ turnId: 2, index: 0 });
    expect(callAction).toHaveBeenCalledTimes(2);
    expect(within(card).getByRole("link", { name: "Undo in Changes" }).getAttribute("href")).toBe("/more/assistants/changes");
  });

  it("shows Could not apply when the value changed after the card", async () => {
    loadCoachChat.mockResolvedValue({ success: true, data: view([CARD]) });
    applyChatProposal.mockResolvedValue({ success: true, data: { outcome: { status: "refused", why: "Your FTP changed after this card. Ask the coach for a new one." } } });
    render(<CoachChatClient sessionId={null} />);
    const card = await screen.findByTestId("coach-chat-card");
    fireEvent.click(within(card).getByRole("button", { name: "Apply" }));
    expect(await within(card).findByText("Could not apply")).toBeTruthy();
    expect(within(card).getByRole("alert").textContent).toBe("Your FTP changed after this card. Ask the coach for a new one.");
    expect(within(card).queryByTestId("card-steps")).toBeNull();
    // The coach's reason stays, so the refused card still says what it was for.
    expect(within(card).getByText("Your steady rides hold more power at a zone 2 heart rate.")).toBeTruthy();
  });

  it("keeps a date, a number and its unit on one line", async () => {
    loadCoachChat.mockResolvedValue({ success: true, data: view([CARD]) });
    render(<CoachChatClient sessionId={null} />);
    const card = await screen.findByTestId("coach-chat-card");
    const first = within(card).getAllByRole("listitem")[0].textContent ?? "";
    expect(first).toContain("25 Nov");
    expect(first).toContain("176 W");
    // A label stays with its number: "hardest 30 min HR 149" never ends a line on HR.
    expect(within(card).getAllByRole("listitem")[1].textContent).toContain("HR\u00a0149");
  });

  it("keeps the count with the programs on the scope line", async () => {
    loadCoachChat.mockResolvedValue({ success: true, data: view([CARD]) });
    render(<CoachChatClient sessionId={null} />);
    const card = await screen.findByTestId("coach-chat-card");
    expect(within(card).getByTestId("card-scope").textContent).toContain("3\u00a0programs");
  });

  it("keeps the new value with its unit in the title", async () => {
    loadCoachChat.mockResolvedValue({ success: true, data: view([CARD]) });
    render(<CoachChatClient sessionId={null} />);
    const card = await screen.findByTestId("coach-chat-card");
    expect(within(card).getByText(/^FTP becomes/).textContent).toBe("FTP becomes 203\u00a0W");
  });

  it("keeps a number with its unit in the coach's reason", async () => {
    loadCoachChat.mockResolvedValue({ success: true, data: view([{ ...CARD, reason: "Best 20 min 214 W times 0.95 is 203 W." }]) });
    render(<CoachChatClient sessionId={null} />);
    const card = await screen.findByTestId("coach-chat-card");
    expect(within(card).getByText(/^Best 20/).textContent).toBe("Best 20\u00a0min 214\u00a0W times 0.95 is 203\u00a0W.");
  });
});
