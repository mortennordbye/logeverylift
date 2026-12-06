import { db } from "@/db";
import { notificationPrefs, notificationSends, plannedSessions, pushSubscriptions, trainingCycleSlots, trainingCycles, workoutSessions } from "@/db/schema";
import { getActiveCycleForUser } from "@/lib/actions/training-cycles";
import { updatePlannedSession } from "@/lib/actions/planned-sessions";
import { checkinTick, purgeOldSends, sendCheckins } from "@/lib/checkin";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExercise, createProgram, createSession, createUser } from "./factories";
import { asUser } from "./setup";

/**
 * The evening check-in (src/lib/checkin.ts) against a real Postgres: a
 * weekday cycle's session of today, the real compliance reader, and a fake
 * push service.
 */

const KEY = vi.hoisted(() => ({ vapid: null as null | { VAPID_PUBLIC_KEY: string; VAPID_PRIVATE_KEY: string; VAPID_SUBJECT: string } }));
const { sendNotification } = vi.hoisted(() => ({ sendNotification: vi.fn() }));
vi.mock("web-push", async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof import("web-push") }>();
  return { default: { ...actual.default, sendNotification: (...a: unknown[]) => sendNotification(...a) } };
});
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  return {
    ...actual,
    env: new Proxy(actual.env, {
      get: (t, p) => (typeof p === "string" && p.startsWith("VAPID_") ? KEY.vapid?.[p as keyof NonNullable<typeof KEY.vapid>] : Reflect.get(t, p)),
    }),
  };
});

// Thursday. 20:00 in Oslo is 19:00 UTC.
const TODAY = "2026-11-05";
const BEFORE = new Date(`${TODAY}T18:55:00Z`);
const AFTER = new Date(`${TODAY}T19:05:00Z`);

let me: string;
let program: number;
let sessionId: number;

function at(d: Date) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(d);
}

/** A lifter in Oslo with a device, and an active weekday cycle with a workout every Thursday. */
beforeEach(async () => {
  const keys = (await import("web-push")).default.generateVAPIDKeys();
  KEY.vapid = { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: "mailto:test@example.com" };
  sendNotification.mockReset().mockResolvedValue({ statusCode: 201 });
  at(AFTER);
  me = (await createUser({ timeZone: "Europe/Oslo" })).id;
  asUser(me);
  const ex = await createExercise();
  const created = await createProgram(me, [{ exerciseId: ex.id, sets: [{}] }]);
  program = created.program.id;
  const [c] = await db.insert(trainingCycles).values({ userId: me, name: "Block", durationWeeks: 4, status: "active", startDate: "2026-11-02" }).returning();
  await db.insert(trainingCycleSlots).values({ trainingCycleId: c.id, dayOfWeek: 4, programId: program });
  const r = await getActiveCycleForUser();
  if (!r.success) throw new Error(r.error);
  const [row] = await db.select().from(plannedSessions).where(and(eq(plannedSessions.cycleId, c.id), eq(plannedSessions.date, TODAY)));
  sessionId = row.id;
  await db.insert(pushSubscriptions).values({ userId: me, endpoint: `https://fcm.googleapis.com/fcm/send/${me}`, p256dh: "BNcR", auth: "tBHI" });
});

afterEach(() => vi.useRealTimers());

const pushes = () => sendNotification.mock.calls.map((c) => JSON.parse(c[1] as string));

describe("sendCheckins", () => {
  it("sends once at or after 20:00 in the user's zone, naming the workout and linking its sheet", async () => {
    at(BEFORE);
    await sendCheckins(BEFORE);
    expect(sendNotification).not.toHaveBeenCalled();

    at(AFTER);
    await sendCheckins(AFTER);
    const [p] = await db.select().from(plannedSessions).where(eq(plannedSessions.id, sessionId));
    expect(p.programId).toBe(program);
    expect(pushes()).toHaveLength(1);
    expect(pushes()[0]).toMatchObject({ title: "Did you train today?", tag: "checkin", url: `/?checkin=${sessionId}` });
    expect(pushes()[0].body).toMatch(/ is not logged · Tap to answer$/);
    // Worth nothing after midnight in Oslo (23:00 UTC): 3 h 55 min.
    expect(sendNotification.mock.calls[0][2]).toMatchObject({ TTL: 14_100, urgency: "normal" });

    await sendCheckins(new Date(`${TODAY}T19:10:00Z`));
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });

  it("two runs at once send it once", async () => {
    await Promise.all([sendCheckins(AFTER), sendCheckins(AFTER)]);
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });

  it("no push when the workout is logged, answered, in progress, or the switch is off", async () => {
    const log = await createSession(me, program, { date: TODAY, isCompleted: true, endTime: AFTER });
    await sendCheckins(AFTER);
    expect(sendNotification).not.toHaveBeenCalled();
    await db.delete(workoutSessions).where(eq(workoutSessions.id, log.id));

    const running = await createSession(me, program, { date: TODAY, isCompleted: false });
    await sendCheckins(AFTER);
    expect(sendNotification).not.toHaveBeenCalled();
    await db.delete(workoutSessions).where(eq(workoutSessions.id, running.id));

    await db.insert(notificationPrefs).values({ userId: me, kind: "checkin", enabled: false });
    await sendCheckins(AFTER);
    expect(sendNotification).not.toHaveBeenCalled();
    await db.delete(notificationPrefs).where(eq(notificationPrefs.userId, me));

    expect(await updatePlannedSession({ op: "miss", id: sessionId, reason: "No time" })).toMatchObject({ success: true });
    await sendCheckins(AFTER);
    expect(sendNotification).not.toHaveBeenCalled();
    expect(await db.select().from(notificationSends).where(eq(notificationSends.userId, me))).toHaveLength(0);
  });

  it("a workout left open since the morning does not hold the check-in back", async () => {
    await createSession(me, program, { date: TODAY, isCompleted: false, startTime: new Date(`${TODAY}T07:00:00Z`) });
    await sendCheckins(AFTER);
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });

  it("with push off, nothing is sent or claimed", async () => {
    KEY.vapid = null;
    await checkinTick(AFTER);
    expect(sendNotification).not.toHaveBeenCalled();
    expect(await db.select().from(notificationSends).where(eq(notificationSends.userId, me))).toHaveLength(0);
  });
});

describe("purgeOldSends", () => {
  it("deletes send rows older than 30 days", async () => {
    await db.insert(notificationSends).values([
      { userId: me, kind: "checkin", day: "2026-10-01", sentAt: new Date("2026-10-01T19:00:00Z") },
      { userId: me, kind: "checkin", day: "2026-11-01", sentAt: new Date("2026-11-01T19:00:00Z") },
    ]);
    await purgeOldSends(AFTER);
    expect((await db.select().from(notificationSends).where(eq(notificationSends.userId, me))).map((r) => r.day)).toEqual(["2026-11-01"]);
  });
});
