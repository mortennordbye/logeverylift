// @vitest-environment jsdom
import type { HomeCore } from "@/lib/home/core";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/ui/theme-provider", () => ({ useTheme: () => ({ weeklyGoal: 4 }) }));

const { weekWidget } = await import("@/components/features/home/widgets/week/View");

/**
 * The home week strip (docs/plans/coach-chat-and-swap.md, A2): a past day
 * whose missed sessions were all swapped for another sport reads "swapped",
 * not "missed".
 */

const WEEK = ["2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-14", "2026-11-15"];
const row = (date: string, missedReason: string | null) => ({ date, status: "missed", missedReason });

function core(weekPlanned: ReturnType<typeof row>[]): HomeCore {
  return {
    info: { cycle: { scheduleType: "day_of_week", startDate: "2026-11-02", slots: [] }, endDate: "2026-12-31" },
    weekDates: WEEK,
    todayStr: WEEK[4],
    completedDates: new Set<string>(),
    weekPlanned,
    stats: { totalWorkouts: 0, totalReps: 0, totalSets: 0, thisWeekWorkouts: 0 },
  } as unknown as HomeCore;
}

describe("week strip, swapped day", () => {
  it("a day whose misses are all swaps reads swapped; a day with a plain miss reads missed", () => {
    render(
      <>
        {weekWidget.View({
          data: {
            core: core([
              row(WEEK[0], "Another sport · Run 58 min"),
              row(WEEK[1], "Another sport · Run 58 min"),
              row(WEEK[1], null),
              row(WEEK[2], "No time"),
            ]),
          },
          size: "m",
        })}
      </>,
    );
    expect(screen.getByRole("img", { name: "Monday: swapped" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Tuesday: missed, 2 sessions" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Wednesday: missed" })).toBeTruthy();
  });
});
