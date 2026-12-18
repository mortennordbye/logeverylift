import { db } from "@/db";
import { programExercises } from "@/db/schema";
import { addExerciseToProgram, addExerciseToWorkout } from "@/lib/actions/programs";
import { eq } from "drizzle-orm";
import { refresh, revalidatePath } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createExercise, createProgram, createUser } from "./factories";
import { asUser } from "./setup";

/**
 * Add exercise in a workout saves without revalidating: a revalidation makes
 * the router drop the workout page the screen steps back to, which then shows
 * its skeleton. The workout refreshes once it shows instead (WorkoutSessionClient).
 * The program page's Add keeps revalidating.
 */

let userId: string;
let programId: number;
let exerciseId: number;

beforeEach(async () => {
  userId = (await createUser()).id;
  asUser(userId);
  const bench = (await createExercise({ name: "Bench Press" })).id;
  exerciseId = (await createExercise({ name: "Row" })).id;
  programId = (await createProgram(userId, [{ exerciseId: bench, sets: [{ weightKg: "80" }] }])).program.id;
  vi.mocked(refresh).mockClear();
  vi.mocked(revalidatePath).mockClear();
});

describe("addExerciseToWorkout", () => {
  it("adds the exercise at the end and does not revalidate", async () => {
    const r = await addExerciseToWorkout({ programId, exerciseId });
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data).toMatchObject({ programId, exerciseId, orderIndex: 1 });
    const rows = await db.select().from(programExercises).where(eq(programExercises.programId, programId));
    expect(rows.map((row) => row.exerciseId)).toContain(exerciseId);
    expect(vi.mocked(revalidatePath)).not.toHaveBeenCalled();
    expect(vi.mocked(refresh)).not.toHaveBeenCalled();
  });

  it("refuses another user's program", async () => {
    asUser((await createUser()).id);
    const r = await addExerciseToWorkout({ programId, exerciseId });
    expect(r.success).toBe(false);
    const rows = await db.select().from(programExercises).where(eq(programExercises.programId, programId));
    expect(rows.map((row) => row.exerciseId)).not.toContain(exerciseId);
  });
});

describe("addExerciseToProgram", () => {
  it("still revalidates the program and its workout", async () => {
    expect((await addExerciseToProgram({ programId, exerciseId })).success).toBe(true);
    expect(vi.mocked(revalidatePath).mock.calls.map((c) => c[0])).toEqual([`/programs/${programId}`, `/programs/${programId}/workout`]);
  });
});
