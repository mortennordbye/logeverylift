// @vitest-environment jsdom
import type { AnswerSession } from "@/components/features/answer-session";
import { AnotherSportButton, MissedAnswer } from "@/components/features/SessionMissAnswer";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Did another sport" and "Change the answer" on a planned session's page
 * (docs/plans/coach-chat-and-swap.md, A1): the sheet lists the day's other
 * sports, a picked one or a typed text is stored as the missed reason, and
 * Change the answer takes the miss back.
 */

const updatePlannedSession = vi.fn();
vi.mock("@/lib/actions/planned-sessions", () => ({ updatePlannedSession: (...a: unknown[]) => updatePlannedSession(...a) }));
const anotherSportActivities = vi.fn();
vi.mock("@/lib/actions/session-match", () => ({ anotherSportActivities: (...a: unknown[]) => anotherSportActivities(...a) }));
vi.mock("@/lib/actions/workouts-compliance", () => ({ manageIllness: vi.fn() }));
vi.mock("@/lib/utils/stale-bundle", () => ({ callAction: (p: Promise<unknown>) => p }));
vi.mock("@/contexts/user-settings-context", () => ({ useUnits: () => ({ distance: "km", swim: "m" }) }));
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const bike: AnswerSession = { id: 41, date: "2026-12-06", name: "Brick bike", summary: "2 h Z2", sport: "bike" };
const runRow = { id: 900, sport: "run", startTime: "07:42", durationS: 58 * 60, distanceM: 10400 };
const swimRow = { id: 901, sport: "swim", startTime: "18:30", durationS: 31 * 60, distanceM: 1200 };

beforeEach(() => {
  updatePlannedSession.mockReset().mockResolvedValue({ success: true, data: { id: 41, date: "2026-12-06", status: "missed" } });
  anotherSportActivities.mockReset().mockResolvedValue({ success: true, data: [runRow, swimRow] });
  refresh.mockReset();
});

const save = (sheet: HTMLElement) => within(sheet).getByRole("button", { name: "Save" }) as HTMLButtonElement;

describe("AnotherSportButton", () => {
  it("lists the day's other sports; a picked one is the reason", async () => {
    render(<AnotherSportButton session={bike} today="2026-12-06" />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Did another sport" })));
    const sheet = screen.getByTestId("missed-sheet");
    expect(anotherSportActivities).toHaveBeenCalledWith({ plannedSessionId: 41 });
    // The reason chips are not shown: the answer is the swap.
    expect(within(sheet).queryByRole("button", { name: "Tired" })).toBeNull();
    expect(save(sheet).disabled).toBe(true);
    expect(within(sheet).getByText("Swim · 18:30")).toBeTruthy();
    expect(within(sheet).getByText("1200 m · 31 min")).toBeTruthy();

    fireEvent.click(within(sheet).getByText("Run · 07:42"));
    expect(within(sheet).getByText("10.4 km · 58 min")).toBeTruthy();
    await act(async () => fireEvent.click(save(sheet)));
    expect(updatePlannedSession).toHaveBeenCalledWith({ op: "miss", id: 41, reason: "Another sport · Run 58 min" });
    expect(refresh).toHaveBeenCalled();
  });

  it("takes a typed text when Garmin lists nothing", async () => {
    anotherSportActivities.mockResolvedValue({ success: true, data: [] });
    render(<AnotherSportButton session={bike} today="2026-12-06" />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Did another sport" })));
    const sheet = screen.getByTestId("missed-sheet");
    expect(within(sheet).queryByTestId("another-sport-activities")).toBeNull();
    expect(within(sheet).getByText("What you did")).toBeTruthy();
    fireEvent.change(within(sheet).getByPlaceholderText("For example Ski 1 h"), { target: { value: "Ski 1 h" } });
    await act(async () => fireEvent.click(save(sheet)));
    expect(updatePlannedSession).toHaveBeenCalledWith({ op: "miss", id: 41, reason: "Another sport · Ski 1 h" });
  });

  it("shows a failed save and stays open", async () => {
    updatePlannedSession.mockResolvedValue({ success: false, error: "Only a planned session can be marked missed." });
    render(<AnotherSportButton session={bike} today="2026-12-06" />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Did another sport" })));
    const sheet = screen.getByTestId("missed-sheet");
    fireEvent.click(within(sheet).getByText("Run · 07:42"));
    await act(async () => fireEvent.click(save(sheet)));
    expect(within(sheet).getByRole("alert").textContent).toBe("Only a planned session can be marked missed.");
    expect(screen.getByTestId("missed-sheet")).toBeTruthy();
  });
});

describe("MissedAnswer", () => {
  it("shows the reason, and Change the answer takes the miss back", async () => {
    render(<MissedAnswer sessionId={41} reason="Another sport · Run 58 min" />);
    expect(screen.getByText("Another sport · Run 58 min")).toBeTruthy();
    expect(screen.getByText("Swapped")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Change the answer" })));
    expect(updatePlannedSession).toHaveBeenCalledWith({ op: "unmiss", id: 41 });
    expect(refresh).toHaveBeenCalled();
  });

  it("shows a failed change", async () => {
    updatePlannedSession.mockResolvedValue({ success: false, error: "This session is not marked missed." });
    render(<MissedAnswer sessionId={41} reason={null} />);
    expect(screen.getByText("Missed")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Change the answer" })));
    expect(screen.getByRole("alert").textContent).toBe("This session is not marked missed.");
  });
});
