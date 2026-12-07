// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The gallery's samples render each widget's real view with made-up data
 * (src/components/features/home/samples.ts), the same for every user. Edit
 * mode's previews never show made-up numbers on the user's own home (hub
 * decision, 2026-11-14): they are the neutral skeleton. No loader runs for
 * either, so no user data and no query.
 */

const loads = vi.hoisted(() => ({
  recentPrs: vi.fn(),
  friendsActivity: vi.fn(),
  garminReadiness: vi.fn(),
  streak: vi.fn(),
  bodyWeight: vi.fn(),
  trainingLoad: vi.fn(),
  weeklySets: vi.fn(),
  raceCountdown: vi.fn(),
  lastSession: vi.fn(),
}));
vi.mock("@/components/features/home/widgets/recent-prs/load", () => ({ loadRecentPrs: loads.recentPrs }));
vi.mock("@/components/features/home/widgets/friends-activity/load", () => ({ loadFriendsActivity: loads.friendsActivity }));
vi.mock("@/components/features/home/widgets/garmin-readiness/load", () => ({ loadGarminReadiness: loads.garminReadiness }));
vi.mock("@/components/features/home/widgets/streak/load", () => ({ loadStreak: loads.streak }));
vi.mock("@/components/features/home/widgets/body-weight/load", () => ({ loadBodyWeight: loads.bodyWeight }));
vi.mock("@/components/features/home/widgets/training-load/load", () => ({ loadTrainingLoad: loads.trainingLoad }));
vi.mock("@/components/features/home/widgets/weekly-sets/load", () => ({ loadWeeklySets: loads.weeklySets }));
vi.mock("@/components/features/home/widgets/race-countdown/load", () => ({ loadRaceCountdown: loads.raceCountdown }));
vi.mock("@/components/features/home/widgets/last-session/load", () => ({ loadLastSession: loads.lastSession }));
vi.mock("@/components/ui/theme-provider", () => ({ useTheme: () => ({ weeklyGoal: 4 }) }));
// "Did another sport" calls a Server Action; endurance-today.test.tsx covers it.
vi.mock("@/components/features/SessionMissAnswer", () => ({ AnotherSportButton: () => null }));
vi.mock("@/components/features/SkipAutoDayButton", () => ({ SkipAutoDayButton: () => null }));
vi.mock("@/components/features/guided/SavedRunLink", () => ({ SavedRunLink: () => null }));

const { RENDERERS } = await import("@/components/features/home/widgets");
const { WIDGETS } = await import("@/lib/home/widgets");

/** One piece of sample text each preview must show (samples.ts). */
const SAMPLE_TEXT: Record<keyof typeof RENDERERS, RegExp> = {
  title: /LogEveryLift/,
  today: /Upper Body A/,
  cycle: /Hypertrophy Block|of 8/,
  date: /Friday, 13 November/,
  enduranceToday: /Tempo run/,
  week: /^13$/,
  lastSession: /Long ride · Sun 22 Nov/,
  weeklyGoal: /^of 4$/,
  recentPrs: /Bench Press/,
  friendsActivity: /Ola N/,
  garminReadiness: /^68$/,
  streak: /^9$/,
  bodyWeight: /^82\.4$/,
  trainingLoad: /Form · Fresh/,
  weeklySets: /^38$/,
  raceCountdown: /Oslo Half · 6 Dec/,
};

afterEach(cleanup);

describe("samples show made-up data; previews show none", () => {
  for (const [id, def] of Object.entries(WIDGETS)) {
    it(id, () => {
      const r = RENDERERS[id as keyof typeof RENDERERS];
      const text = SAMPLE_TEXT[id as keyof typeof RENDERERS];
      for (const size of def.sizes) {
        const sample = render(<>{r.Sample({ size })}</>);
        expect(screen.getAllByText(text).length, `${id} ${size} sample`).toBeGreaterThan(0);
        sample.unmount();
        // The title preview is the app's name, not data; every other preview is a skeleton.
        if (id !== "title") {
          const preview = render(<>{r.Preview({ size })}</>);
          expect(screen.queryAllByText(text), `${id} ${size} preview`).toHaveLength(0);
          preview.unmount();
        }
      }
      for (const load of Object.values(loads)) expect(load).not.toHaveBeenCalled();
    });
  }
});
