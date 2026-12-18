import { allSetsLogged, backToWorkoutList, nextExercisesToOpen, nextSetsToLog } from "@/lib/utils/next-exercises";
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

describe("the sets the lifter most likely opens next", () => {
  const sets = [{ id: 11 }, { id: 12 }, { id: 13 }];

  it("are the first two sets not logged", () => {
    expect(ids(nextSetsToLog(sets, new Set()))).toEqual([11, 12]);
    expect(ids(nextSetsToLog(sets, new Set([11])))).toEqual([12, 13]);
  });

  it("skip a set logged out of order", () => {
    expect(ids(nextSetsToLog(sets, new Set([12])))).toEqual([11, 13]);
  });

  it("are fewer near the end, and none when every set is logged", () => {
    expect(ids(nextSetsToLog(sets, new Set([11, 12])))).toEqual([13]);
    expect(nextSetsToLog(sets, new Set([11, 12, 13]))).toEqual([]);
  });
});

describe("every set of the workout logged", () => {
  const workout = [ex(1, [11, 12]), ex(2, [21])];

  it("is true only once the last set is logged", () => {
    expect(allSetsLogged(workout, new Set([11, 12]))).toBe(false);
    expect(allSetsLogged(workout, new Set([11, 12, 21]))).toBe(true);
  });

  it("ignores an exercise with no sets", () => {
    expect(allSetsLogged([...workout, ex(3, [])], new Set([11, 12, 21]))).toBe(true);
  });

  it("is false for a workout with no sets", () => {
    expect(allSetsLogged([], new Set())).toBe(false);
    expect(allSetsLogged([ex(1, [])], new Set())).toBe(false);
  });
});

describe("Back to the workout list, to load early", () => {
  it("is where Back goes, with its query, when that is the list", () => {
    expect(backToWorkoutList("/programs/3/workout", "/programs/3/workout")).toEqual(["/programs/3/workout"]);
    expect(backToWorkoutList("/programs/3/workout?planned=5", "/programs/3/workout")).toEqual(["/programs/3/workout?planned=5"]);
  });

  it("is none when Back goes elsewhere", () => {
    expect(backToWorkoutList("/history/4", "/programs/3/workout")).toEqual([]);
    expect(backToWorkoutList("/programs/3/workout/finish", "/programs/3/workout")).toEqual([]);
  });
});
