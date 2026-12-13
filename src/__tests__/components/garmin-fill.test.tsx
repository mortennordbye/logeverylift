// @vitest-environment jsdom
import { GarminFill } from "@/components/features/bike/GarminFill";
import { HistoryClient } from "@/components/features/HistoryClient";
import { garminLine } from "@/lib/utils/last-session";
import type { SessionWithStats } from "@/types/workout";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The Garmin mismatch box, Pick from Garmin, and the Garmin line in History and on Home. */

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }), usePathname: () => "/history" }));
vi.mock("@/components/ui/BackLink", () => ({ BackLink: () => <span>Back</span>, useReturnTo: () => vi.fn() }));
const pickRideGarminActivity = vi.fn();
vi.mock("@/lib/actions/ride-garmin", () => ({ undoRideGarminFill: vi.fn(), pickRideGarminActivity: (d: unknown) => pickRideGarminActivity(d) }));

const START = Date.UTC(2026, 11, 2, 6, 5, 0);
const option = { garminActivityId: 777, startMs: START, seconds: 3900, segment: 0, meters: 8600 };

beforeEach(() => {
  refresh.mockReset();
  pickRideGarminActivity.mockReset();
});

describe("GarminFill", () => {
  it("a fill far longer than the app run shows both times and what the app did", () => {
    render(
      <GarminFill rideId={5} garmin={{ state: "filled", candidates: [], mismatch: { kind: "app_short", appSeconds: 9, garminSeconds: 3900 }, options: [] }} timeZone="Europe/Oslo" noun="runs" />,
    );
    const box = screen.getByTestId("summary-garmin-mismatch");
    expect(box.textContent).toBe("App 0:09 · Garmin 1:05:00The app run was much shorter than your watch. The steps use the Garmin activity.");
    expect(screen.getByTestId("summary-garmin").textContent).toContain("Steps filled from Garmin");
  });

  it("with no match, Pick from Garmin lists the day's runs and a tap fills from that one", async () => {
    pickRideGarminActivity.mockResolvedValue({ success: true, data: null });
    render(<GarminFill rideId={5} garmin={{ state: "none", candidates: [], mismatch: null, options: [option] }} timeZone="Europe/Oslo" noun="runs" />);
    const box = screen.getByTestId("summary-garmin-choose");
    expect(box.textContent).toContain("No Garmin match");
    fireEvent.click(within(box).getByRole("button", { name: "Pick from Garmin" }));
    fireEvent.click(within(box).getByRole("button", { name: "Wed 07:05 · 65 min · 8.6 km" }));
    await waitFor(() => expect(pickRideGarminActivity).toHaveBeenCalledWith({ rideId: 5, garminActivityId: 777, segment: 0 }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("a filled run offers the other activities as Wrong Garmin activity; two matches keep their own Pick", () => {
    const { unmount } = render(<GarminFill rideId={5} garmin={{ state: "filled", candidates: [], mismatch: null, options: [option] }} timeZone="Europe/Oslo" noun="runs" />);
    expect(screen.getByTestId("summary-garmin-choose").textContent).toContain("Wrong Garmin activity?");
    unmount();
    render(<GarminFill rideId={5} garmin={{ state: "pick", candidates: [option, { ...option, garminActivityId: 778 }], mismatch: null, options: [option] }} timeZone="Europe/Oslo" noun="runs" />);
    expect(screen.getByTestId("summary-garmin-pick")).toBeTruthy();
    expect(screen.queryByTestId("summary-garmin-choose")).toBeNull();
  });
});

describe("the Garmin line", () => {
  const session = (id: number): SessionWithStats =>
    ({ id, programName: `Run ${id}`, startTime: new Date(START), durationMinutes: 65, setCount: 1, exerciseCount: 1, totalVolumeKg: 0, source: "app", intendedDate: null, exerciseNames: ["Run"] }) as unknown as SessionWithStats;

  it("History says matched, waiting or differ per workout, and nothing for one with no ride or run", () => {
    render(<HistoryClient sessions={[session(1), session(2), session(3), session(4)]} garmin={{ 1: "matched", 2: "waiting", 3: "differ" }} />);
    expect(screen.getAllByTestId("history-garmin").map((c) => c.textContent)).toEqual(["Matched to Garmin", "Waiting for Garmin", "App and Garmin differ"]);
  });

  it("the Last session card puts the state on its match line", () => {
    expect(garminLine("Matched to Garmin · Treadmill Running · 1:05", "differ")).toBe("App and Garmin differ · Treadmill Running · 1:05");
    expect(garminLine("Logged in the app", "waiting")).toBe("Logged in the app · Waiting for Garmin");
    expect(garminLine("Matched to Garmin · Indoor Cycling", "matched")).toBe("Matched to Garmin · Indoor Cycling");
  });
});
