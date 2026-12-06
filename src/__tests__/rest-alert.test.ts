import { restDoneBody } from "@/lib/utils/rest-alert";
import { describe, expect, it } from "vitest";

const base = { exerciseName: "Bench press", setNumber: 3, setCount: 4, weightKg: 80, targetReps: 8, durationSeconds: null };

describe("restDoneBody", () => {
  it("names the next set with its weight and reps", () => {
    expect(restDoneBody(base)).toBe("Next · Bench press set 3 of 4 · 80 kg × 8");
  });
  it("a set with no weight gives its reps", () => {
    expect(restDoneBody({ ...base, exerciseName: "Pull-up", weightKg: 0 })).toBe("Next · Pull-up set 3 of 4 · 8 reps");
  });
  it("a timed set gives its time with no colon, and its load", () => {
    expect(restDoneBody({ ...base, exerciseName: "Plank", weightKg: null, targetReps: null, durationSeconds: 45 })).toBe("Next · Plank set 3 of 4 · 45 s");
    expect(restDoneBody({ ...base, exerciseName: "Farmer carry", weightKg: 32.5, targetReps: null, durationSeconds: 90 })).toBe("Next · Farmer carry set 3 of 4 · 1 min 30 s · 32.5 kg");
  });
  it("has no emoji and never repeats the title", () => {
    const body = restDoneBody(base);
    expect(body).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(body.toLowerCase()).not.toContain("rest");
  });
});
