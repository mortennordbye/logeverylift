// @vitest-environment jsdom
import { CoachProposalCard } from "@/components/features/CoachProposalCard";
import type { CoachCardView } from "@/lib/utils/coach";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The adaptive coach's card on Home (docs/plans/adaptive-coach.md, section 3,
 * step 7): the card opens the sheet with every change ticked, Accept sends
 * only the ticked ones through callAction, a refused change stays in the
 * sheet with why, and Dismiss changes nothing.
 */

const acceptCoachProposal = vi.fn();
const dismissCoachProposal = vi.fn();
vi.mock("@/lib/actions/coach-proposals", () => ({
  acceptCoachProposal: (...a: unknown[]) => acceptCoachProposal(...a),
  dismissCoachProposal: (...a: unknown[]) => dismissCoachProposal(...a),
}));
const callAction = vi.fn();
vi.mock("@/lib/utils/stale-bundle", () => ({ callAction: (p: Promise<unknown>) => callAction(p) }));
const refresh = vi.fn();
const search = vi.hoisted(() => ({ value: "" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }), useSearchParams: () => new URLSearchParams(search.value) }));

const proposal: CoachCardView = {
  id: 7,
  headline: "Missed Wednesday's Tempo run",
  meta: "Opus 5.5 · $0.07",
  summary: "You missed the tempo run. Move it to Thursday.",
  changes: [
    { index: 0, title: "Move Tempo run from Wed to Thu", detail: null, reason: "Thursday has no hard day next to it." },
    { index: 1, title: "Keep a note for the coach", detail: "Left knee sore.", reason: "You named it." },
  ],
};

beforeEach(() => {
  acceptCoachProposal.mockReset().mockResolvedValue({ success: true, data: { outcomes: [{ status: "applied" }, { status: "applied" }] } });
  dismissCoachProposal.mockReset().mockResolvedValue({ success: true, data: null });
  callAction.mockReset().mockImplementation((p: Promise<unknown>) => p);
  refresh.mockReset();
  search.value = "";
});

function openSheet() {
  render(<CoachProposalCard proposal={proposal} />);
  fireEvent.click(screen.getByTestId("coach-card"));
  return screen.getByTestId("coach-sheet");
}

describe("CoachProposalCard", () => {
  it("shows the headline, the count and the summary on the card", () => {
    render(<CoachProposalCard proposal={proposal} />);
    const card = screen.getByTestId("coach-card");
    expect(card.textContent).toContain("Coach · missed Wednesday's Tempo run");
    expect(card.textContent).toContain("2 changes");
    expect(card.textContent).toContain("You missed the tempo run. Move it to Thursday.");
  });

  it("accepts only the ticked changes, then hides the card and refreshes", async () => {
    const sheet = openSheet();
    const boxes = within(sheet).getAllByRole("checkbox");
    expect(boxes.map((b) => b.getAttribute("aria-checked"))).toEqual(["true", "true"]);
    fireEvent.click(boxes[1]);
    acceptCoachProposal.mockResolvedValue({ success: true, data: { outcomes: [{ status: "applied" }, { status: "not_picked" }] } });
    await act(async () => {
      fireEvent.click(within(sheet).getByRole("button", { name: "Accept 1" }));
    });
    expect(acceptCoachProposal).toHaveBeenCalledWith({ id: 7, picks: [0] });
    expect(callAction).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("coach-card")).toBeNull();
  });

  it("keeps the sheet open with why when a change is refused", async () => {
    acceptCoachProposal.mockResolvedValue({
      success: true,
      data: { outcomes: [{ status: "refused", why: "This changed after the coach read it." }, { status: "applied" }] },
    });
    const sheet = openSheet();
    await act(async () => {
      fireEvent.click(within(sheet).getByRole("button", { name: "Accept 2" }));
    });
    expect(within(sheet).getByRole("alert").textContent).toBe("Not applied. This changed after the coach read it.");
    expect(within(sheet).getByText("Done")).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("Close shuts the sheet and decides nothing", () => {
    const sheet = openSheet();
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(acceptCoachProposal).not.toHaveBeenCalled();
    expect(dismissCoachProposal).not.toHaveBeenCalled();
    expect(screen.getByTestId("coach-card")).toBeTruthy();
  });

  it("after Accept, closing the sheet with Escape also hides the card and refreshes", async () => {
    acceptCoachProposal.mockResolvedValue({ success: true, data: { outcomes: [{ status: "refused", why: "No." }, { status: "applied" }] } });
    const sheet = openSheet();
    await act(async () => {
      fireEvent.click(within(sheet).getByRole("button", { name: "Accept 2" }));
    });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("coach-card")).toBeNull();
  });

  it("opens its sheet at once when the push link names it, and not for another proposal", () => {
    search.value = "coach=7";
    const { unmount } = render(<CoachProposalCard proposal={proposal} />);
    expect(screen.getByTestId("coach-sheet")).toBeTruthy();
    unmount();
    search.value = "coach=8";
    render(<CoachProposalCard proposal={proposal} />);
    expect(screen.queryByTestId("coach-sheet")).toBeNull();
  });

  it("dismisses without applying anything", async () => {
    const sheet = openSheet();
    await act(async () => {
      fireEvent.click(within(sheet).getByRole("button", { name: "Dismiss" }));
    });
    expect(dismissCoachProposal).toHaveBeenCalledWith({ id: 7 });
    expect(acceptCoachProposal).not.toHaveBeenCalled();
    expect(screen.queryByTestId("coach-card")).toBeNull();
  });

  it("shows the error and keeps the card when the action fails", async () => {
    acceptCoachProposal.mockResolvedValue({ success: false, error: "This proposal is no longer open." });
    const sheet = openSheet();
    await act(async () => {
      fireEvent.click(within(sheet).getByRole("button", { name: "Accept 2" }));
    });
    expect(within(sheet).getByRole("alert").textContent).toBe("This proposal is no longer open.");
    expect(screen.getByTestId("coach-card")).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
  });
});
