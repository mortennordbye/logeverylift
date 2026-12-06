/**
 * Local demo accounts for "Did another sport" (docs/plans/coach-chat-and-swap.md, A1).
 *
 *   swap-owner@demo.local   admin with Garmin: today's brick (bike 2 h, then run 20 min),
 *                           a Garmin run at 07:42 and a swim at 18:30 today, and yesterday's
 *                           ride with no answer
 *   swap-plain@demo.local   endurance on, no Garmin: today's ride, and yesterday's ride with
 *                           no answer
 *
 * Garmin shows only with GARMIN_KEY_ENCRYPTION_KEY set on the server. Dates are
 * relative to the run day. Each run deletes the demo accounts (and with them
 * all their data) and makes them again. No other account is touched.
 *
 * Local databases only:
 *   npx tsx scripts/seed-swap-demo.ts
 */

import { inArray } from "drizzle-orm";

const DEMO_PASSWORD = "swap-demo-password";
const OWNER = "swap-owner@demo.local";
const PLAIN = "swap-plain@demo.local";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "postgres"]);
const DEMO_TZ = "Europe/Oslo";

function assertLocal() {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to run with NODE_ENV=production");
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error("DATABASE_URL is not set");
  const host = new URL(raw).hostname;
  if (!LOCAL_HOSTS.has(host)) throw new Error(`Refusing to run against database host "${host}": local hosts only`);
}

// Checked before the app modules load: src/db opens its pool on import.
assertLocal();

async function main() {
  const { auth } = await import("../src/lib/auth");
  const { db } = await import("../src/db");
  const s = await import("../src/db/schema");
  const { LEGAL_VERSION } = await import("../src/lib/constants/legal");
  const { userToday } = await import("../src/lib/user-settings");
  const { toDateStr } = await import("../src/lib/utils/cycle-position");
  const { addDaysStr } = await import("../src/lib/utils/seasons");
  const { workoutToRows } = await import("../src/lib/utils/program-steps");
  const { parseWorkout } = await import("../src/lib/utils/workout-steps");
  const { and, asc, eq, isNull } = await import("drizzle-orm");

  const emails = [OWNER, PLAIN];
  const old = await db.select({ id: s.users.id }).from(s.users).where(inArray(s.users.email, emails));
  if (old.length) {
    const ids = old.map((u) => u.id);
    // Plan revisions have no FK to the user's plans; the rest cascades from the user.
    await db.delete(s.planRevisions).where(inArray(s.planRevisions.userId, ids));
    await db.delete(s.users).where(inArray(s.users.id, ids));
    console.log(`Deleted ${old.length} old demo account(s)`);
  }

  async function makeUser(email: string, name: string, role: "admin" | "user"): Promise<{ id: string; today: string }> {
    const res = await auth.api.createUser({ body: { name, email, password: DEMO_PASSWORD } });
    const id = res.user.id;
    await db
      .update(s.users)
      .set({
        role,
        enduranceEnabled: true,
        tutorialDismissedAt: new Date(),
        termsVersion: LEGAL_VERSION,
        policySeenVersion: LEGAL_VERSION,
        termsAcceptedAt: new Date(),
        healthConsentAt: new Date(),
        timeZone: DEMO_TZ,
        experienceLevel: "intermediate",
      })
      .where(eq(s.users.id, id));
    return { id, today: toDateStr(await userToday(id)) };
  }

  /** A program of one built-in exercise whose sets are the steps (as e2e/fixtures/step-program.ts). */
  async function stepProgram(userId: string, sport: "bike" | "run", name: string, seconds: number) {
    const parsed = parseWorkout({ v: 2, sport, name, steps: [{ type: "work", end: { type: "time", seconds } }] });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    const [ex] = await db.select({ id: s.exercises.id }).from(s.exercises).where(and(eq(s.exercises.discipline, sport), isNull(s.exercises.userId))).orderBy(asc(s.exercises.id)).limit(1);
    const [program] = await db.insert(s.programs).values({ userId, name }).returning();
    const [pe] = await db.insert(s.programExercises).values({ programId: program.id, exerciseId: ex.id, orderIndex: 0, progressionAdvance: "manual" }).returning();
    await db.insert(s.programSets).values(workoutToRows(parsed.workout).map((r) => ({ ...r, programExerciseId: pe.id, restTimeSeconds: 0 })));
    return program.id;
  }

  async function block(userId: string, today: string) {
    const [cycle] = await db
      .insert(s.trainingCycles)
      .values({ userId, name: "Base 2", durationWeeks: 6, status: "active", startDate: addDaysStr(today, -14), sessionsGeneratedAt: new Date() })
      .returning();
    return cycle.id;
  }

  async function session(userId: string, cycleId: number, date: string, programId: number, position = 1, brickParentId: number | null = null) {
    const [row] = await db.insert(s.plannedSessions).values({ userId, cycleId, date, programId, position, brickParentId }).returning();
    return row.id;
  }

  let garminSeq = 9_100_000;
  async function activity(userId: string, day: string, at: string, type: string, minutes: number, meters: number) {
    await db.insert(s.garminActivities).values({
      userId,
      garminActivityId: ++garminSeq,
      startTimeLocal: new Date(`${day}T${at}:00Z`),
      activityType: type,
      data: { duration: minutes * 60, distance: meters, activityName: type === "running" ? "Oslo Running" : "Pool Swim" },
    });
  }

  {
    const { id, today } = await makeUser(OWNER, "Swap Owner", "admin");
    const cycleId = await block(id, today);
    const bike = await stepProgram(id, "bike", "Brick bike", 7200);
    const run = await stepProgram(id, "run", "Brick run", 1200);
    const parent = await session(id, cycleId, today, bike, 1);
    await session(id, cycleId, today, run, 2, parent);
    await session(id, cycleId, addDaysStr(today, -1), await stepProgram(id, "bike", "Endurance ride", 3600));
    await activity(id, today, "07:42", "running", 58, 10400);
    await activity(id, today, "18:30", "lap_swimming", 31, 1200);
  }
  {
    const { id, today } = await makeUser(PLAIN, "Swap Plain", "user");
    const cycleId = await block(id, today);
    await session(id, cycleId, today, await stepProgram(id, "bike", "Tempo ride", 3600));
    await session(id, cycleId, addDaysStr(today, -1), await stepProgram(id, "bike", "Endurance ride", 3600));
  }
  console.log(`Seeded ${emails.join(", ")} (password ${DEMO_PASSWORD})`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
