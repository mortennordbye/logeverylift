import { nextExercisesToOpen } from "@/lib/utils/next-exercises";
import { describe, expect, it } from "vitest";

const ex = (id: number, setIds: number[]) => ({ id, sets: setIds.map((s) => ({ id: s })) });
const ids = (list: { id: number }[]) => list.map((e) => e.id);

describe("the exercises the lifter most likely opens next", () => {
  const workout = [ex(1, [11, 12]), ex(2, [21, 22]), ex(3, [31]), ex(4, [41])];

  it("are the first two at the start of a workout", () => {
    expect(ids(nextExercisesToOpen(workout, new Set()))).toEqual([1, 2]);
  });

  it("keep the exercise in progress first, and the one after it", () => {
    expect(ids(nextExercisesToOpen(workout, new Set([11])))).toEqual([1, 2]);
  });

  it("skip exercises with every set done", () => {
    expect(ids(nextExercisesToOpen(workout, new Set([11, 12, 31])))).toEqual([2, 4]);
  });

  it("count an exercise with no sets as still to do", () => {
    expect(ids(nextExercisesToOpen([ex(1, [11]), ex(2, []), ex(3, [31])], new Set([11])))).toEqual([2, 3]);
  });

  it("are fewer near the end, and none when all is done", () => {
    expect(ids(nextExercisesToOpen(workout, new Set([11, 12, 21, 22, 31])))).toEqual([4]);
    expect(nextExercisesToOpen(workout, new Set([11, 12, 21, 22, 31, 41]))).toEqual([]);
  });
});
