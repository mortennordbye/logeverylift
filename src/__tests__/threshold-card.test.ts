import { chatProposalTitle } from "@/lib/utils/coach-chat";
import {
  currentThresholdLine,
  evidenceFits,
  evidenceLine,
  garminStopsWarning,
  sameCurrent,
  sameValueRefusal,
  thresholdCardLines,
  thresholdCardTitle,
  thresholdChangedText,
  thresholdScope,
  type ThresholdEvidence,
} from "@/lib/utils/threshold-card";
import { describe, expect, it } from "vitest";

/**
 * The threshold card's pure parts (docs/plans/coach-gaps.md, 4b, D5). Made-up
 * values only.
 */

const RIDE: ThresholdEvidence = { date: "2026-11-22", what: "Indoor ride", test: false, seconds: 62 * 60, work: false, best20W: 212, npW: 181, avgHr: 131, hr30: 148 };
const TEST: ThresholdEvidence = { date: "2026-12-01", what: "FTP test", test: true, seconds: 20 * 60, work: true, avgW: 220, avgHr: 152 };

describe("the threshold card", () => {
  it("names the value and the change in the title, from the change and never the model", () => {
    expect(thresholdCardTitle("ftp", 205)).toBe("FTP becomes 205 W");
    expect(thresholdCardTitle("lthr_run", 171)).toBe("Run threshold HR becomes 171 bpm");
    expect(chatProposalTitle({ kind: "set_threshold", thresholdKind: "lthr_bike", value: 158, current: null, reason: "x" }, new Map(), new Map())).toEqual({
      title: "Bike threshold HR becomes 158 bpm",
      detail: null,
    });
  });

  it("says what the value reaches: every program that uses it", () => {
    expect(thresholdScope("ftp", 3)).toBe("Every program that uses FTP. 3 programs get new targets.");
    expect(thresholdScope("lthr_bike", 1)).toBe("Every program that uses bike threshold HR. 1 program gets new targets.");
    expect(thresholdScope("lthr_run", 0)).toBe("Every program that uses run threshold HR. No program uses it now.");
  });

  it("says that Garmin then no longer changes the value (D5)", () => {
    expect(garminStopsWarning("ftp")).toEqual({ label: "Garmin", text: "does not change FTP after this. The sync only replaces a value Garmin set." });
  });

  it("shows the current value with its source and date, and the year when it is not this year", () => {
    expect(currentThresholdLine("ftp", { value: 196, source: "garmin", measuredOn: "2026-11-22" }, "2026-12-10")).toBe("Before 196 W · Garmin estimate · 22 Nov.");
    expect(currentThresholdLine("lthr_run", { value: 168, source: "manual", measuredOn: "2025-12-01" }, "2026-12-10")).toBe("Before 168 bpm · Entered · 1 Dec 2025.");
    expect(currentThresholdLine("lthr_bike", null, "2026-12-10")).toBe("Not set before.");
  });

  it("shows each ride or test behind the value with its date and numbers", () => {
    expect(evidenceLine(RIDE)).toEqual({ lead: "22 Nov", text: "Indoor ride · 62 min · best 20 min 212 W · NP 181 W · HR 131 · hardest 30 min HR 148" });
    expect(evidenceLine(TEST)).toEqual({ lead: "1 Dec", text: "FTP test · work 20 min · 220 W · HR 152" });
    // A test whose name does not say so is marked.
    expect(evidenceLine({ ...TEST, what: "Hard ride" }).text).toBe("Hard ride · test · work 20 min · 220 W · HR 152");
    expect(evidenceLine({ date: "2026-10-30", what: "Run", test: false, seconds: null, work: false, avgHr: 150.6 })).toEqual({ lead: "30 Oct", text: "Run · HR 151" });
  });

  it("takes a ride or test only when it has a number the value rests on", () => {
    const hrOnly: ThresholdEvidence = { date: "2026-11-22", what: "Ride", test: false, seconds: 3600, work: false, avgHr: 130 };
    expect(evidenceFits("ftp", hrOnly)).toBe(false);
    expect(evidenceFits("lthr_bike", hrOnly)).toBe(true);
    expect(evidenceFits("ftp", RIDE)).toBe(true);
    expect(evidenceFits("lthr_run", { ...hrOnly, avgHr: null })).toBe(false);
  });

  it("refuses the value it already is", () => {
    expect(sameValueRefusal("ftp", 196, { value: 196.4 })).toBe("FTP is already 196 W. It needs no change.");
    expect(sameValueRefusal("ftp", 197, { value: 196 })).toBeNull();
    expect(sameValueRefusal("ftp", 197, null)).toBeNull();
  });

  it("tells a changed current value from the one the card showed", () => {
    expect(sameCurrent({ id: 4, value: 196 }, { id: 4, value: 196 })).toBe(true);
    expect(sameCurrent(null, null)).toBe(true);
    // The Garmin sync updates its own row of today in place: same row, new value.
    expect(sameCurrent({ id: 4, value: 196 }, { id: 4, value: 199 })).toBe(false);
    expect(sameCurrent({ id: 4, value: 196 }, { id: 9, value: 196 })).toBe(false);
    expect(sameCurrent(null, { id: 9, value: 196 })).toBe(false);
    expect(sameCurrent({ id: 4, value: 196 }, null)).toBe(false);
    expect(thresholdChangedText("ftp")).toBe("Your FTP changed after this card. Ask the coach for a new one.");
  });

  it("writes a heart rate name in lower case inside a sentence and keeps FTP as it is", () => {
    expect(thresholdScope("lthr_run", 2)).toBe("Every program that uses run threshold HR. 2 programs get new targets.");
    expect(garminStopsWarning("lthr_bike").text).toBe("does not change bike threshold HR after this. The sync only replaces a value Garmin set.");
    expect(thresholdChangedText("lthr_run")).toBe("Your run threshold HR changed after this card. Ask the coach for a new one.");
    expect(thresholdChangedText("ftp")).toBe("Your FTP changed after this card. Ask the coach for a new one.");
    expect(thresholdCardTitle("lthr_run", 172)).toBe("Run threshold HR becomes 172 bpm");
  });

  it("shows the Garmin line only when the sync would still update the value", () => {
    const at = (source: "garmin" | "manual" | "test" | "coach" | null) =>
      thresholdCardLines("ftp", { programs: 1, evidence: [RIDE], current: source ? { value: 190, source, measuredOn: "2026-11-22" } : null, today: "2026-12-10" }).warning;
    expect(at("garmin")).toEqual(garminStopsWarning("ftp"));
    expect(at(null)).toEqual(garminStopsWarning("ftp"));
    for (const typed of ["manual", "test", "coach"] as const) expect(at(typed)).toBeUndefined();
  });

  it("builds the card's lines with no colon and no em dash", () => {
    const lines = thresholdCardLines("ftp", { programs: 2, evidence: [RIDE, TEST], current: { value: 196, source: "garmin", measuredOn: "2026-11-22" }, today: "2026-12-10" });
    expect(lines).toEqual({
      scope: "Every program that uses FTP. 2 programs get new targets.",
      steps: [evidenceLine(RIDE), evidenceLine(TEST)],
      data: ["Before 196 W · Garmin estimate · 22 Nov."],
      warning: garminStopsWarning("ftp"),
    });
    const texts = [lines.scope, ...lines.steps!.flatMap((l) => [l.lead, l.text]), ...lines.data!, lines.warning!.label, lines.warning!.text];
    for (const t of texts) expect(t).not.toMatch(/[:—]/);
  });
});
