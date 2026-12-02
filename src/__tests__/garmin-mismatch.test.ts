import { garminMismatch, mismatchText, mismatchTimes } from "@/lib/utils/garmin-mismatch";
import { describe, expect, it } from "vitest";

describe("garminMismatch", () => {
  it("the owner's run of 2 Dec: 9 s in the app, 65 min on the watch, is app_short", () => {
    const m = garminMismatch(9, 3900, 3900);
    expect(m).toEqual({ kind: "app_short", appSeconds: 9, garminSeconds: 3900 });
    expect(mismatchTimes(m!)).toBe("App 0:09 · Garmin 1:05:00");
    expect(mismatchText(m!, "run")).toBe("The app run was much shorter than your watch. The steps use the Garmin activity.");
  });

  it("times that fit, or differ by little, are no mismatch", () => {
    expect(garminMismatch(3880, 3900, 3900)).toBeNull();
    expect(garminMismatch(1800, 3900, 3900)).toEqual({ kind: "app_short", appSeconds: 1800, garminSeconds: 3900 });
    expect(garminMismatch(2000, 3900, 3900)).toBeNull();
    // Under half, but only 5 min apart: a short session never flags.
    expect(garminMismatch(200, 500, 500)).toBeNull();
  });

  it("a full app ride inside a longer watch activity (two rides in one file) is no mismatch", () => {
    expect(garminMismatch(3900, 8100, 3900)).toBeNull();
  });

  it("a watch stopped early is garmin_short", () => {
    expect(garminMismatch(3900, 600, 3900)).toEqual({ kind: "garmin_short", appSeconds: 3900, garminSeconds: 600 });
    expect(mismatchText(garminMismatch(3900, 600, 3900)!, "ride")).toBe("Your watch stopped early. The steps keep the app's times.");
  });
});
