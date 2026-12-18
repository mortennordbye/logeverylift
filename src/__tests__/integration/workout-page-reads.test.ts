import { db, pool } from "@/db";
import { programExercises, trainingCycleSlots, trainingCycles, users, workoutSets } from "@/db/schema";
import { getActiveCycleForUser } from "@/lib/actions/training-cycles";
import { getWorkoutInsight } from "@/lib/actions/workout-sets";
import { progressiveSuggestionsFor } from "@/lib/progressive-suggestions";
import WorkoutSessionPage from "@/app/programs/[id]/workout/page";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExercise, createProgram, createSession, createStepProgram, createUser } from "./factories";
import { asUser } from "./setup";

/**
 * The reads behind the workout page (`/programs/[id]/workout`): the insight's
 * cycle week, the progression suggestions, and how many statements one render
 * sends. The insight reads the cycle week itself instead of running the whole
 * `getActiveCycleForUser`, which the page does not need, so its cycle fields
 * must stay what that function gives.
 *
 * The clock is fixed at Thu 2026-11-12 12:00 UTC and the user's zone is UTC.
 */

let me: string;
let programId: number;
let slotId: number;
let setIds: number[];
let exerciseId: number;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-12T12:00:00Z"));
  me = (await createUser({ timeZone: "UTC" })).id;
  asUser(me);
  exerciseId = (await createExercise({ name: "Bench Press" })).id;
  const { program, slots } = await createProgram(me, [{ exerciseId, sets: [{}, {}, {}] }]);
  programId = program.id;
  slotId = slots[0].programExerciseId;
  setIds = slots[0].setIds;
  await db
    .update(programExercises)
    .set({ progressionAdvance: "load", overloadIncrementKg: "2.50" })
    .where(eq(programExercises.id, slotId));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function cycle(values: { startDate: string; durationWeeks: number; scheduleType?: "day_of_week" | "rotation" }) {
  const [row] = await db
    .insert(trainingCycles)
    .values({ userId: me, name: "Block", status: "active", ...values })
    .returning();
  await db.insert(trainingCycleSlots).values({ trainingCycleId: row.id, dayOfWeek: 4, orderIndex: 1, programId });
  return row.id;
}

/** Two cleared sessions of 3x8 at 80 kg, so every set progresses to 82.5. */
async function clearedHistory() {
  for (const date of ["2026-11-08", "2026-11-10"]) {
    const session = await createSession(me, programId, {
      date,
      startTime: new Date(`${date}T10:00:00Z`),
      isCompleted: true,
      feeling: "Good",
    });
    await db.insert(workoutSets).values(
      setIds.map((programSetId, i) => ({
        sessionId: session.id,
        exerciseId,
        programExerciseId: slotId,
        programSetId,
        setNumber: i + 1,
        setType: "working",
        prescribedWorkingSets: 3,
        targetReps: 8,
        actualReps: 8,
        weightKg: "80",
        restTimeSeconds: 90,
        isCompleted: true,
      })),
    );
  }
}

const cycleFields = (i: { cycleWeek?: number; cycleTotalWeeks?: number }) => ({
  cycleWeek: i.cycleWeek,
  cycleTotalWeeks: i.cycleTotalWeeks,
});

describe("getWorkoutInsight reads the cycle week the active cycle shows", () => {
  it("a weekday cycle in its second week", async () => {
    await cycle({ startDate: "2026-11-02", durationWeeks: 4 });
    const insight = await getWorkoutInsight(programId);
    expect(cycleFields(insight)).toEqual({ cycleWeek: 2, cycleTotalWeeks: 4 });
    expect(cycleFields(await getWorkoutInsight(programId, await getActiveCycleForUser()))).toEqual(cycleFields(insight));
  });

  it("a rotation cycle in its last week", async () => {
    await cycle({ startDate: "2026-10-20", durationWeeks: 4, scheduleType: "rotation" });
    const insight = await getWorkoutInsight(programId);
    expect(cycleFields(insight)).toEqual({ cycleWeek: 4, cycleTotalWeeks: 4 });
    expect(cycleFields(await getWorkoutInsight(programId, await getActiveCycleForUser()))).toEqual(cycleFields(insight));
  });

  it("no active cycle", async () => {
    const insight = await getWorkoutInsight(programId);
    expect(cycleFields(insight)).toEqual({ cycleWeek: undefined, cycleTotalWeeks: undefined });
  });

  it("a cycle that is over shows no week", async () => {
    await cycle({ startDate: "2026-09-01", durationWeeks: 4 });
    const insight = await getWorkoutInsight(programId);
    expect(cycleFields(insight)).toEqual({ cycleWeek: undefined, cycleTotalWeeks: undefined });
    expect(cycleFields(await getWorkoutInsight(programId, await getActiveCycleForUser()))).toEqual(cycleFields(insight));
  });

  it("the progression pills come from the suggestions", async () => {
    await clearedHistory();
    const insight = await getWorkoutInsight(programId);
    expect(insight.sessionCount).toBe(2);
    expect(insight.exerciseInsights).toEqual([{ exerciseName: "Bench Press", status: "progressing", sessionsUntilDeload: undefined }]);
  });
});

describe("progressiveSuggestionsFor", () => {
  it("suggests the next load for the owner", async () => {
    await clearedHistory();
    const byId = await progressiveSuggestionsFor(me, programId);
    expect(Object.keys(byId).map(Number).sort()).toEqual([...setIds].sort());
    for (const id of setIds) {
      expect(byId[id]).toMatchObject({ reason: "progressed", suggestedWeightKg: 82.5, exerciseName: "Bench Press" });
    }
  });

  it("returns nothing for a program of another user, even with the caller's own sessions on it", async () => {
    await clearedHistory();
    const other = (await createUser()).id;
    expect(await progressiveSuggestionsFor(other, programId)).toEqual({});
    // The sessions are the owner's, so the other user's history is empty too;
    // give them sessions on the program to prove the ownership gate decides.
    await createSession(other, programId, { isCompleted: true, date: "2026-11-11" });
    expect(await progressiveSuggestionsFor(other, programId)).toEqual({});
  });

  it("returns nothing for a program with no sets", async () => {
    const empty = (await createProgram(me, [])).program.id;
    expect(await progressiveSuggestionsFor(me, empty)).toEqual({});
  });
});

/**
 * Statements one render of the workout page sends (pool.query and pool.connect),
 * counted as home-queries.test.ts counts them. Under Vitest React's cache() does
 * not dedupe, so these are for comparison, not the production number. Before
 * the insight read its own cycle week and the suggestions ran their reads
 * together, the counts were 62, 42 and 54. Then 46, 40 and 52, before the
 * weekly sync's active cycle read also took a due draft (`activeOrDueCycle`
 * in src/lib/plan-revisions.ts) and a cycle with its dated sessions stopped
 * checking for them.
 */
async function countPage(id = programId): Promise<number> {
  const query = vi.spyOn(pool, "query");
  const connect = vi.spyOn(pool, "connect");
  await WorkoutSessionPage({ params: Promise.resolve({ id: String(id) }), searchParams: Promise.resolve({}) });
  const n = query.mock.calls.length + connect.mock.calls.length;
  query.mockRestore();
  connect.mockRestore();
  return n;
}

describe("statements per workout page render", () => {
  it("lifter with a weekday cycle", async () => {
    await cycle({ startDate: "2026-11-02", durationWeeks: 4 });
    await clearedHistory();
    await countPage();
    expect(await countPage()).toBe(42);
  });

  it("lifter with no cycle", async () => {
    await clearedHistory();
    expect(await countPage()).toBe(38);
  });

  it("endurance user on a run program", async () => {
    await db.update(users).set({ enduranceEnabled: true }).where(eq(users.id, me));
    const runEx = (await createExercise({ name: "Run", category: "cardio", discipline: "run" })).id;
    const run = { v: 1, sport: "run", name: "Run", steps: [{ type: "work", end: { type: "time", seconds: 1800 } }] };
    const runProgram = (await createStepProgram(me, runEx, run)).program.id;
    expect(await countPage(runProgram)).toBe(50);
  });
});
