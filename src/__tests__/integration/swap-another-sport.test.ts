import { db } from "@/db";
import { coachProposals, garminActivities, plannedSessions, trainingCycleSlots, trainingCycles } from "@/db/schema";
import { updatePlannedSession } from "@/lib/actions/planned-sessions";
import { anotherSportActivities } from "@/lib/actions/session-match";
import { getActiveCycleForUser } from "@/lib/actions/training-cycles";
import { applySessionOp } from "@/lib/planned-sessions";
import { sessionCompliance } from "@/lib/session-compliance";
import { activityNote, missedReasonText } from "@/lib/utils/checkin";
import { and, asc, eq, isNull } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExercise, createProgram, createUser } from "./factories";
import { asUser } from "./setup";

/**
 * "Did another sport" (docs/plans/coach-chat-and-swap.md, package A1): the
 * bike leg of today's brick is answered with the run done instead. It is a
 * miss with the reason, the run leg keeps its Garmin match, and "Change the
 * answer" (unmiss) takes it back. The clock is Thu 2026-11-05 12:00 UTC; the
 * users' zone is UTC.
 */

// Garmin is on for admins only when the key is set (src/lib/garmin/access.ts).
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  return { ...actual, env: new Proxy(actual.env, { get: (t, k) => (k === "GARMIN_KEY_ENCRYPTION_KEY" ? "k" : k === "ANTHROPIC_API_KEY" ? "sk-ant-test" : Reflect.get(t, k)) }) };
});

const TODAY = "2026-11-05";
let me: string;
let garminSeq = 5000;

beforeEach(async () => {
  me = (await createUser({ timeZone: "UTC", enduranceEnabled: true, role: "admin" })).id;
  asUser(me, "admin");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`));
});

afterEach(() => vi.useRealTimers());

/** Today's brick: a 2 h ride, then a 20 min run linked to it. */
async function brick(userId = me) {
  const bikeEx = (await createExercise({ name: `Bike ${Math.random()}`, category: "cardio", discipline: "bike" })).id;
  const runEx = (await createExercise({ name: `Run ${Math.random()}`, category: "cardio", discipline: "run" })).id;
  const bike = (await createProgram(userId, [{ exerciseId: bikeEx, sets: [{ durationSeconds: 7200, targetReps: null, weightKg: null }] }])).program.id;
  const run = (await createProgram(userId, [{ exerciseId: runEx, sets: [{ durationSeconds: 1200, targetReps: null, weightKg: null }] }])).program.id;
  const [c] = await db.insert(trainingCycles).values({ userId, name: "Base", durationWeeks: 4, status: "active", startDate: "2026-11-02" }).returning();
  await db.insert(trainingCycleSlots).values([
    { trainingCycleId: c.id, daySlot: 1, dayOfWeek: 4, programId: bike },
    { trainingCycleId: c.id, daySlot: 2, dayOfWeek: 4, programId: run },
  ]);
  asUser(userId, "admin");
  await getActiveCycleForUser();
  const rows = await db
    .select()
    .from(plannedSessions)
    .where(and(eq(plannedSessions.cycleId, c.id), eq(plannedSessions.date, TODAY), isNull(plannedSessions.deletedAt)))
    .orderBy(asc(plannedSessions.position));
  const [bikeLeg, runLeg] = rows;
  await applySessionOp({ userId, writer: "user" }, { op: "link_brick", id: runLeg.id, brickParentId: bikeLeg.id });
  return { bikeLeg, runLeg };
}

async function activity(userId: string, type: string, at: string, duration: number) {
  const [a] = await db
    .insert(garminActivities)
    .values({ userId, garminActivityId: ++garminSeq, startTimeLocal: new Date(`${TODAY}T${at}:00Z`), activityType: type, data: { duration, distance: 10400 } })
    .returning();
  return a;
}

describe("Did another sport on a brick's bike leg", () => {
  it("lists the day's activities of other sports, with their start time", async () => {
    const { bikeLeg } = await brick();
    const run = await activity(me, "running", "07:42", 58 * 60);
    await activity(me, "cycling", "17:00", 3600);
    await activity(me, "strength_training", "18:00", 1800);

    const r = await anotherSportActivities({ plannedSessionId: bikeLeg.id });
    expect(r).toEqual({ success: true, data: [{ id: run.id, sport: "run", startTime: "07:42", durationS: 58 * 60, distanceM: 10400 }] });
  });

  it("lists nothing without Garmin", async () => {
    const plain = (await createUser({ timeZone: "UTC", enduranceEnabled: true })).id;
    const { bikeLeg } = await brick(plain);
    await activity(plain, "running", "07:42", 58 * 60);
    asUser(plain);
    expect(await anotherSportActivities({ plannedSessionId: bikeLeg.id })).toEqual({ success: true, data: [] });
  });

  it("does not list another user's session", async () => {
    const other = (await createUser({ timeZone: "UTC", enduranceEnabled: true, role: "admin" })).id;
    const { bikeLeg } = await brick(other);
    asUser(me, "admin");
    expect(await anotherSportActivities({ plannedSessionId: bikeLeg.id })).toEqual({ success: false, error: "Session not found" });
  });

  it("stores a miss with the reason, keeps the run leg matched, counts the bike leg as missed, and unmiss takes it back", async () => {
    const { bikeLeg, runLeg } = await brick();
    const run = await activity(me, "running", "07:42", 58 * 60);
    const reason = missedReasonText("Another sport", activityNote({ sport: "run", durationS: 58 * 60 }));

    const missed = await updatePlannedSession({ op: "miss", id: bikeLeg.id, reason });
    expect(missed).toMatchObject({ success: true, data: { status: "missed" } });

    const after = await sessionCompliance(me, TODAY, TODAY);
    const bikeView = after.find((s) => s.id === bikeLeg.id)!;
    const runView = after.find((s) => s.id === runLeg.id)!;
    expect(bikeView).toMatchObject({ state: "missed", missedReason: "Another sport · Run 58 min", garminActivityId: null });
    expect(runView).toMatchObject({ state: "done", matchedBy: "garmin", garminActivityId: run.id });

    const back = await updatePlannedSession({ op: "unmiss", id: bikeLeg.id });
    expect(back).toMatchObject({ success: true, data: { status: "planned" } });
    const [row] = await db.select().from(plannedSessions).where(eq(plannedSessions.id, bikeLeg.id));
    expect(row).toMatchObject({ status: "planned", missedReason: null, statusOn: null });
  });
});

/** Package A2: a swap answered after the day's 23:00 check ran starts a new check. */
describe("the coach check after a swap", () => {
  async function checks() {
    return db.select().from(coachProposals).where(eq(coachProposals.userId, me)).orderBy(asc(coachProposals.id));
  }

  it("a swap answered the next morning queues a swap check for the day", async () => {
    const { bikeLeg } = await brick();
    await db.insert(coachProposals).values({ userId: me, trigger: "missed", triggerRefs: [bikeLeg.id], day: TODAY, dueAt: new Date(), status: "open" });
    vi.setSystemTime(new Date("2026-11-06T07:00:00Z"));

    const reason = missedReasonText("Another sport", activityNote({ sport: "run", durationS: 58 * 60 }));
    expect(await updatePlannedSession({ op: "miss", id: bikeLeg.id, reason })).toMatchObject({ success: true });

    const r = await checks();
    expect(r).toHaveLength(2);
    expect(r[1]).toMatchObject({ trigger: "swap", day: TODAY, status: "queued", triggerRefs: [bikeLeg.id] });
  });

  it("another reason queues no swap check", async () => {
    const { bikeLeg } = await brick();
    await db.insert(coachProposals).values({ userId: me, trigger: "missed", triggerRefs: [], day: TODAY, dueAt: new Date(), status: "skipped" });
    vi.setSystemTime(new Date("2026-11-06T07:00:00Z"));

    expect(await updatePlannedSession({ op: "miss", id: bikeLeg.id, reason: missedReasonText("No time", "") })).toMatchObject({ success: true });
    expect(await checks()).toHaveLength(1);
  });
});
