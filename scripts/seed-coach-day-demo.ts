/**
 * Local demo accounts for the coach chat's day card (docs/plans/coach-gaps.md, package 4a).
 * Every account is an admin with endurance on. Thresholds are made up.
 *
 *   day-owner@demo.local     an HR-only 65 min run today; three indoor rides this fortnight at
 *                            more watts than the card, so the card shows the ride check; a
 *                            chat with a ride card for today
 *   day-hronly@demo.local    a 65 min run today; a chat with a card for a 40 min easy run, HR only
 *   day-swapped@demo.local   today's run was made a 40 min easy run by the readiness swap; a
 *                            chat with a short ride card
 *   day-done@demo.local      a chat with a ride card for today's run, and then a Garmin run
 *                            this morning, so the session is done
 *   day-nothr@demo.local     a run today and no thresholds
 *   day-brick@demo.local     a ride then a run today, as a brick
 *   day-rotation@demo.local  a rotation cycle: its sessions have no date
 *
 * The cards are made by the chat tool itself (runChatTool) and stored on a turn, as a model
 * turn stores them. Asking "ride" in the chat goes to the fake model (scripts/e2e-fake-model.mjs)
 * behind COACH_CHAT_BASE_URL. Dates are relative to the run day. Each run deletes the demo
 * accounts (and with them all their data) and makes them again. No other account is touched.
 *
 * Local databases only:
 *   npx tsx scripts/seed-coach-day-demo.ts
 */

import { inArray } from "drizzle-orm";

const DEMO_PASSWORD = "day-demo-password";
const NAMES = ["owner", "hronly", "swapped", "done", "nothr", "brick", "rotation"] as const;
const email = (n: string) => `day-${n}@demo.local`;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "postgres"]);
const DEMO_TZ = "Europe/Oslo";
const MIN = 60;

function assertLocal() {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to run with NODE_ENV=production");
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error("DATABASE_URL is not set");
  const host = new URL(raw).hostname;
  if (!LOCAL_HOSTS.has(host)) throw new Error(`Refusing to run against database host "${host}": local hosts only`);
}

// Checked before the app modules load: src/db opens its pool on import.
assertLocal();

const Z2_RUN = {
  v: 2,
  sport: "run",
  name: "Run aerobic",
  steps: [
    { type: "warmup", end: { type: "time", seconds: 10 * MIN }, target: { metric: "hr", anchor: "lthr", zone: 1 } },
    { type: "work", end: { type: "time", seconds: 45 * MIN }, target: { metric: "hr", anchor: "lthr", zone: 2 } },
    { type: "cooldown", end: { type: "time", seconds: 10 * MIN }, target: { metric: "hr", anchor: "lthr", zone: 1 } },
  ],
};
const Z2_RIDE = {
  v: 2,
  sport: "bike",
  name: "Endurance ride",
  steps: [{ type: "work", end: { type: "time", seconds: 60 * MIN }, target: { metric: "power", anchor: "ftp", low: 60, high: 70 }, target2: { metric: "hr", anchor: "lthr", zone: 2 } }],
};
/** What the coach asks for: an easy ride with `work` seconds at 60-72% FTP under an HR zone 2 cap. */
const easyRide = (work: number) => ({
  sport: "bike",
  steps: [
    { type: "warmup", end: { type: "time", seconds: 10 * MIN }, target: { metric: "power", anchor: "ftp", low: 45, high: 54 } },
    { type: "work", end: { type: "time", seconds: work }, target: { metric: "power", anchor: "ftp", low: 60, high: 72 }, target2: { metric: "hr", anchor: "lthr", zone: 2 }, cadence: { low: 80, high: 90 }, note: "Spin easy" },
    { type: "cooldown", end: { type: "time", seconds: 10 * MIN }, target: { metric: "power", anchor: "ftp", low: 40, high: 50 } },
  ],
});
const easyRun = {
  sport: "run",
  steps: [
    { type: "warmup", end: { type: "time", seconds: 5 * MIN }, target: { metric: "hr", anchor: "lthr", zone: 1 } },
    { type: "work", end: { type: "time", seconds: 30 * MIN }, target: { metric: "hr", anchor: "lthr", zone: 2 } },
    { type: "cooldown", end: { type: "time", seconds: 5 * MIN }, target: { metric: "hr", anchor: "lthr", zone: 1 } },
  ],
};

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
  const { easyWorkout } = await import("../src/lib/utils/training-limits");
  const { applySessionOp } = await import("../src/lib/planned-sessions");
  const { runChatTool } = await import("../src/lib/coach/chat-tools");
  const { and, asc, eq, isNull } = await import("drizzle-orm");

  const emails = NAMES.map(email);
  const old = await db.select({ id: s.users.id }).from(s.users).where(inArray(s.users.email, emails));
  if (old.length) {
    const ids = old.map((u) => u.id);
    // Plan revisions have no FK to the user's plans; the rest cascades from the user.
    await db.delete(s.planRevisions).where(inArray(s.planRevisions.userId, ids));
    await db.delete(s.users).where(inArray(s.users.id, ids));
    console.log(`Deleted ${old.length} old demo account(s)`);
  }

  async function makeUser(name: string, label: string): Promise<{ id: string; today: string }> {
    const res = await auth.api.createUser({ body: { name: label, email: email(name), password: DEMO_PASSWORD } });
    const id = res.user.id;
    await db
      .update(s.users)
      .set({
        role: "admin",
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

  async function thresholds(userId: string, today: string) {
    const on = addDaysStr(today, -20);
    await db.insert(s.athleteThresholds).values([
      { userId, kind: "ftp", value: 200, measuredOn: on, source: "test" },
      { userId, kind: "lthr_bike", value: 160, measuredOn: on, source: "test" },
      { userId, kind: "lthr_run", value: 170, measuredOn: on, source: "test" },
      { userId, kind: "max_hr", value: 190, measuredOn: on, source: "manual" },
    ]);
  }

  /** A program of one built-in exercise whose sets are the steps (as e2e/fixtures/step-program.ts). */
  async function stepProgram(userId: string, workout: unknown) {
    const parsed = parseWorkout(workout);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    const w = parsed.workout;
    const [ex] = await db.select({ id: s.exercises.id }).from(s.exercises).where(and(eq(s.exercises.discipline, w.sport), isNull(s.exercises.userId))).orderBy(asc(s.exercises.id)).limit(1);
    const [program] = await db.insert(s.programs).values({ userId, name: w.name }).returning();
    const [pe] = await db.insert(s.programExercises).values({ programId: program.id, exerciseId: ex.id, orderIndex: 0, progressionAdvance: "manual" }).returning();
    await db.insert(s.programSets).values(workoutToRows(w).map((r) => ({ ...r, programExerciseId: pe.id, restTimeSeconds: 0 })));
    return program.id;
  }

  async function block(userId: string, today: string, scheduleType: "day_of_week" | "rotation" = "day_of_week") {
    const [cycle] = await db
      .insert(s.trainingCycles)
      .values({ userId, name: "Base 2", durationWeeks: 6, status: "active", scheduleType, startDate: addDaysStr(today, -14), sessionsGeneratedAt: new Date() })
      .returning();
    return cycle.id;
  }

  /** A dated session from its weekday slot (made on first use), as the cycle generates them. */
  async function session(userId: string, cycleId: number, date: string, programId: number, position = 1, brickParentId: number | null = null) {
    const dayOfWeek = new Date(`${date}T12:00:00Z`).getUTCDay();
    const [found] = await db
      .select({ id: s.trainingCycleSlots.id })
      .from(s.trainingCycleSlots)
      .where(and(eq(s.trainingCycleSlots.trainingCycleId, cycleId), eq(s.trainingCycleSlots.dayOfWeek, dayOfWeek), eq(s.trainingCycleSlots.daySlot, position)));
    const slotId =
      found?.id ??
      (await db.insert(s.trainingCycleSlots).values({ trainingCycleId: cycleId, dayOfWeek, daySlot: position, orderIndex: dayOfWeek * 10 + position, programId }).returning())[0].id;
    const [row] = await db.insert(s.plannedSessions).values({ userId, cycleId, date, programId, position, brickParentId, slotId, templateDate: date }).returning();
    return row.id;
  }

  /** A Garmin activity of one lap at these numbers, at 07:00 UTC on `date`. */
  async function garmin(userId: string, id: number, date: string, typeKey: string, seconds: number, watts: number, hr: number) {
    const start = new Date(`${date}T07:00:00Z`);
    const cycling = typeKey.includes("cycling") || typeKey.includes("biking");
    await db.insert(s.garminActivities).values({
      userId,
      garminActivityId: id,
      startTimeLocal: start,
      activityType: typeKey,
      data: { activityId: id, activityName: cycling ? "Indoor Cycling" : "Running", startTimeGMT: start.toISOString().slice(0, 19).replace("T", " "), duration: seconds, elapsedDuration: seconds, distance: cycling ? 0 : seconds * 2.8 },
      filesFetchedAt: new Date(),
    });
    await db.insert(s.garminActivityStreams).values({
      userId,
      garminActivityId: id,
      parserVersion: 3,
      sport: cycling ? "cycling" : "running",
      subSport: typeKey,
      streams: { t: Array.from({ length: seconds }, (_, i) => i), power: Array(seconds).fill(watts), hr: Array(seconds).fill(hr), cadence: Array(seconds).fill(cycling ? 86 : 82), distance: Array.from({ length: seconds }, (_, i) => (cycling ? 0 : i * 2.8)) },
      laps: [{ startTime: start.toISOString(), totalElapsedTime: seconds, totalTimerTime: seconds }],
      sets: [],
      timeInZone: [],
      session: { startTime: start.toISOString(), totalElapsedTime: seconds },
      lengths: [],
      events: [],
    });
  }

  /** A chat whose answer holds the card the tool makes for `workout`. */
  async function chatWithCard(userId: string, today: string, ask: string, answer: string, sessionId: number, workout: unknown, reason: string) {
    const ctx = { userId, today, proposals: [] as never[] };
    const out = (await runChatTool(ctx, "propose_day_workout", { sessionId, workout, reason })) as Record<string, unknown>;
    if ("error" in out) throw new Error(`card for session ${sessionId} refused: ${JSON.stringify(out)}`);
    const [chat] = await db.insert(s.coachChats).values({ userId }).returning();
    await db.insert(s.coachChatTurns).values({ chatId: chat.id, userId, role: "user", text: ask });
    await db.insert(s.coachChatTurns).values({ chatId: chat.id, userId, role: "assistant", text: answer, toolCalls: [{ name: "get_sessions" }, { name: "get_thresholds" }, { name: "propose_day_workout" }], proposals: ctx.proposals });
  }

  {
    const { id, today } = await makeUser("owner", "Day Owner");
    await thresholds(id, today);
    const cycleId = await block(id, today);
    const ride = await stepProgram(id, Z2_RIDE);
    for (const [i, back] of [3, 5, 8].entries()) {
      await session(id, cycleId, addDaysStr(today, -back), ride);
      await garmin(id, 9100 + i, addDaysStr(today, -back), "indoor_cycling", 60 * MIN, 170, 135);
    }
    const run = await session(id, cycleId, today, await stepProgram(id, Z2_RUN));
    await session(id, cycleId, addDaysStr(today, 2), ride);
    await chatWithCard(id, today, "I forgot my running shoes at work. Can I ride today instead?", "Yes. An easy ride keeps today aerobic. Here it is as a card.", run, easyRide(45 * MIN), "No running shoes today, so ride the same easy hour.");
  }
  {
    const { id, today } = await makeUser("hronly", "Day Hronly");
    await thresholds(id, today);
    const cycleId = await block(id, today);
    const run = await session(id, cycleId, today, await stepProgram(id, { ...Z2_RUN, name: "Long run with a very long name for the narrow screen" }));
    await chatWithCard(id, today, "My calves are tight. Can I run shorter today?", "Yes, keep it short and easy.", run, easyRun, "Tight calves, so a shorter easy run.");
  }
  {
    const { id, today } = await makeUser("swapped", "Day Swapped");
    await thresholds(id, today);
    const cycleId = await block(id, today);
    const run = await session(id, cycleId, today, await stepProgram(id, Z2_RUN));
    await applySessionOp({ userId: id, writer: "apply" }, { op: "day_steps", id: run, workout: easyWorkout("run", 40 * MIN), priority: null });
    await chatWithCard(id, today, "Can I ride instead of the easy run?", "Yes, as short as the easy run.", run, easyRide(20 * MIN), "Ride instead of the easy run.");
  }
  {
    const { id, today } = await makeUser("done", "Day Done");
    await thresholds(id, today);
    const cycleId = await block(id, today);
    const run = await session(id, cycleId, today, await stepProgram(id, Z2_RUN));
    await chatWithCard(id, today, "No shoes. Ride today?", "Yes, here is an easy ride.", run, easyRide(45 * MIN), "No running shoes today.");
    // Then the run is done after all, on the watch.
    await garmin(id, 9200, today, "running", 64 * MIN, 0, 142);
  }
  {
    const { id, today } = await makeUser("nothr", "Day Nothr");
    const cycleId = await block(id, today);
    await session(id, cycleId, today, await stepProgram(id, Z2_RUN));
  }
  {
    const { id, today } = await makeUser("brick", "Day Brick");
    await thresholds(id, today);
    const cycleId = await block(id, today);
    const bike = await session(id, cycleId, today, await stepProgram(id, Z2_RIDE));
    await session(id, cycleId, today, await stepProgram(id, { ...Z2_RUN, name: "Brick run" }), 2, bike);
  }
  {
    const { id, today } = await makeUser("rotation", "Day Rotation");
    await thresholds(id, today);
    const cycleId = await block(id, today, "rotation");
    await db.insert(s.plannedSessions).values({ userId: id, cycleId, rotationPosition: 1, position: 1, programId: await stepProgram(id, Z2_RUN) });
  }
  console.log(`Seeded ${emails.join(", ")} (password ${DEMO_PASSWORD})`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
