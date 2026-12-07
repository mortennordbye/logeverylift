/**
 * Local demo accounts for the coach chat (docs/plans/coach-chat-and-swap.md, B3).
 *
 *   chat-owner@demo.local   admin: a long-named ride today, an easy run tomorrow, a ride
 *                           the day after, no chat yet
 *   chat-cap@demo.local     admin: 50 messages sent today, so the daily cap is reached
 *   chat-plain@demo.local   a normal user: no chat
 *
 * The chat answers only with the fake model (scripts/e2e-fake-model.mjs) behind
 * COACH_CHAT_BASE_URL; see scripts/journeys/chat.journeys.ts. Dates are
 * relative to the run day. Each run deletes the demo accounts (and with them
 * all their data) and makes them again. No other account is touched.
 *
 * Local databases only:
 *   npx tsx scripts/seed-chat-demo.ts
 */

import { inArray } from "drizzle-orm";

const DEMO_PASSWORD = "chat-demo-password";
const OWNER = "chat-owner@demo.local";
const CAP = "chat-cap@demo.local";
const PLAIN = "chat-plain@demo.local";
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

  const emails = [OWNER, CAP, PLAIN];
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

  {
    const { id, today } = await makeUser(OWNER, "Chat Owner", "admin");
    const cycleId = await block(id, today);
    await session(id, cycleId, today, await stepProgram(id, "bike", "Endurance ride with tempo blocks and cadence drills", 5400));
    await session(id, cycleId, addDaysStr(today, 1), await stepProgram(id, "run", "Easy run", 2400));
    await session(id, cycleId, addDaysStr(today, 2), await stepProgram(id, "bike", "Tempo ride", 3600));
  }
  {
    const { id, today } = await makeUser(CAP, "Chat Cap", "admin");
    const cycleId = await block(id, today);
    await session(id, cycleId, today, await stepProgram(id, "run", "Easy run", 2400));
    const [chat] = await db.insert(s.coachChats).values({ userId: id }).returning();
    await db.insert(s.coachChatTurns).values(Array.from({ length: 50 }, (_, i) => ({ chatId: chat.id, userId: id, role: "user" as const, text: `Message ${i + 1}` })));
  }
  await makeUser(PLAIN, "Chat Plain", "user");
  console.log(`Seeded ${emails.join(", ")} (password ${DEMO_PASSWORD})`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
