// @vitest-environment jsdom
import { CheckinSheet, type CheckinSession } from "@/components/features/CheckinSheet";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The evening check-in sheet (src/components/features/CheckinSheet.tsx): No
 * with a reason and a note stores the miss; Yes on a lifting session opens
 * its workout; two open sessions are asked one after the other.
 */

const updatePlannedSession = vi.fn();
vi.mock("@/lib/actions/planned-sessions", () => ({ updatePlannedSession: (...a: unknown[]) => updatePlannedSession(...a) }));
vi.mock("@/lib/actions/workouts-compliance", () => ({ confirmPlannedDone: vi.fn(), manageIllness: vi.fn() }));
const anotherSportActivities = vi.fn();
vi.mock("@/lib/actions/session-match", () => ({ anotherSportActivities: (...a: unknown[]) => anotherSportActivities(...a) }));
vi.mock("@/lib/utils/stale-bundle", () => ({ callAction: (p: Promise<unknown>) => p }));
vi.mock("@/contexts/user-settings-context", () => ({ useUnits: () => ({ distance: "km", swim: "m" }) }));
const refresh = vi.fn();
const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, replace }) }));

const lift: CheckinSession = { id: 5, date: "2026-12-06", name: "Push day", summary: null, sport: null, programId: 12 };
const run: CheckinSession = { id: 6, date: "2026-12-06", name: "Easy run", summary: "45 min easy", sport: "run", programId: 13 };

beforeEach(() => {
  updatePlannedSession.mockReset().mockResolvedValue({ success: true, data: { id: 5, date: "2026-12-06", status: "missed" } });
  refresh.mockReset();
  replace.mockReset();
  anotherSportActivities.mockReset().mockResolvedValue({ success: true, data: [] });
});

const save = () => screen.getByRole("button", { name: "Save" });

describe("CheckinSheet", () => {
  it("No with a reason and a note stores the miss, then closes and drops the link", async () => {
    render(<CheckinSheet sessions={[lift]} today="2026-12-06" endurance={false} />);
    expect(screen.getByText("Did you train today?")).toBeTruthy();
    expect(screen.getByText("Push day")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    expect((save() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Party or social" }));
    fireEvent.change(screen.getByPlaceholderText("Optional"), { target: { value: "Birthday dinner" } });
    await act(async () => fireEvent.click(save()));
    expect(updatePlannedSession).toHaveBeenCalledWith({ op: "miss", id: 5, reason: "Party or social · Birthday dinner" });
    expect(replace).toHaveBeenCalledWith("/", { scroll: false });
  });

  it("Other needs a note, which is the reason alone", async () => {
    render(<CheckinSheet sessions={[lift]} today="2026-12-06" endurance={false} />);
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    fireEvent.click(screen.getByRole("button", { name: "Other" }));
    expect((save() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText("Optional"), { target: { value: "Gym closed" } });
    await act(async () => fireEvent.click(save()));
    expect(updatePlannedSession).toHaveBeenCalledWith({ op: "miss", id: 5, reason: "Gym closed" });
  });

  it("Another sport on a lifting session takes the typed text and reads no activities", async () => {
    render(<CheckinSheet sessions={[lift]} today="2026-12-06" endurance={false} />);
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    fireEvent.click(screen.getByRole("button", { name: "Another sport" }));
    expect((save() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText("For example Ski 1 h"), { target: { value: "Ski 1 h" } });
    await act(async () => fireEvent.click(save()));
    expect(anotherSportActivities).not.toHaveBeenCalled();
    expect(updatePlannedSession).toHaveBeenCalledWith({ op: "miss", id: 5, reason: "Another sport · Ski 1 h" });
  });

  it("Another sport on an endurance session lists the day's other sports", async () => {
    anotherSportActivities.mockResolvedValue({ success: true, data: [{ id: 3, sport: "swim", startTime: "18:30", durationS: 1860, distanceM: 1200 }] });
    render(<CheckinSheet sessions={[run]} today="2026-12-06" endurance={true} />);
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Another sport" })));
    expect(anotherSportActivities).toHaveBeenCalledWith({ plannedSessionId: 6 });
    fireEvent.click(screen.getByText("Swim · 18:30"));
    await act(async () => fireEvent.click(save()));
    expect(updatePlannedSession).toHaveBeenCalledWith({ op: "miss", id: 6, reason: "Another sport · Swim 31 min" });
  });

  it("Yes on a lifting session opens its workout", () => {
    render(<CheckinSheet sessions={[lift]} today="2026-12-06" endurance={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    expect(screen.getByRole("link", { name: "Open workout" }).getAttribute("href")).toBe("/programs/12/workout");
  });

  it("without the endurance add-on, Yes on a run opens its workout too (the time form needs the add-on)", () => {
    render(<CheckinSheet sessions={[run]} today="2026-12-06" endurance={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    expect(screen.getByRole("link", { name: "Open workout" }).getAttribute("href")).toBe("/programs/13/workout");
    expect(screen.queryByLabelText("Time in minutes")).toBeNull();
  });

  it("with the add-on, Yes on a run asks for its time", () => {
    render(<CheckinSheet sessions={[run]} today="2026-12-06" endurance={true} />);
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    expect(screen.getByLabelText("Time in minutes")).toBeTruthy();
  });

  it("two open sessions are asked one after the other", async () => {
    render(<CheckinSheet sessions={[lift, run]} today="2026-12-06" endurance={false} />);
    expect(screen.getByText("Today · 1 of 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    fireEvent.click(screen.getByRole("button", { name: "No time" }));
    await act(async () => fireEvent.click(save()));
    expect(updatePlannedSession).toHaveBeenCalledWith({ op: "miss", id: 5, reason: "No time" });
    expect(screen.getByText("Today · 2 of 2")).toBeTruthy();
    expect(screen.getByText("Easy run · 45 min easy")).toBeTruthy();
    expect(replace).not.toHaveBeenCalled();
  });

  it("Home refreshing after an answer, with the answered session gone from the props, keeps asking the next one", async () => {
    const { rerender } = render(<CheckinSheet sessions={[lift, run]} today="2026-12-06" endurance={false} />);
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    fireEvent.click(screen.getByRole("button", { name: "Travel" }));
    await act(async () => fireEvent.click(save()));
    rerender(<CheckinSheet sessions={[run]} today="2026-12-06" endurance={false} />);
    expect(screen.getByText("Today · 2 of 2")).toBeTruthy();
    expect(screen.getByText("Easy run · 45 min easy")).toBeTruthy();
  });

  it("a failed save shows the error and keeps the sheet", async () => {
    updatePlannedSession.mockResolvedValue({ success: false, error: "Session not found" });
    render(<CheckinSheet sessions={[lift]} today="2026-12-06" endurance={false} />);
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    fireEvent.click(screen.getByRole("button", { name: "Tired" }));
    await act(async () => fireEvent.click(save()));
    expect(screen.getByRole("alert").textContent).toBe("Session not found");
    expect(replace).not.toHaveBeenCalled();
  });
});
