/**
 * The off-plan report (docs/plans/coach-gaps.md, package 2, safety test 2)
 * against a real database: rides done on the watch alone are judged from
 * their Garmin files by the step check, and the after-workout coach's input
 * holds the pattern and the check. A pattern is told once, until the
 * threshold changes. Made-up thresholds and numbers.
 */
import { db } from "@/db";
import { athleteThresholds, coachProposals, garminActivities, garminActivityStreams, plannedSessions, seasonRaces, seasons, trainingCycleSlots, trainingCycles, workoutSessions } from "@/db/schema";
import { getActiveCycleForUser } from "@/lib/actions/training-cycles";
import type { CoachBatchClient } from "@/lib/coach/claude";
import { coachFacts, toldPatterns } from "@/lib/coach/facts";
import { collectResults, submitDueChecks } from "@/lib/coach/jobs";
import { needsCall } from "@/lib/utils/coach";
import { and, asc, eq, isNull } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExercise, createStepProgram, createUser } from "./factories";
import { asUser } from "./setup";

// Garmin and the coach are on for admins only when their keys are set (src/lib/garmin/access.ts, src/lib/coach/access.ts).
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  const keys: Record<string, unknown> = { GARMIN_KEY_ENCRYPTION_KEY: "k", ANTHROPIC_API_KEY: "sk-ant-test", COACH_MONTHLY_USD: 50 };
  return { ...actual, env: new Proxy(actual.env, { get: (t, k) => (typeof k === "string" && k in keys ? keys[k] : Reflect.get(t, k)) }) };
});

type Request = { custom_id: string; params: { messages: { content: string }[] } };
type Fake = CoachBatchClient & { created: { requests: Request[] }[]; results: unknown[] };

/** A batch client that records what was sent and answers with a proposal with no changes. */
function fakeClient(): Fake {
  const f = { created: [], results: [] } as unknown as Fake;
  f.messages = {
    batches: {
      create: vi.fn(async (body: { requests: Request[] }) => {
        f.created.push(body);
        return { id: `batch_${f.created.length}`, processing_status: "in_progress", created_at: new Date().toISOString() };
      }),
      retrieve: vi.fn(async () => ({ processing_status: "ended", created_at: new Date().toISOString() })),
      results: vi.fn(async () => (async function* () {
        yield* f.results;
      })()),
      cancel: vi.fn(async () => ({})),
    },
  } as unknown as Fake["messages"];
  return f;
}

const answer = (id: number) => ({
  custom_id: String(id),
  result: {
    type: "succeeded",
    message: { model: "claude-sonnet-5-5", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ summary: "Your rides were above the plan.", changes: [] }) }], usage: { input_tokens: 1000, output_tokens: 100 } },
  },
});

/** Queue one check, send it and open its answer: the facts the model got, or null when the check needed no call. */
async function runCheck(client: Fake, trigger: "garmin" | "missed", refs: number[], day: string) {
  const [row] = await db.insert(coachProposals).values({ userId: me, trigger, triggerRefs: refs, day, dueAt: NOW }).returning();
  const before = client.created.length;
  await submitDueChecks(client, NOW);
  if (client.created.length === before) return null;
  const req = client.created.at(-1)!.requests.find((r) => r.custom_id === String(row.id))!;
  client.results = [answer(row.id)];
  await collectResults(client, NOW);
  return JSON.parse(req.params.messages[0].content) as { offPlan?: unknown[] };
}

/** Friday; the rides are on Monday, Wednesday and Friday of this week. */
const TODAY = "2026-11-20";
const DAYS = ["2026-11-16", "2026-11-18", "2026-11-20"];
const NOW = new Date(`${TODAY}T20:00:00Z`);

/** Zone 2 at FTP 200 is 110-148 W; 5% of FTP is 10 W. */
const RIDE = {
  v: 2,
  sport: "bike",
  name: "Easy ride",
  steps: [
    { type: "warmup", end: { type: "time", seconds: 600 } },
    { type: "work", end: { type: "time", seconds: 2400 }, target: { metric: "power", anchor: "ftp", zone: 2 } },
    { type: "cooldown", end: { type: "time", seconds: 300 } },
  ],
};

let me: string;

/** Garmin's ride of a day: 1 s samples, one lap per step, the work step at `watts` and `hr`. */
async function storeRide(date: string, id: number, watts: number, hr: number) {
  const t0 = new Date(`${date}T07:00:00Z`);
  const windows = [
    { seconds: 600, power: 100, hr: 110 },
    { seconds: 2400, power: watts, hr },
    { seconds: 300, power: 90, hr: 105 },
  ];
  const t: number[] = [];
  const power: number[] = [];
  const heart: number[] = [];
  const cadence: number[] = [];
  const distance: number[] = [];
  let s = 0;
  for (const w of windows) {
    for (let k = 0; k < w.seconds; k++, s++) {
      t.push(s);
      power.push(w.power);
      heart.push(w.hr);
      cadence.push(88);
      distance.push(s * 8);
    }
  }
  const iso = (x: number) => new Date(t0.getTime() + x * 1000).toISOString();
  let from = 0;
  const laps = windows.map((w) => {
    const l = { startTime: iso(from), totalElapsedTime: w.seconds, totalTimerTime: w.seconds };
    from += w.seconds;
    return l;
  });
  await db.insert(garminActivities).values({
    userId: me,
    garminActivityId: id,
    startTimeLocal: t0,
    activityType: "indoor_cycling",
    data: { activityId: id, activityName: "Indoor Cycling", startTimeGMT: t0.toISOString().slice(0, 19).replace("T", " "), duration: s, elapsedDuration: s, distance: s * 8 },
    filesFetchedAt: new Date(),
  });
  await db.insert(garminActivityStreams).values({
    userId: me,
    garminActivityId: id,
    parserVersion: 3,
    sport: "cycling",
    subSport: "indoor_cycling",
    streams: { t, power, hr: heart, cadence, distance },
    laps,
    sets: [],
    timeInZone: [],
    session: { startTime: iso(0), totalElapsedTime: s },
    lengths: [],
    events: [],
  });
}

/** A weekday cycle that runs RIDE on Monday, Wednesday and Friday; Garmin's rides at these watts. Returns the sessions in date order. */
async function rides(watts: [number, number, number], hr = 125) {
  const bike = (await createExercise({ name: `Bike ${Math.random()}`, category: "cardio", discipline: "bike" })).id;
  const { program } = await createStepProgram(me, bike, RIDE);
  const [c] = await db.insert(trainingCycles).values({ userId: me, name: "Base", durationWeeks: 2, status: "active", startDate: "2026-11-16" }).returning();
  await db.insert(trainingCycleSlots).values([1, 3, 5].map((dayOfWeek) => ({ trainingCycleId: c.id, daySlot: dayOfWeek, dayOfWeek, programId: program.id })));
  await getActiveCycleForUser();
  for (const [i, date] of DAYS.entries()) await storeRide(date, 900 + i + Math.floor(Math.random() * 1e6), watts[i], hr);
  return db
    .select({ id: plannedSessions.id, date: plannedSessions.date })
    .from(plannedSessions)
    .where(and(eq(plannedSessions.cycleId, c.id), isNull(plannedSessions.deletedAt)))
    .orderBy(asc(plannedSessions.date))
    .then((rows) => rows.filter((r) => r.date !== null && DAYS.includes(r.date)));
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  me = (await createUser({ enduranceEnabled: true, timeZone: "UTC", role: "admin" })).id;
  await db.insert(athleteThresholds).values([
    { userId: me, kind: "ftp", value: 200, measuredOn: "2026-11-01", source: "manual" },
    { userId: me, kind: "lthr_bike", value: 160, measuredOn: "2026-11-01", source: "manual" },
  ]);
  asUser(me, "admin");
});
afterEach(() => vi.useRealTimers());

describe("the after-workout coach's input", () => {
  it("holds the step check of the ride and the pattern: power over on 2 of 3 rides at zone 1 heart rate, FTP may be low", async () => {
    const sessions = await rides([175, 130, 172]);
    expect(sessions).toHaveLength(3);
    const facts = await coachFacts(me, { kind: "garmin", plannedSessionIds: [sessions[2].id] }, NOW);

    expect(facts.check).toEqual([
      {
        sessionId: sessions[2].id,
        name: expect.any(String),
        sport: "bike",
        metrics: [
          { metric: "Power", value: "172 W", plan: "plan 110-148", mark: "over" },
          // Indoors a power zone shows the heart rate of that zone too (LTHR 160).
          { metric: "Heart rate", value: "125", plan: "plan 130-142", mark: "under" },
          { metric: "Cadence", value: "88 rpm", plan: "no target", mark: "none" },
        ],
        time: { value: "55:00", plan: "plan 55:00", mark: "in" },
      },
    ]);
    expect(facts.offPlan).toHaveLength(1);
    expect(facts.offPlan[0]).toMatchObject({ key: "bike:power:over:ftp=200", out: 2, of: 3, lead: "ftp_may_be_low", anchor: { kind: "ftp", value: 200 } });
    expect(facts.offPlan[0].sessions.map((s) => [s.date, s.actual, s.way, s.hr, s.hrZone])).toEqual([
      ["2026-11-16", 175, "over", 125, 1],
      ["2026-11-18", 130, null, null, null],
      ["2026-11-20", 172, "over", 125, 1],
    ]);
    expect(facts.patternKeys).toEqual(["bike:power:over:ftp=200"]);
    // The ride ran as long as planned: only the pattern makes it worth a call.
    expect(needsCall(facts)).toBe(true);
  });

  it("tells a pattern once: after a check that kept it, the next one has nothing new; at a new FTP it tells it again", async () => {
    const sessions = await rides([175, 130, 172]);
    const trigger = { kind: "garmin" as const, plannedSessionIds: [sessions[2].id] };
    const key = "bike:power:over:ftp=200";
    await db.insert(coachProposals).values({ userId: me, trigger: "workout", triggerRefs: [1], day: "2026-11-18", status: "open", dueAt: NOW, patterns: { at: "2026-11-18T10:00:00.000Z", holding: [key], told: [key] } });
    const again = await coachFacts(me, trigger, NOW);
    expect(again.offPlan).toEqual([]);
    expect(again.patternKeys).toEqual([key]);
    expect(needsCall(again)).toBe(false);

    // A check that failed told nothing, and it still holds the pattern: it stays told.
    await db.insert(coachProposals).values({ userId: me, trigger: "garmin", triggerRefs: [2], day: "2026-11-19", status: "failed", dueAt: NOW, patterns: { at: "2026-11-19T10:00:00.000Z", holding: [key], told: [key] } });
    expect((await coachFacts(me, trigger, NOW)).offPlan).toEqual([]);

    await db.insert(athleteThresholds).values({ userId: me, kind: "ftp", value: 210, measuredOn: "2026-11-20", source: "manual" });
    const higher = await coachFacts(me, trigger, NOW);
    expect(higher.offPlan.map((p) => p.key)).toEqual(["bike:power:over:ftp=210"]);
  });

  it("rides a few watts over give no pattern", async () => {
    // 152 W is 4 W over zone 2: out by the step check's 3 W, in by 5% of FTP.
    const few = await rides([152, 130, 151]);
    expect((await coachFacts(me, { kind: "garmin", plannedSessionIds: [few[2].id] }, NOW)).offPlan).toEqual([]);
  });

  it("a ride on a race day is left out", async () => {
    const sessions = await rides([175, 130, 172]);
    const [season] = await db.insert(seasons).values({ userId: me, name: "Season", startDate: "2026-11-01", endDate: "2027-09-01" }).returning();
    await db.insert(seasonRaces).values({ seasonId: season.id, userId: me, name: "Race", raceDate: "2026-11-20", discipline: "ride", priority: "B" });
    expect((await coachFacts(me, { kind: "garmin", plannedSessionIds: [sessions[2].id] }, NOW)).offPlan).toEqual([]);
  });

  it("a pattern on a proposal a newer one replaced before it was answered is told again (review of #323, point 2)", async () => {
    const sessions = await rides([175, 130, 172]);
    const client = fakeClient();
    expect((await runCheck(client, "garmin", [sessions[2].id], "2026-11-20"))?.offPlan).toHaveLength(1);
    // A miss check about next Monday opens with no changes and replaces the first proposal.
    const [monday] = await db.select({ id: plannedSessions.id }).from(plannedSessions).where(and(eq(plannedSessions.userId, me), eq(plannedSessions.date, "2026-11-23"), isNull(plannedSessions.deletedAt)));
    expect(await runCheck(client, "missed", [monday.id], "2026-11-20")).not.toBeNull();
    const first = await db.select({ status: coachProposals.status, note: coachProposals.note }).from(coachProposals).where(and(eq(coachProposals.userId, me), eq(coachProposals.trigger, "garmin")));
    expect(first).toEqual([{ status: "expired", note: "superseded" }]);
    // The next ride check tells it again.
    expect((await runCheck(client, "garmin", [sessions[1].id], "2026-11-18"))?.offPlan).toHaveLength(1);
  });

  it("reads the told patterns in the order the checks read them, not by row id (point 3)", async () => {
    const A = "bike:power:over:ftp=200";
    const B = "run:hr:over:lthr_run=170";
    // The row with the lower id was opened again later and read last.
    await db.insert(coachProposals).values([
      { userId: me, trigger: "garmin", triggerRefs: [1], day: "2026-11-18", status: "open", dueAt: NOW, patterns: { at: "2026-11-20T10:00:00.000Z", holding: [A, B], told: [B] } },
      { userId: me, trigger: "workout", triggerRefs: [2], day: "2026-11-19", status: "open", dueAt: NOW, patterns: { at: "2026-11-19T10:00:00.000Z", holding: [A], told: [A] } },
    ]);
    expect((await toldPatterns(me)).sort()).toEqual([A, B].sort());
  });

  it("two checks of one user in one pass tell a pattern once (point 4)", async () => {
    const sessions = await rides([175, 130, 172]);
    await db.insert(coachProposals).values([
      { userId: me, trigger: "garmin", triggerRefs: [sessions[2].id], day: "2026-11-20", dueAt: NOW },
      { userId: me, trigger: "garmin", triggerRefs: [sessions[0].id], day: "2026-11-16", dueAt: NOW },
    ]);
    const client = fakeClient();
    await submitDueChecks(client, NOW);
    const sent = client.created.flatMap((b) => b.requests.map((r) => JSON.parse(r.params.messages[0].content) as { offPlan?: unknown[] }));
    expect(sent.filter((m) => m.offPlan)).toHaveLength(1);
  });

  it("a miss check reads no patterns and no check", async () => {
    const sessions = await rides([175, 130, 172]);
    const facts = await coachFacts(me, { kind: "missed", plannedSessionIds: [sessions[2].id] }, NOW);
    expect(facts).toMatchObject({ check: [], offPlan: [], patternKeys: null });
  });

  it("a workout check about no ride or run reads no patterns: no step checks to run", async () => {
    await rides([175, 130, 172]);
    const [lift] = await db.insert(workoutSessions).values({ userId: me, date: TODAY, isCompleted: true }).returning({ id: workoutSessions.id });
    const facts = await coachFacts(me, { kind: "workout", workoutSessionIds: [lift.id] }, NOW);
    expect(facts).toMatchObject({ check: [], offPlan: [], patternKeys: null });
  });
});
