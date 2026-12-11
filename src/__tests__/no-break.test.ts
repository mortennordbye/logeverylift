import { keepUnits } from "@/lib/utils/no-break";
import { describe, expect, it } from "vitest";

describe("keepUnits", () => {
  it("keeps a number with its unit or month, a range in one piece, and a middle dot at a line end", () => {
    expect(keepUnits("This card 40 min · the plan 65 min (20 Nov).")).toBe("This card 40 min · the plan 65 min (20 Nov).");
    expect(keepUnits("120-144 W · HR 130-142 · 80-90 rpm")).toBe("120‑144 W · HR 130‑142 · 80‑90 rpm");
  });

  it("keeps a percentage or a zone with the threshold it is of", () => {
    expect(keepUnits("10 min cool-down 40-50% FTP")).toBe("10 min cool-down 40‑50% FTP");
    expect(keepUnits("10 min cool-down Z1 HR")).toBe("10 min cool-down Z1 HR");
  });

  it("keeps HR and NP with the number after them", () => {
    expect(keepUnits("hardest 30 min HR 149 · NP 182 W")).toBe("hardest 30\u00a0min HR\u00a0149\u00a0· NP\u00a0182\u00a0W");
  });

  it("keeps a count with the programs it counts", () => {
    expect(keepUnits("uses FTP. 2 programs get new targets. 1 program")).toBe("uses FTP. 2\u00a0programs get new targets. 1\u00a0program");
  });

  it("leaves words alone", () => {
    expect(keepUnits("Warm-up · easy")).toBe("Warm-up · easy");
    expect(keepUnits("May the ride be easy")).toBe("May the ride be easy");
  });
});
