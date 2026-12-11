/**
 * Local demo accounts for the coach chat's threshold card (docs/plans/coach-gaps.md, package 4b).
 * Every account is an admin with endurance on. All values are made up.
 *
 *   thr-garmin@demo.local   FTP from a Garmin estimate, two programs on FTP, two Garmin rides;
 *                           a chat with a card for a higher FTP
 *   thr-manual@demo.local   a run threshold HR the user typed in, a done planned run and a
 *                           Garmin run; a chat with a card for a higher run threshold HR
 *   thr-none@demo.local     no bike threshold HR yet, one program on it, two Garmin rides; a chat
 *                           with a card for a first value
 *   thr-changed@demo.local  a card for FTP, and then a typed FTP after it, so Apply is refused
 *
 * The cards are made by the chat tool itself (runChatTool) and stored on a turn, as a model turn
 * stores them. Dates are relative to the run day. Each run deletes the demo accounts (and with
 * them all their data) and makes them again. No other account is touched.
 *
 * Local databases only:
 *   npx tsx scripts/seed-coach-threshold-demo.ts
 */

import { inArray } from "drizzle-orm";

const DEMO_PASSWORD = "thr-demo-password";
const NAMES = ["garmin", "manual", "none", "changed"] as const;
const email = (n: string) => `thr-${n}@demo.local`;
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

const work = (target: Record<string, unknown>, minutes = 60) => ({ type: "work", end: { type: "time", seconds: minutes * MIN }, target });
const Z2_RIDE = { v: 2, sport: "bike", name: "Endurance ride", steps: [work({ metric: "power", anchor: "ftp", low: 60, high: 70 })] };
const TEMPO = { v: 2, sport: "bike", name: "Tempo ride", steps: [work({ metric: "power", anchor: "ftp", zone: 3 }, 40)] };
const HR_RIDE = { v: 2, sport: "bike", name: "Easy spin by heart rate", steps: [work({ metric: "hr", anchor: "lthr", zone: 2 })] };
const Z2_RUN = { v: 2, sport: "run", name: "Run aerobic", steps: [work({ metric: "hr", anchor: "lthr", zone: 2 }, 50)] };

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
  const { runChatTool } = await import("../src/lib/coach/chat-tools");
  const { and, asc, eq, ilike, isNull } = await import("drizzle-orm");
  const { planWrite } = await import("../src/lib/plan-revisions");
  const { assistantContext } = await import("../src/lib/mcp/revisions");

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

  /**
   * A Garmin activity at 07:00 UTC on `date` with its computed metrics (best efforts, NP, HR), and
   * with `streams` the per-second file the step check reads.
   */
  async function garmin(userId: string, id: number, date: string, o: { type: string; seconds: number; hr: number; best20?: number; np?: number; hr30?: number; watts?: number; streams?: boolean }) {
    const start = new Date(`${date}T07:00:00Z`);
    const ride = !o.type.includes("running");
    await db.insert(s.garminActivities).values({
      userId,
      garminActivityId: id,
      startTimeLocal: start,
      activityType: o.type,
      data: { activityId: id, activityName: ride ? "Cycling" : "Running", startTimeGMT: start.toISOString().slice(0, 19).replace("T", " "), duration: o.seconds, elapsedDuration: o.seconds, distance: ride ? 0 : o.seconds * 2.8, averageHR: o.hr },
      filesFetchedAt: new Date(),
    });
    await db.insert(s.garminActivityMetrics).values({
      userId,
      garminActivityId: id,
      modelVersion: 5,
      sport: ride ? "bike" : "run",
      day: date,
      load: 60,
      loadMethod: ride ? "power" : "hr",
      metrics: { durationS: o.seconds, avgHr: o.hr, np: o.np ?? null, indoor: o.type.includes("indoor"), efforts: { power: o.best20 ? { 1200: o.best20 } : {}, speed: {}, distance: {}, vo2: null, hr30: o.hr30 ?? null, dynamics: [] } },
    });
    if (!o.streams) return;
    const n = o.seconds;
    await db.insert(s.garminActivityStreams).values({
      userId,
      garminActivityId: id,
      parserVersion: 3,
      sport: ride ? "cycling" : "running",
      subSport: o.type,
      streams: { t: Array.from({ length: n }, (_, i) => i), power: Array(n).fill(o.watts ?? 0), hr: Array(n).fill(o.hr), cadence: Array(n).fill(ride ? 86 : 82), distance: Array.from({ length: n }, (_, i) => (ride ? 0 : i * 2.8)) },
      laps: [{ startTime: start.toISOString(), totalElapsedTime: n, totalTimerTime: n }],
      sets: [],
      timeInZone: [],
      session: { startTime: start.toISOString(), totalElapsedTime: n },
      lengths: [],
      events: [],
    });
  }

  /** A weekday cycle with one dated session on `date`, as the cycle generates them. */
  async function plannedOn(userId: string, today: string, date: string, programId: number, label: string) {
    const [cycle] = await db
      .insert(s.trainingCycles)
      .values({ userId, name: "Base 2", durationWeeks: 6, status: "active", scheduleType: "day_of_week", startDate: addDaysStr(today, -14), sessionsGeneratedAt: new Date() })
      .returning();
    const dayOfWeek = new Date(`${date}T12:00:00Z`).getUTCDay();
    const [slot] = await db.insert(s.trainingCycleSlots).values({ trainingCycleId: cycle.id, dayOfWeek, daySlot: 1, orderIndex: dayOfWeek * 10 + 1, programId, label }).returning();
    const [row] = await db.insert(s.plannedSessions).values({ userId, cycleId: cycle.id, date, programId, position: 1, slotId: slot.id, templateDate: date, label }).returning();
    return row.id;
  }

  /** A chat whose answer holds the card the tool makes. */
  async function chatWithCard(userId: string, today: string, ask: string, answer: string, input: Record<string, unknown>) {
    const ctx = { userId, today, proposals: [] as never[] };
    const out = (await runChatTool(ctx, "propose_threshold", input)) as Record<string, unknown>;
    if ("error" in out) throw new Error(`card refused: ${JSON.stringify(out)}`);
    const [chat] = await db.insert(s.coachChats).values({ userId }).returning();
    await db.insert(s.coachChatTurns).values({ chatId: chat.id, userId, role: "user", text: ask });
    await db
      .insert(s.coachChatTurns)
      .values({ chatId: chat.id, userId, role: "assistant", text: answer, toolCalls: [{ name: "get_thresholds" }, { name: "get_garmin_activities" }, { name: "propose_threshold" }], proposals: ctx.proposals });
  }

  {
    const { id, today } = await makeUser("garmin", "Thr Garmin");
    await db.insert(s.athleteThresholds).values([
      { userId: id, kind: "ftp", value: 190, measuredOn: addDaysStr(today, -18), source: "garmin" },
      { userId: id, kind: "lthr_bike", value: 160, measuredOn: addDaysStr(today, -40), source: "test" },
    ]);
    await stepProgram(id, Z2_RIDE);
    await stepProgram(id, TEMPO);
    await garmin(id, 9301, addDaysStr(today, -12), { type: "road_biking", seconds: 95 * MIN, hr: 128, np: 176 });
    await garmin(id, 9302, addDaysStr(today, -5), { type: "indoor_cycling", seconds: 62 * MIN, hr: 131, best20: 214, np: 182, hr30: 149 });
    await chatWithCard(id, today, "Is my FTP too low? My easy rides feel very easy.", "Your last rides say yes. Here is a new FTP as a card.", {
      kind: "ftp",
      value: 203,
      activityIds: [9301, 9302],
      reason: "Best 20 min 214 W times 0.95 is 203 W, and the long ride held 176 W at a zone 2 heart rate.",
    });
  }
  {
    const { id, today } = await makeUser("manual", "Thr Manual");
    await db.insert(s.athleteThresholds).values([
      { userId: id, kind: "lthr_run", value: 168, measuredOn: addDaysStr(today, -30), source: "manual" },
      { userId: id, kind: "ftp", value: 200, measuredOn: addDaysStr(today, -30), source: "test" },
    ]);
    await stepProgram(id, Z2_RUN);
    const tempoDay = addDaysStr(today, -3);
    const sessionId = await plannedOn(id, today, tempoDay, await stepProgram(id, { v: 2, sport: "run", name: "Threshold run", steps: [work({ metric: "hr", anchor: "lthr", zone: 4 }, 30)] }), "Threshold run");
    await garmin(id, 9401, tempoDay, { type: "running", seconds: 30 * MIN, hr: 171, hr30: 173, streams: true });
    await garmin(id, 9402, addDaysStr(today, -9), { type: "running", seconds: 48 * MIN, hr: 152, hr30: 172 });
    await chatWithCard(id, today, "My threshold runs feel easy at the planned heart rate.", "Your threshold run held a higher heart rate. Here is a new run threshold HR.", {
      kind: "lthr_run",
      value: 172,
      sessionIds: [sessionId],
      activityIds: [9402],
      reason: "The threshold run held HR 171 for 30 minutes, and the hardest 30 minutes of the long run averaged 172.",
    });
  }
  {
    const { id, today } = await makeUser("none", "Thr None");
    await db.insert(s.athleteThresholds).values({ userId: id, kind: "ftp", value: 200, measuredOn: addDaysStr(today, -30), source: "test" });
    await stepProgram(id, HR_RIDE);
    await garmin(id, 9501, addDaysStr(today, -6), { type: "indoor_cycling", seconds: 60 * MIN, hr: 141, best20: 205, np: 188, hr30: 157 });
    await garmin(id, 9502, addDaysStr(today, -20), { type: "indoor_cycling", seconds: 45 * MIN, hr: 138, hr30: 156 });
    await chatWithCard(id, today, "Set my bike heart rate zones from my rides.", "You have no bike threshold HR yet. Here is one from your two hardest rides.", {
      kind: "lthr_bike",
      value: 157,
      activityIds: [9501, 9502],
      reason: "The hardest 30 minutes of your two hard indoor rides averaged 156 and 157.",
    });
  }
  {
    const { id, today } = await makeUser("changed", "Thr Changed");
    await db.insert(s.athleteThresholds).values({ userId: id, kind: "ftp", value: 190, measuredOn: addDaysStr(today, -18), source: "garmin" });
    await stepProgram(id, Z2_RIDE);
    await garmin(id, 9601, addDaysStr(today, -5), { type: "indoor_cycling", seconds: 62 * MIN, hr: 131, best20: 214, np: 182 });
    await chatWithCard(id, today, "Is my FTP too low?", "Yes. Here is a new FTP as a card.", { kind: "ftp", value: 203, activityIds: [9601], reason: "Best 20 min 214 W times 0.95." });
    // Then the athlete types in a value from a test, before Apply.
    await db.insert(s.athleteThresholds).values({ userId: id, kind: "ftp", value: 198, measuredOn: today, source: "manual" });
    // An assistant raised a bench press weight, so Changes shows a line with kg (keepUnits).
    const [bench] = await db.select({ id: s.exercises.id }).from(s.exercises).where(and(isNull(s.exercises.userId), isNull(s.exercises.discipline), ilike(s.exercises.name, "%bench press%"))).orderBy(asc(s.exercises.id)).limit(1);
    const [upper] = await db.insert(s.programs).values({ userId: id, name: "Upper body" }).returning();
    const [slot] = await db.insert(s.programExercises).values({ programId: upper.id, exerciseId: bench.id, orderIndex: 0 }).returning();
    const [set] = await db.insert(s.programSets).values({ programExerciseId: slot.id, setNumber: 1, targetReps: 5, weightKg: "70" }).returning();
    await planWrite(assistantContext(id, undefined, "Five clean reps at 70 kg last week."), async (w) => {
      await w.touch({ type: "program", id: upper.id });
      await w.tx.update(s.programSets).set({ weightKg: "72.5" }).where(eq(s.programSets.id, set.id));
    });
  }
  console.log(`Seeded ${emails.join(", ")} (password ${DEMO_PASSWORD})`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
