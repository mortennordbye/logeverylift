import { describe, expect, it } from "vitest";
import { withAdded, workoutRow } from "@/lib/utils/workout-row";

describe("workoutRow", () => {
  it("builds the row of a just-added exercise as the workout page does", () => {
    const row = workoutRow(7, { id: 3, name: "Bench Press", isTimed: false, discipline: null }, []);
    expect(row).toEqual({
      id: 7,
      exerciseId: 3,
      name: "Bench Press",
      isTimed: false,
      isRunning: false,
      discipline: null,
      sets: [],
      stepSummary: null,
      opensExercise: false,
    });
  });

  it("marks Running and the endurance disciplines as running", () => {
    expect(workoutRow(1, { id: 1, name: "Running", isTimed: true, discipline: null }, []).isRunning).toBe(true);
    expect(workoutRow(1, { id: 1, name: "Easy ride", isTimed: true, discipline: "bike" }, []).isRunning).toBe(true);
  });
});

describe("withAdded", () => {
  const list = [{ id: 1 }, { id: 2 }];

  it("puts added rows the list lacks at the end", () => {
    expect(withAdded(list, [{ id: 3 }])).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
  });

  it("gives the same list when it has every added row, so nothing shows twice", () => {
    expect(withAdded(list, [{ id: 2 }])).toBe(list);
    expect(withAdded(list, [])).toBe(list);
  });
});
