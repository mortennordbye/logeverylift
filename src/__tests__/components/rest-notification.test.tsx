// @vitest-environment jsdom
import { WorkoutSessionProvider, useWorkoutSession } from "@/contexts/workout-session-context";
import { setUserSettings } from "@/contexts/user-settings-context";
import { act, render } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The rest timer's notification: "Rest done" with the next set, no emoji,
 * and nothing when the Rest timer switch in Settings is off.
 */

vi.mock("@/lib/actions/workout-sessions", () => ({ setSessionReadiness: vi.fn() }));
const { sendNotification } = vi.hoisted(() => ({ sendNotification: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ requestNotificationPermission: vi.fn(), sendNotification }));

const probe: { current: ReturnType<typeof useWorkoutSession> } = { current: null };
function Probe() {
  const value = useWorkoutSession();
  useEffect(() => {
    probe.current = value;
  });
  return null;
}

const settings = (restAlerts: boolean) => setUserSettings({ timeZone: "UTC", units: { distance: "km", swim: "m" }, restAlerts });

beforeEach(() => {
  localStorage.clear();
  sendNotification.mockReset();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

async function restFor(seconds: number, body?: string) {
  render(
    <WorkoutSessionProvider>
      <Probe />
    </WorkoutSessionProvider>,
  );
  await act(async () => probe.current!.setRestTimerEnd(7, Date.now() + seconds * 1000, body));
  await act(async () => vi.advanceTimersByTime(seconds * 1000 + 10));
}

describe("rest notification", () => {
  it("says Rest done and names the next set", async () => {
    settings(true);
    await restFor(90, "Next · Bench press set 3 of 4 · 80 kg × 8");
    expect(sendNotification).toHaveBeenCalledWith("Rest done", "Next · Bench press set 3 of 4 · 80 kg × 8");
  });

  it("has a plain line when the next set is not known", async () => {
    settings(true);
    await restFor(60);
    expect(sendNotification).toHaveBeenCalledWith("Rest done", "Time for the next set");
  });

  it("sends nothing with the Rest timer switch off", async () => {
    settings(false);
    await restFor(60, "Next · Squat set 2 of 3 · 100 kg × 5");
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it("a changed rest time keeps the next set; null says none follows", async () => {
    settings(true);
    render(
      <WorkoutSessionProvider>
        <Probe />
      </WorkoutSessionProvider>,
    );
    await act(async () => probe.current!.setRestTimerEnd(7, Date.now() + 60_000, "Next · Squat set 2 of 3 · 100 kg × 5"));
    await act(async () => probe.current!.setRestTimerEnd(7, Date.now() + 90_000));
    await act(async () => vi.advanceTimersByTime(90_010));
    expect(sendNotification).toHaveBeenLastCalledWith("Rest done", "Next · Squat set 2 of 3 · 100 kg × 5");
    await act(async () => probe.current!.setRestTimerEnd(7, Date.now() + 60_000, null));
    await act(async () => vi.advanceTimersByTime(60_010));
    expect(sendNotification).toHaveBeenLastCalledWith("Rest done", "Time for the next set");
  });
});
