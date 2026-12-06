import { MISSED_REASONS, MISSED_REASON_MAX, activityNote, missedReasonText } from "@/lib/utils/checkin";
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
