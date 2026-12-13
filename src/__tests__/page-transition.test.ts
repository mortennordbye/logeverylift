import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  consumeHistoryNav,
  consumeNavIntent,
  markProgrammaticBack,
  markTabSwitch,
  resetNavIntent,
} from "@/lib/utils/nav-intent";
import { type Direction, type NavSource, resolveDirection } from "@/lib/utils/page-transition";

describe("resolveDirection", () => {
  // One case per kind of navigation (docs: the skeletons and slides plan).
  // Opening a page slides forward whatever the depths; our Back slides back;
  // a tab switch and the platform's own swipe do not slide.
  const cases: [string, string, string, NavSource, Direction][] = [
    ["a deeper page", "/programs/4/workout", "/programs/4/workout/exercises/9", "push", "forward"],
    ["the exercise page from a set list's title (higher in the URL tree)", "/programs/4/workout/exercises/9", "/exercises/3", "push", "forward"],
    ["a matched session from a Garmin activity", "/more/garmin/activity/9", "/history/5", "push", "forward"],
    ["the exercise page from a History session (same depth)", "/history/5", "/exercises/3", "push", "forward"],
    ["a sibling set list", "/programs/4/workout/exercises/9", "/programs/4/workout/exercises/10", "push", "forward"],
    ["a tab bar tap between tabs", "/", "/cycles", "tab", "none"],
    ["a tab bar tap from deep in a workout", "/programs/4/workout/exercises/9", "/programs", "tab", "none"],
    ["the Workout tab to a deep workout page", "/more", "/programs/4/workout/exercises/9", "tab", "none"],
    ["Finish to the home (a replace, not a Back)", "/programs/4/workout/finish", "/", "push", "none"],
    ["a link to a tab page", "/more/metrics", "/more", "push", "none"],
    ["our Back popping to the parent", "/programs/4/workout/exercises/9", "/programs/4/workout", "programmatic-back", "back"],
    ["our Back linking to the parent with nothing to pop", "/history/12", "/history", "programmatic-back", "back"],
    ["our Back to the home", "/history", "/", "programmatic-back", "back"],
    ["our Back to a page as deep as this one", "/history/12", "/more/friends", "programmatic-back", "back"],
    ["our Back to a deeper page", "/more", "/more/metrics", "programmatic-back", "back"],
    ["the iOS edge swipe back", "/programs/4/workout/exercises/9", "/programs/4/workout", "history", "none"],
    ["the browser's forward button", "/programs/4/workout", "/programs/4/workout/exercises/9", "history", "none"],
  ];
  it.each(cases)("%s", (_name, from, to, source, want) => {
    expect(resolveDirection(from, to, source)).toBe(want);
  });

  it("never slides when the path has not changed", () => {
    for (const source of ["push", "history", "programmatic-back", "tab"] as const) {
      expect(resolveDirection("/more", "/more", source)).toBe("none");
    }
  });
});

describe("nav intent", () => {
  beforeEach(() => {
    vi.useRealTimers();
    resetNavIntent();
  });

  it("is null when nothing marked it", () => {
    expect(consumeNavIntent()).toBe(null);
  });

  it("reports a marked back exactly once", () => {
    markProgrammaticBack();
    expect(consumeNavIntent()).toBe("back");
    expect(consumeNavIntent()).toBe(null);
  });

  it("reports a tab switch, and the latest mark wins", () => {
    markProgrammaticBack();
    markTabSwitch();
    expect(consumeNavIntent()).toBe("tab");
  });

  it("expires so a marked call that never navigated cannot colour a later swipe", () => {
    vi.useFakeTimers();
    markProgrammaticBack();
    vi.advanceTimersByTime(1_500);
    expect(consumeNavIntent()).toBe(null);
    vi.useRealTimers();
  });

  it("does not expire a mark that is consumed promptly", () => {
    vi.useFakeTimers();
    markProgrammaticBack();
    vi.advanceTimersByTime(200);
    expect(consumeNavIntent()).toBe("back");
    vi.useRealTimers();
  });
});

describe("consumeHistoryNav", () => {
  // The suite runs in the node environment, so this also covers the server
  // render path, where `window` does not exist and the helper must not throw.
  it("reports false and does not throw when there is no window", () => {
    expect(typeof globalThis.window).toBe("undefined");
    expect(() => consumeHistoryNav()).not.toThrow();
    expect(consumeHistoryNav()).toBe(false);
  });

  it("reads the flag the pre-hydration script sets, and clears it", () => {
    const g = globalThis as { window?: unknown };
    g.window = { __lelHistoryNav: true };
    try {
      expect(consumeHistoryNav()).toBe(true);
      // Cleared, so one pop cannot silence a later push.
      expect(consumeHistoryNav()).toBe(false);
    } finally {
      delete g.window;
    }
  });
});
