// @vitest-environment jsdom
import { AssistantChangesClient, type ChangeSetCard } from "@/components/features/AssistantChangesClient";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The Changes feed (docs/plans/revisions.md, 2.9): Undo, and what the page shows after it. */

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
const undoPlanChangeSet = vi.fn();
vi.mock("@/lib/actions/plan-revisions", () => ({ undoPlanChangeSet: (d: unknown) => undoPlanChangeSet(d) }));

beforeEach(() => {
  refresh.mockReset();
  undoPlanChangeSet.mockReset();
});

const card = (over: Partial<ChangeSetCard> = {}): ChangeSetCard => ({
  changeSetId: "chat:1",
  clientName: "Coach chat",
  when: "10 Dec 09:12",
  reasons: ["Easy ride after a hard week"],
  overrides: [],
  objects: [{ type: "planned_session", id: 4, name: "Thu 10 Dec", changes: ["Program Run → Easy ride Z2"] }],
  undone: false,
  ...over,
});

describe("AssistantChangesClient", () => {
  it("the intro names dated sessions, and the Undo sheet says plainly what goes back", () => {
    render(<AssistantChangesClient sets={[card()]} />);
    expect(screen.getByText(/programs, cycles, dated sessions, training numbers, coach memory and athlete profile/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(
      screen.getByText("Each item on this card goes back to how it was before Coach chat changed it. Later changes to the same items are undone too. Logged workouts do not change."),
    ).toBeTruthy();
  });

  it("after Undo the card says Undone and offers no Undo", async () => {
    undoPlanChangeSet.mockResolvedValue({ success: true, data: { objects: 1, skipped: [] } });
    render(<AssistantChangesClient sets={[card(), card({ changeSetId: "chat:2", reasons: ["Other"] })]} />);
    const [first, second] = screen.getAllByTestId("change-set");
    fireEvent.click(within(first).getByRole("button", { name: "Undo" }));
    const sheet = screen.getByRole("heading", { name: "Undo these changes?" }).parentElement!;
    fireEvent.click(within(sheet).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(within(first).getByText("Undone")).toBeTruthy());
    expect(undoPlanChangeSet).toHaveBeenCalledWith({ changeSetId: "chat:1" });
    expect(within(first).queryByRole("button", { name: "Undo" })).toBeNull();
    expect(within(second).getByRole("button", { name: "Undo" })).toBeTruthy();
    // The banner covers plans and training numbers alike.
    expect(screen.getByRole("status").textContent).toBe("Undone. Plans keep the undo in their history, so you can restore those changes there. Training numbers go back to the value from before.");
  });

  it("a set the server marks undone shows Undone with no Undo", () => {
    render(<AssistantChangesClient sets={[card({ undone: true })]} />);
    const [set] = screen.getAllByTestId("change-set");
    expect(within(set).getByText("Undone")).toBeTruthy();
    expect(within(set).queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("keeps a number with its unit in the quoted reason", () => {
    render(<AssistantChangesClient sets={[card({ reasons: ["Best 20 min 214 W times 0.95 is 203 W."] })]} />);
    expect(screen.getByText(/Best 20/).textContent).toBe("“Best 20\u00a0min 214\u00a0W times 0.95 is 203\u00a0W.”");
  });

  it("keeps a number with its unit in the change lines and the limit lines", () => {
    render(
      <AssistantChangesClient
        sets={[
          card({
            overrides: ["Week load 420 min over the 400 min limit"],
            objects: [{ type: "program", id: 7, name: "Upper", changes: ["Bench press 70 kg → 72.5 kg"] }],
          }),
        ]}
      />,
    );
    expect(screen.getByText(/^Bench press/).textContent).toBe("Bench press 70\u00a0kg → 72.5\u00a0kg");
    expect(screen.getByTestId("limit-override").textContent).toBe("Week load 420\u00a0min over the 400\u00a0min limit");
  });
});
