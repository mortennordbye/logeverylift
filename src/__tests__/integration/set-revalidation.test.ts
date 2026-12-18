import { db } from "@/db";
import { exercisePrs } from "@/db/schema";
import { logWorkoutSet, unlogWorkoutSet, updateWorkoutSetNotes } from "@/lib/actions/workout-sets";
import { refresh, revalidatePath } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createExercise, createProgram, createSession, createUser } from "./factories";
import { asUser } from "./setup";

/**
 * Which set writes keep the router's prefetches (refresh) and which drop them
 * (revalidatePath). A revalidation in a Server Action makes the router drop
 * every page it prefetched; refresh() keeps them. Keeping them is right only
 * when no prefetched page reads what the write changed (keepsPrefetches in
 * src/lib/actions/workout-sets.ts): a strength set of an open workout that
 * changed no record.
 */

let userId: string;
let exerciseId: number;
let programId: number;
let setIds: number[];
let sessionId: number;

beforeEach(async () => {
  userId = (await createUser()).id;
  asUser(userId);
  exerciseId = (await createExercise({ name: "Bench Press" })).id;
  const { program, slots } = await createProgram(userId, [{ exerciseId, sets: [{ weightKg: "80" }, { weightKg: "80" }] }]);
  programId = program.id;
  setIds = slots[0].setIds;
  sessionId = (await createSession(userId, programId)).id;
});

function logPayload(position: number, weightKg: number, extra: object = {}) {
  return {
    sessionId,
    exerciseId,
    setNumber: position,
    programSetId: setIds[position - 1],
    targetReps: 8,
    actualReps: 8,
    weightKg,
    restTimeSeconds: 90,
    isCompleted: true,
    isFailed: false,
    wasEasy: false,
    ...extra,
  };
}

/** Records nothing at 80 kg x 8 can beat. */
async function holdRecords() {
  await db.insert(exercisePrs).values([
    { userId, exerciseId, prType: "weight", value: "500" },
    { userId, exerciseId, prType: "reps_at_weight", value: "50", weightKg: "80" },
  ]);
}

/** What the write did to the router: "refresh", "revalidate" or "both". */
async function after(write: () => Promise<{ success: boolean }>) {
  vi.mocked(refresh).mockClear();
  vi.mocked(revalidatePath).mockClear();
  expect((await write()).success).toBe(true);
  const refreshed = vi.mocked(refresh).mock.calls.length > 0;
  const revalidated = vi.mocked(revalidatePath).mock.calls.length > 0;
  return refreshed && revalidated ? "both" : refreshed ? "refresh" : revalidated ? "revalidate" : "none";
}

describe("a strength set of an open workout", () => {
  it("keeps the prefetches when it changes no record", async () => {
    await holdRecords();
    expect(await after(() => logWorkoutSet(logPayload(1, 80)))).toBe("refresh");
    expect(await after(() => updateWorkoutSetNotes({ sessionId, exerciseId, setNumber: 1, programSetId: setIds[0], notes: "felt good" }))).toBe("refresh");
    expect(await after(() => unlogWorkoutSet({ sessionId, exerciseId, setNumber: 1, programSetId: setIds[0] }))).toBe("refresh");
  });

  it("revalidates when it sets a record", async () => {
    // The first set of an exercise is its first record.
    expect(await after(() => logWorkoutSet(logPayload(1, 80)))).toBe("revalidate");
  });

  it("keeps them for a later set that beats nothing, and revalidates for one that does", async () => {
    await logWorkoutSet(logPayload(1, 80));
    expect(await after(() => logWorkoutSet(logPayload(2, 80)))).toBe("refresh");
    expect(await after(() => logWorkoutSet(logPayload(2, 85)))).toBe("revalidate");
  });

  it("revalidates when an un-log or a re-log takes a record away", async () => {
    await logWorkoutSet(logPayload(1, 80));
    // Set 1 holds the records; a re-log with fewer reps rolls them back.
    expect(await after(() => logWorkoutSet(logPayload(1, 80, { actualReps: 6 })))).toBe("revalidate");
    expect(await after(() => unlogWorkoutSet({ sessionId, exerciseId, setNumber: 1, programSetId: setIds[0] }))).toBe("revalidate");
  });
});

describe("other set writes revalidate", () => {
  it("a set of a finished workout", async () => {
    await holdRecords();
    sessionId = (await createSession(userId, programId, { isCompleted: true, endTime: new Date() })).id;
    expect(await after(() => logWorkoutSet(logPayload(1, 80)))).toBe("revalidate");
    expect(await after(() => updateWorkoutSetNotes({ sessionId, exerciseId, setNumber: 1, programSetId: setIds[0], notes: "late" }))).toBe("revalidate");
    expect(await after(() => unlogWorkoutSet({ sessionId, exerciseId, setNumber: 1, programSetId: setIds[0] }))).toBe("revalidate");
  });

  it("a set of a run", async () => {
    exerciseId = (await createExercise({ name: "Easy run", discipline: "run" })).id;
    const { program, slots } = await createProgram(userId, [{ exerciseId, sets: [{ distanceMeters: 1000 }] }]);
    programId = program.id;
    setIds = slots[0].setIds;
    sessionId = (await createSession(userId, programId)).id;
    // Under a distance record, so it sets none.
    await db.insert(exercisePrs).values({ userId, exerciseId, prType: "distance", value: "50000" });
    const run = { ...logPayload(1, 0), actualReps: 0, targetReps: undefined, distanceMeters: 500, durationSeconds: 200 };
    expect(await after(() => logWorkoutSet(run))).toBe("revalidate");
    expect(await after(() => updateWorkoutSetNotes({ sessionId, exerciseId, setNumber: 1, programSetId: setIds[0], notes: "windy" }))).toBe("revalidate");
    expect(await after(() => unlogWorkoutSet({ sessionId, exerciseId, setNumber: 1, programSetId: setIds[0] }))).toBe("revalidate");
  });
});
