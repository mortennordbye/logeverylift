import { MISSED_REASONS, MISSED_REASON_MAX, activityNote, isSwap, missedReasonText } from "@/lib/utils/checkin";
import { describe, expect, it } from "vitest";

/**
 * The stored missed reason (src/lib/utils/checkin.ts), with "Another sport"
 * from docs/plans/coach-chat-and-swap.md, package A1.
 */

describe("missed reasons", () => {
  it("lists Another sport before Other", () => {
    expect(MISSED_REASONS.indexOf("Another sport")).toBe(MISSED_REASONS.indexOf("Other") - 1);
  });

  it("an activity gives its sport and minutes", () => {
    expect(missedReasonText("Another sport", activityNote({ sport: "run", durationS: 58 * 60 }))).toBe("Another sport · Run 58 min");
  });

  it("an activity of an hour or more gives hours and minutes", () => {
    expect(activityNote({ sport: "swim", durationS: 3600 + 5 * 60 })).toBe("Swim 1 h 5 min");
    expect(activityNote({ sport: "bike", durationS: 2 * 3600 })).toBe("Bike 2 h");
  });

  it("a typed text follows the label", () => {
    expect(missedReasonText("Another sport", "  Ski   1 h ")).toBe("Another sport · Ski 1 h");
  });

  it("is cut to the stored limit", () => {
    const text = missedReasonText("Another sport", "x".repeat(400));
    expect(text).toHaveLength(MISSED_REASON_MAX);
    expect(text.startsWith("Another sport · x")).toBe(true);
  });

  it("has no colon", () => {
    expect(missedReasonText("Another sport", activityNote({ sport: "run", durationS: 600 }))).not.toContain(":");
  });
});

/** Package A2: a stored reason that says the session was swapped for another sport. */
describe("isSwap", () => {
  it("is true for Another sport, with or without a note", () => {
    expect(isSwap(missedReasonText("Another sport", ""))).toBe(true);
    expect(isSwap(missedReasonText("Another sport", "Run 58 min"))).toBe(true);
  });

  it("is false for the other reasons and for no reason", () => {
    expect(isSwap(missedReasonText("No time", "Late meeting"))).toBe(false);
    expect(isSwap(null)).toBe(false);
    expect(isSwap("")).toBe(false);
  });

  it("is false for Other with a note that starts with the same words", () => {
    expect(isSwap(missedReasonText("Other", "Another sporty day"))).toBe(false);
    expect(isSwap(missedReasonText("Other", "Another sports club"))).toBe(false);
  });
});
