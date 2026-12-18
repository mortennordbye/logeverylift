import { db, pool } from "@/db";
import { garminConnections, plannedSessions, trainingCycleSlots, trainingCycles, users, workoutSessions, workoutSets } from "@/db/schema";
import { LEGAL_VERSION } from "@/lib/constants/legal";
import Home from "@/app/page";
import CycleDetailPage from "@/app/cycles/[id]/page";
import ExerciseDetailPage from "@/app/exercises/[id]/page";
import HistoryPage from "@/app/history/page";
import MetricsPage from "@/app/more/metrics/page";
import ProgramDetailPage from "@/app/programs/[id]/page";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExercise, createProgram, createStepProgram, createUser } from "./factories";
import { asUser } from "./setup";

/**
 * Round trips in a row, per render of the slow screens (round 3 of the speed
 * work). In prod each round trip to Postgres costs the network hop, so a read
 * that waits for another it does not need adds that much to the screen. Here
 * every statement (`pool.query`, and `pool.connect` for a transaction) is held
 * DELAY ms before it goes; a statement that starts while the deepest finished
 * one is level N is level N + 1. The count is the deepest level, the number of
 * round trips a render waits for one after another.
 *
 * React's `cache()` does not dedupe under Vitest, so it is replaced here by one
 * that keeps its values for one render, as a request does in prod. Without it
 * each shared read (the user row) would count again where it is reused.
 *
 * The counts before this change, same data and harness, are in each test. The
 * clock is fixed at Thu 2026-11-05 12:00 UTC and the user's zone is UTC.
 */

const request = vi.hoisted(() => ({ maps: [] as Map<string, unknown>[] }));
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    cache: <A extends unknown[], R>(fn: (...args: A) => R) => {
      const map = new Map<string, R>();
      request.maps.push(map);
      return (...args: A): R => {
        const key = JSON.stringify(args);
        if (!map.has(key)) map.set(key, fn(...args));
        return map.get(key)!;
      };
    },
  };
});

// Garmin on, as in prod: the History page then reads the Garmin states of a Premium user.
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  return { ...actual, env: new Proxy(actual.env, { get: (t, k) => (k === "GARMIN_KEY_ENCRYPTION_KEY" ? "k" : Reflect.get(t, k)) }) };
});

const DELAY = 30;

async function roundTrips(render: () => Promise<unknown>): Promise<number> {
  for (const m of request.maps) m.clear();
  let finished = 0;
  let deepest = 0;
  const hold = <T,>(go: () => Promise<T>): Promise<T> => {
    const level = finished + 1;
    deepest = Math.max(deepest, level);
    return new Promise((r) => setTimeout(r, DELAY))
      .then(go)
      .finally(() => {
        finished = Math.max(finished, level);
      });
  };
  const query = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
  const connect = pool.connect.bind(pool) as (...args: unknown[]) => unknown;
  const q = vi.spyOn(pool, "query").mockImplementation(((...args: unknown[]) => hold(() => query(...args))) as never);
  // pool.query checks out its client with a callback: that one is part of the query, not a round trip of its own.
  const c = vi.spyOn(pool, "connect").mockImplementation(((...args: unknown[]) =>
    typeof args[0] === "function" ? connect(...args) : hold(() => connect() as Promise<unknown>)) as never);
  try {
    await render();
  } finally {
    q.mockRestore();
    c.mockRestore();
  }
  for (const m of request.maps) m.clear();
  return deepest;
}

/** The second render: the first makes the cycle's dated sessions, the steady state is what a returning user sees. */
async function steady(render: () => Promise<unknown>) {
  await roundTrips(render);
  return roundTrips(render);
}

let me: string;
let lift: number;
let liftEx: number;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-05T12:00:00Z"));
  const now = new Date();
  me = (await createUser({ timeZone: "UTC", termsVersion: LEGAL_VERSION, policySeenVersion: LEGAL_VERSION, termsAcceptedAt: now })).id;
  asUser(me);
  liftEx = (await createExercise({ name: "Squat" })).id;
  lift = (await createProgram(me, [{ exerciseId: liftEx, sets: [{}, {}] }])).program.id;
  for (const date of ["2026-10-29", "2026-11-02"]) {
    const [s] = await db
      .insert(workoutSessions)
      .values({ userId: me, programId: lift, date, startTime: new Date(`${date}T10:00:00Z`), endTime: new Date(`${date}T11:00:00Z`), isCompleted: true })
      .returning();
    await db.insert(workoutSets).values([1, 2].map((setNumber) => ({ sessionId: s.id, exerciseId: liftEx, setNumber, actualReps: 5, weightKg: "100", restTimeSeconds: 90 })));
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function weekdayCycle() {
  const [cycle] = await db.insert(trainingCycles).values({ userId: me, name: "Block", durationWeeks: 4, status: "active", startDate: "2026-11-02" }).returning();
  await db.insert(trainingCycleSlots).values([
    { trainingCycleId: cycle.id, dayOfWeek: 1, programId: lift },
    { trainingCycleId: cycle.id, dayOfWeek: 4, programId: lift },
  ]);
  return cycle.id;
}

async function enduranceWeek(cycleId: number) {
  const run = { v: 1, sport: "run", name: "Run", steps: [{ type: "work", end: { type: "time", seconds: 1800 } }] };
  const runEx = (await createExercise({ name: `Run ${Math.random()}`, category: "cardio", discipline: "run" })).id;
  const programId = (await createStepProgram(me, runEx, run)).program.id;
  await db.insert(plannedSessions).values([
    { userId: me, cycleId, date: "2026-11-05", label: "Tempo", programId },
    { userId: me, cycleId, date: "2026-11-04", label: "Easy", programId },
  ]);
}

describe("round trips in a row per render", () => {
  it("home, lifter with a weekday cycle (before: 14)", async () => {
    await weekdayCycle();
    expect(await steady(() => Home())).toBe(8);
  });

  it("home, endurance user with a weekday cycle and a session today (before: 24)", async () => {
    await db.update(users).set({ enduranceEnabled: true });
    await enduranceWeek(await weekdayCycle());
    expect(await steady(() => Home())).toBe(8);
  });

  it("plan cycle page, endurance user (before: 23)", async () => {
    await db.update(users).set({ enduranceEnabled: true });
    const id = await weekdayCycle();
    await enduranceWeek(id);
    expect(await steady(() => CycleDetailPage({ params: Promise.resolve({ id: String(id) }) }))).toBe(9);
  });

  it("program page (before: 4)", async () => {
    await weekdayCycle();
    expect(await steady(() => ProgramDetailPage({ params: Promise.resolve({ id: String(lift) }), searchParams: Promise.resolve({}) }))).toBe(3);
  });

  it("exercise page (before: 2)", async () => {
    expect(await steady(() => ExerciseDetailPage({ params: Promise.resolve({ id: String(liftEx) }) }))).toBe(1);
  });

  // Here the role is read after the workouts; in prod the layout has read the user row already, so it is 2.
  it("history page, Garmin user (before: 4)", async () => {
    await db.update(users).set({ role: "admin" });
    asUser(me, "admin");
    await db.insert(garminConnections).values({ userId: me, encryptedKey: "v1.x.y.z" });
    expect(await steady(() => HistoryPage())).toBe(3);
  });

  it("progress page (before: 3)", async () => {
    expect(await steady(() => MetricsPage())).toBe(2);
  });
});
