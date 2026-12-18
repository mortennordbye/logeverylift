import { db } from "@/db";
import { plannedSessions, trainingCycleSlots, trainingCycles, workoutSessions, workoutSets } from "@/db/schema";
import { updatePlannedSession } from "@/lib/actions/planned-sessions";
import { getActiveCycleForUser, syncActiveCyclePeriodization } from "@/lib/actions/training-cycles";
import { sessionCompliance } from "@/lib/session-compliance";
import CycleDetailPage from "@/app/cycles/[id]/page";
import { CycleWeek } from "@/components/features/CycleSessionsClient";
import { and, eq } from "drizzle-orm";
import { isValidElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExercise, createProgram, createUser } from "./factories";
import { asUser } from "./setup";

/**
 * The reads the slow screens now run together (round 3 of the speed work):
 * what each still returns where a read moved, was merged or now waits on
 * another only when it must. The clock is fixed at Thu 2026-11-19 12:00 UTC;
 * the zone is UTC.
 */

const TODAY = "2026-11-19";
let me: string;
let lift: number;

function propsOf<P>(tree: ReactNode, type: unknown): P | null {
  if (Array.isArray(tree)) {
    for (const t of tree) {
      const found = propsOf<P>(t, type);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(tree)) return null;
  if (tree.type === type) return tree.props as P;
  return propsOf<P>((tree.props as { children?: ReactNode }).children, type);
}

const week = async (id: number) =>
  propsOf<Parameters<typeof CycleWeek>[0]>(await CycleDetailPage({ params: Promise.resolve({ id: String(id) }) }), CycleWeek)!;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`));
  me = (await createUser({ timeZone: "UTC" })).id;
  asUser(me);
  lift = (await createProgram(me, [{ exerciseId: (await createExercise({ name: "Squat" })).id, sets: [{}] }])).program.id;
});

afterEach(() => vi.useRealTimers());

async function weekdayCycle(values: Partial<typeof trainingCycles.$inferInsert>, programId = lift, dayOfWeek = 1) {
  const [c] = await db
    .insert(trainingCycles)
    .values({ userId: me, name: "Block", durationWeeks: 4, ...values })
    .returning();
  await db.insert(trainingCycleSlots).values({ trainingCycleId: c.id, dayOfWeek, programId });
  return c.id;
}

describe("the active cycle read", () => {
  it("starts a due draft, completing the running block, in the read the home and the cycle page make", async () => {
    const old = await weekdayCycle({ status: "active", startDate: "2026-10-26" });
    const due = await weekdayCycle({ name: "Next", scheduledStartDate: TODAY });
    const result = await getActiveCycleForUser();
    expect(result.success && result.data?.cycle.id).toBe(due);
    const statuses = await db.select({ id: trainingCycles.id, status: trainingCycles.status, startDate: trainingCycles.startDate }).from(trainingCycles);
    expect(statuses.sort((a, b) => a.id - b.id)).toEqual([
      { id: old, status: "completed", startDate: "2026-10-26" },
      { id: due, status: "active", startDate: TODAY },
    ]);
  });

  it("leaves a draft scheduled later alone and reads the running block", async () => {
    const running = await weekdayCycle({ status: "active", startDate: "2026-11-16" });
    const later = await weekdayCycle({ name: "Later", scheduledStartDate: "2026-11-30" });
    const result = await getActiveCycleForUser();
    expect(result.success && result.data?.cycle.id).toBe(running);
    const [draft] = await db.select({ status: trainingCycles.status }).from(trainingCycles).where(eq(trainingCycles.id, later));
    expect(draft.status).toBe("draft");
  });

  it("the program page's sync starts a due draft too, then syncs its week", async () => {
    const old = await weekdayCycle({ status: "active", startDate: "2026-10-26" });
    const due = await weekdayCycle({ name: "Next", scheduledStartDate: TODAY });
    expect((await syncActiveCyclePeriodization()).success).toBe(true);
    const rows = await db.select({ id: trainingCycles.id, status: trainingCycles.status, week: trainingCycles.lastSyncedWeek }).from(trainingCycles);
    expect(rows.sort((a, b) => a.id - b.id)).toEqual([
      { id: old, status: "completed", week: null },
      { id: due, status: "active", week: 1 },
    ]);
  });

  it("the program page's sync with nothing due syncs the running block's week", async () => {
    const running = await weekdayCycle({ status: "active", startDate: "2026-11-09" });
    expect((await syncActiveCyclePeriodization()).success).toBe(true);
    const [row] = await db.select({ week: trainingCycles.lastSyncedWeek }).from(trainingCycles).where(eq(trainingCycles.id, running));
    expect(row.week).toBe(2);
  });
});

describe("the cycle page", () => {
  it("an endurance draft with no dated sessions yet: compliance reads them after the planned read makes them", async () => {
    me = (await createUser({ timeZone: "UTC", enduranceEnabled: true })).id;
    asUser(me);
    const runEx = await createExercise({ name: `Run ${Math.random()}`, category: "cardio", discipline: "run" });
    // 90 min: the week's long run is key.
    const longRun = (await createProgram(me, [{ exerciseId: runEx.id, sets: [{ durationSeconds: 5400, targetReps: null, weightKg: null }] }])).program.id;
    const id = await weekdayCycle({ scheduledStartDate: "2026-11-23" }, longRun, 2);
    const sessions = (await week(id)).sessions;
    expect(sessions.map((s) => [s.date, s.key])).toEqual([
      ["2026-11-24", true],
      ["2026-12-01", true],
      ["2026-12-08", true],
      ["2026-12-15", true],
    ]);
  });

  it("a session changed to a program outside the template shows that program's exercises", async () => {
    const id = await weekdayCycle({ status: "active", startDate: "2026-11-16" });
    await week(id); // the first read makes the dated sessions
    const row = await createProgram(me, [{ exerciseId: (await createExercise({ name: "Row" })).id, sets: [{}] }]);
    const [mon] = await db.select().from(plannedSessions).where(and(eq(plannedSessions.cycleId, id), eq(plannedSessions.date, "2026-11-23")));
    expect((await updatePlannedSession({ op: "change", id: mon.id, programId: row.program.id })).success).toBe(true);
    const sessions = (await week(id)).sessions;
    expect(sessions.map((s) => [s.date, s.exercises])).toEqual([
      ["2026-11-16", "Squat"],
      ["2026-11-23", "Row"],
      ["2026-11-30", "Squat"],
      ["2026-12-07", "Squat"],
    ]);
  });
});

describe("compliance", () => {
  it("a workout linked to a session but logged outside the range still gives the session its amounts", async () => {
    me = (await createUser({ timeZone: "UTC", enduranceEnabled: true })).id;
    asUser(me);
    const runEx = await createExercise({ name: `Run ${Math.random()}`, category: "cardio", discipline: "run" });
    const runProgram = (await createProgram(me, [{ exerciseId: runEx.id, sets: [{ durationSeconds: 1800, targetReps: null, weightKg: null }] }])).program.id;
    const cycleId = await weekdayCycle({ status: "active", startDate: "2026-11-02" }, runProgram, 3);
    const [planned] = await db.insert(plannedSessions).values({ userId: me, cycleId, date: "2026-11-18", programId: runProgram }).returning();
    const [logged] = await db
      .insert(workoutSessions)
      .values({ userId: me, programId: runProgram, date: "2026-11-10", isCompleted: true, plannedSessionId: planned.id })
      .returning();
    await db.insert(workoutSets).values([
      { sessionId: logged.id, exerciseId: runEx.id, setNumber: 1, actualReps: 0, weightKg: "0", restTimeSeconds: 0, durationSeconds: 1200, distanceMeters: 3000 },
      { sessionId: logged.id, exerciseId: runEx.id, setNumber: 2, actualReps: 0, weightKg: "0", restTimeSeconds: 0, durationSeconds: 600, distanceMeters: 1500 },
    ]);
    // Another user's workout on the day: never counted.
    const other = (await createUser()).id;
    const [theirs] = await db.insert(workoutSessions).values({ userId: other, programId: runProgram, date: "2026-11-18", isCompleted: true }).returning();
    await db.insert(workoutSets).values({ sessionId: theirs.id, exerciseId: runEx.id, setNumber: 1, actualReps: 0, weightKg: "0", restTimeSeconds: 0, durationSeconds: 999, distanceMeters: 999 });

    const rows = await sessionCompliance(me, "2026-11-16", "2026-11-22", { cycleId });
    expect(rows.map((r) => ({ id: r.id, state: r.state, matchedBy: r.matchedBy, loggedSessionId: r.loggedSessionId, done: r.done }))).toEqual([
      { id: planned.id, state: "done", matchedBy: "link", loggedSessionId: logged.id, done: { durationSeconds: 1800, distanceMeters: 4500 } },
    ]);
  });
});
