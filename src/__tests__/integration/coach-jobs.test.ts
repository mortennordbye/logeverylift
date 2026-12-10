import { db } from "@/db";
import { coachProposals, garminActivities, notificationPrefs, pushSubscriptions } from "@/db/schema";
import type { CoachBatchClient } from "@/lib/coach/claude";
import { COACH_WORKOUT_DELAY_MS, coachTick, collectResults, expireProposals, queueGarminChecks, queueMissChecks, purgeOldProposals, queueSwapCheck, queueWorkoutCheck, requeueLostClaims, submitDueChecks } from "@/lib/coach/jobs";
import type { SessionCompliance } from "@/lib/session-compliance";
import type { CoachFacts } from "@/lib/utils/coach";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createUser } from "./factories";

/**
 * The adaptive coach's jobs (src/lib/coach/jobs.ts, docs/plans/adaptive-coach.md
 * sections 3 and 7) against a real Postgres. The Claude client is a fake; the
 * facts and the day's sessions are stubbed, since their readers have tests of
 * their own.
 */

const KEY = vi.hoisted(() => ({ value: "sk-ant-test" as string | undefined, limit: 50, vapid: null as null | { VAPID_PUBLIC_KEY: string; VAPID_PRIVATE_KEY: string; VAPID_SUBJECT: string } }));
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
      get: (t, p) =>
        p === "ANTHROPIC_API_KEY"
          ? KEY.value
          : p === "COACH_MONTHLY_USD"
            ? KEY.limit
            : typeof p === "string" && p.startsWith("VAPID_")
              ? KEY.vapid?.[p as keyof NonNullable<typeof KEY.vapid>]
              : Reflect.get(t, p),
    }),
  };
});

const stub = vi.hoisted(() => ({ sessions: [] as SessionCompliance[], failUser: null as string | null, offPlan: [] as CoachFacts["offPlan"], patternKeys: null as string[] | null }));
vi.mock("@/lib/session-compliance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/session-compliance")>()),
  sessionCompliance: vi.fn(async () => stub.sessions),
}));
vi.mock("@/lib/coach/facts", () => ({
  coachFacts: vi.fn(async (userId: string, trigger: CoachFacts["trigger"]): Promise<CoachFacts> => {
    if (userId === stub.failUser) throw new Error("bad data");
    return {
    today: "2026-12-02",
    trigger,
    athlete: null,
    injuries: [],
    memory: [],
    cycle: null,
    race: null,
    sessions: stub.sessions,
    readiness: null,
    check: [],
    offPlan: stub.offPlan,
    patternKeys: stub.patternKeys,
    };
  }),
}));

function session(p: Partial<SessionCompliance> & { id: number }): SessionCompliance {
  return {
    cycleId: 1, date: "2026-12-02", position: 1, programId: 10, programName: "Easy run", label: null, sport: "run", sports: ["run"],
    storedPriority: null, priority: "support", hard: false, programWorkouts: [], workoutSummary: null, brickParentId: null,
    planned: { durationSeconds: 2700, distanceMeters: null }, state: "planned", matchedBy: null, loggedSessionId: null,
    garminActivityId: null, done: null, ratio: null, ratioBy: null, band: null, missedReason: null, skipReason: null,
    status: "planned", statusOn: null, illnessId: null, touched: false, version: 3, ...p,
  };
}

const GOOD = JSON.stringify({
  summary: "You missed the tempo run. Move it to Friday.",
  changes: [
    { kind: "move_session", sessionId: 1, cycleId: null, expectedVersion: 3, date: "2026-12-04", position: null, programId: null, label: null, notes: null, pct: null, memoryKind: null, text: null, reason: "Friday is free and two days from the long ride." },
    { kind: "skip_session", sessionId: null, cycleId: null, expectedVersion: null, date: null, position: null, programId: null, label: null, notes: null, pct: null, memoryKind: null, text: null, reason: "No id." },
  ],
});

type Fake = CoachBatchClient & { created: unknown[]; status: string; results: unknown[]; cancelled: string[] };

function fakeClient(): Fake {
  const f = {
    created: [] as unknown[],
    status: "in_progress",
    results: [] as unknown[],
    cancelled: [] as string[],
  } as Fake;
  f.messages = {
    batches: {
      create: vi.fn(async (body: unknown) => {
        f.created.push(body);
        return { id: `batch_${f.created.length}`, processing_status: "in_progress", created_at: new Date().toISOString() };
      }),
      retrieve: vi.fn(async () => ({ processing_status: f.status, created_at: new Date(Date.now() - 7 * 3600_000).toISOString() })),
      results: vi.fn(async () => (async function* () {
        yield* f.results;
      })()),
      cancel: vi.fn(async (id: string) => {
        f.cancelled.push(id);
        return {};
      }),
    },
  } as unknown as Fake["messages"];
  return f;
}

function succeeded(id: number, text: string, extra: { stop_reason?: string; model?: string } = {}) {
  return {
    custom_id: String(id),
    result: {
      type: "succeeded",
      message: {
        model: extra.model ?? "claude-sonnet-5-5",
        stop_reason: extra.stop_reason ?? "end_turn",
        content: [{ type: "text", text }],
        usage: { input_tokens: 20_000, output_tokens: 2_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    },
  };
}

async function rows(userId: string) {
  return db.select().from(coachProposals).where(eq(coachProposals.userId, userId)).orderBy(coachProposals.id);
}

beforeEach(() => {
  KEY.value = "sk-ant-test";
  KEY.limit = 50;
  stub.sessions = [];
  stub.failUser = null;
  stub.offPlan = [];
  stub.patternKeys = null;
  KEY.vapid = null;
  sendNotification.mockReset().mockResolvedValue({ statusCode: 201 });
});

describe("queueWorkoutCheck", () => {
  it("queues an admin's workout 30 minutes out; a second workout the same day joins it", async () => {
    const u = await createUser({ role: "admin", timeZone: "Europe/Oslo" });
    const t0 = new Date("2026-12-02T10:00:00Z");
    await queueWorkoutCheck(u.id, 501, t0);
    await queueWorkoutCheck(u.id, 502, new Date(t0.getTime() + 60_000));
    const [r] = await rows(u.id);
    expect(r).toMatchObject({ trigger: "workout", day: "2026-12-02", status: "queued", triggerRefs: [501, 502] });
    expect(r.dueAt.getTime()).toBe(t0.getTime() + 60_000 + COACH_WORKOUT_DELAY_MS);
    expect(await rows(u.id)).toHaveLength(1);
  });

  it("does nothing for a user who is not an admin, or with no API key", async () => {
    const user = await createUser();
    await queueWorkoutCheck(user.id, 1);
    const admin = await createUser({ role: "admin" });
    KEY.value = undefined;
    await queueWorkoutCheck(admin.id, 2);
    expect(await rows(user.id)).toHaveLength(0);
    expect(await rows(admin.id)).toHaveLength(0);
  });

  it("a workout after the day's check was sent does not queue another", async () => {
    const u = await createUser({ role: "admin" });
    const t0 = new Date("2026-12-02T08:00:00Z");
    await queueWorkoutCheck(u.id, 1, t0);
    await db.update(coachProposals).set({ status: "submitted" }).where(eq(coachProposals.userId, u.id));
    await queueWorkoutCheck(u.id, 2, new Date("2026-12-02T15:00:00Z"));
    const [r] = await rows(u.id);
    expect(r.triggerRefs).toEqual([1]);
    expect(r.status).toBe("submitted");
  });
});

describe("queueMissChecks", () => {
  it("waits for 23:00 local time, then queues the open sessions once", async () => {
    const u = await createUser({ role: "admin", timeZone: "Europe/Oslo" });
    stub.sessions = [session({ id: 1 }), session({ id: 2, state: "done", band: "green" })];
    await queueMissChecks(new Date("2026-12-02T21:59:00Z")); // 22:59 in Oslo
    expect(await rows(u.id)).toHaveLength(0);
    await queueMissChecks(new Date("2026-12-02T22:00:00Z")); // 23:00
    await queueMissChecks(new Date("2026-12-02T22:30:00Z"));
    const r = await rows(u.id);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ trigger: "missed", status: "queued", triggerRefs: [1] });
  });

  it("a day with nothing missed is stored as skipped, so it is checked once", async () => {
    const u = await createUser({ role: "admin", timeZone: "UTC" });
    stub.sessions = [session({ id: 2, state: "done", band: "green" })];
    await queueMissChecks(new Date("2026-12-02T23:10:00Z"));
    expect((await rows(u.id))[0]).toMatchObject({ status: "skipped", note: "no_miss" });
  });
});

/** docs/plans/coach-chat-and-swap.md, A2: a swap saved after the day's check ran starts a new check. */
describe("queueSwapCheck", () => {
  it("before the day's check, it queues nothing: the 23:00 check reads the swap", async () => {
    const u = await createUser({ role: "admin", timeZone: "UTC" });
    await queueSwapCheck(u.id, 1, "2026-12-02", new Date("2026-12-02T18:00:00Z"));
    expect(await rows(u.id)).toHaveLength(0);
  });

  it("while the day's check is still queued, it queues nothing more", async () => {
    const u = await createUser({ role: "admin", timeZone: "UTC" });
    stub.sessions = [session({ id: 1 })];
    await queueMissChecks(new Date("2026-12-02T23:00:00Z"));
    await queueSwapCheck(u.id, 1, "2026-12-02", new Date("2026-12-02T23:05:00Z"));
    expect(await rows(u.id)).toHaveLength(1);
  });

  it("after a day stored as skipped, it queues a swap check for that day", async () => {
    const u = await createUser({ role: "admin", timeZone: "UTC" });
    stub.sessions = [];
    await queueMissChecks(new Date("2026-12-02T23:10:00Z"));
    const now = new Date("2026-12-03T07:00:00Z");
    await queueSwapCheck(u.id, 1, "2026-12-02", now);
    const r = await rows(u.id);
    expect(r).toHaveLength(2);
    expect(r[1]).toMatchObject({ trigger: "swap", day: "2026-12-02", status: "queued", triggerRefs: [1], dueAt: now });
  });

  it("after the day's check was sent, the swap check goes out as a miss check of that session", async () => {
    const u = await createUser({ role: "admin", timeZone: "UTC" });
    stub.sessions = [session({ id: 1 })];
    await queueMissChecks(new Date("2026-12-02T23:00:00Z"));
    const client = fakeClient();
    await submitDueChecks(client, new Date("2026-12-02T23:01:00Z"));

    stub.sessions = [session({ id: 1, state: "missed", status: "missed", band: "red", missedReason: "Another sport · Run 58 min" }), session({ id: 2 })];
    await queueSwapCheck(u.id, 1, "2026-12-02", new Date("2026-12-03T07:00:00Z"));
    await queueSwapCheck(u.id, 2, "2026-12-02", new Date("2026-12-03T07:01:00Z"));
    const swap = (await rows(u.id))[1];
    expect(swap).toMatchObject({ trigger: "swap", status: "queued", triggerRefs: [1, 2] });

    await submitDueChecks(client, new Date("2026-12-03T07:02:00Z"));
    expect(client.created).toHaveLength(2);
    expect(JSON.stringify(client.created[1])).toContain("Another sport · Run 58 min");
    expect((await rows(u.id))[1].status).toBe("submitted");
  });

  it("does nothing for a user who is not an admin", async () => {
    const u = await createUser({ role: "user", timeZone: "UTC" });
    await db.insert(coachProposals).values({ userId: u.id, trigger: "missed", triggerRefs: [], day: "2026-12-02", dueAt: new Date(), status: "skipped" });
    await queueSwapCheck(u.id, 1, "2026-12-02", new Date("2026-12-03T07:00:00Z"));
    expect(await rows(u.id)).toHaveLength(1);
  });
});

describe("submit and collect", () => {
  it("sends due checks as one batch, then stores the proposal with its cost and the dropped change", async () => {
    const u = await createUser({ role: "admin", timeZone: "UTC" });
    stub.sessions = [session({ id: 1 })];
    await queueMissChecks(new Date("2026-12-02T23:00:00Z"));
    const client = fakeClient();
    const now = new Date("2026-12-02T23:01:00Z");

    expect(await submitDueChecks(client, now)).toBe("batch_1");
    const [sent] = await rows(u.id);
    expect(sent).toMatchObject({ status: "submitted", batchId: "batch_1", model: "claude-sonnet-5-5" });
    const body = client.created[0] as { requests: { custom_id: string; params: { output_config: unknown; system: { cache_control?: unknown }[] } }[] };
    expect(body.requests).toHaveLength(1);
    expect(body.requests[0].custom_id).toBe(String(sent.id));
    expect(body.requests[0].params.output_config).toMatchObject({ effort: "medium", format: { type: "json_schema" } });
    // No cache marker: checks are hours apart (section 7, rule 5).
    expect(body.requests[0].params.system.some((b) => b.cache_control)).toBe(false);

    // Still running: nothing changes.
    await collectResults(client, now);
    expect((await rows(u.id))[0].status).toBe("submitted");

    client.status = "ended";
    client.results = [succeeded(sent.id, GOOD)];
    await collectResults(client, now);
    const [open] = await rows(u.id);
    expect(open).toMatchObject({ status: "open", summary: "You missed the tempo run. Move it to Friday.", inputTokens: 20_000, outputTokens: 2_000 });
    expect(open.changes).toEqual([
      { kind: "move_session", sessionId: 1, expectedVersion: 3, date: "2026-12-04", reason: "Friday is free and two days from the long ride." },
    ]);
    expect(open.dropped).toHaveLength(1);
    // Sonnet batch: (20,000 x $2 + 2,000 x $10) / 1M / 2.
    expect(Number(open.costUsd)).toBe(0.03);
  });

  it("a workout that ran as planned is skipped with no call", async () => {
    const u = await createUser({ role: "admin" });
    stub.sessions = [session({ id: 1, state: "done", band: "green", loggedSessionId: 77 })];
    await queueWorkoutCheck(u.id, 77, new Date("2026-12-02T08:00:00Z"));
    const client = fakeClient();
    expect(await submitDueChecks(client, new Date("2026-12-02T09:00:00Z"))).toBeNull();
    expect(client.created).toHaveLength(0);
    expect((await rows(u.id))[0]).toMatchObject({ status: "skipped", note: "nothing_to_decide" });
  });

  it("at the monthly limit no call goes out and the checks fail with monthly_limit", async () => {
    const u = await createUser({ role: "admin", timeZone: "UTC" });
    KEY.limit = 0.01;
    await db.insert(coachProposals).values({ userId: u.id, trigger: "workout", triggerRefs: [1], day: "2026-12-01", status: "open", dueAt: new Date(), costUsd: "0.0200" });
    stub.sessions = [session({ id: 1 })];
    await queueMissChecks(new Date("2026-12-02T23:00:00Z"));
    const client = fakeClient();
    await submitDueChecks(client, new Date("2026-12-02T23:01:00Z"));
    expect(client.created).toHaveLength(0);
    const missed = (await rows(u.id)).find((r) => r.trigger === "missed")!;
    expect(missed).toMatchObject({ status: "failed", note: "monthly_limit" });
  });

  it("a refusal, cut-off output or bad JSON fails the check and keeps the cost", async () => {
    const u = await createUser({ role: "admin" });
    const ids: number[] = [];
    for (const day of ["2026-11-28", "2026-11-29", "2026-11-30"]) {
      const [r] = await db.insert(coachProposals).values({ userId: u.id, trigger: "missed", triggerRefs: [1], day, status: "submitted", batchId: "batch_x", dueAt: new Date() }).returning();
      ids.push(r.id);
    }
    const client = fakeClient();
    client.status = "ended";
    client.results = [succeeded(ids[0], "", { stop_reason: "refusal" }), succeeded(ids[1], "{\"summ", { stop_reason: "max_tokens" }), succeeded(ids[2], "not json")];
    await collectResults(client);
    const notes = (await rows(u.id)).map((r) => [r.status, r.note, Number(r.costUsd) > 0]);
    expect(notes).toEqual([
      ["failed", "refusal", true],
      ["failed", "max_tokens", true],
      ["failed", "bad_json", true],
    ]);
  });

  it("a batch that failed to send goes back to the queue", async () => {
    const u = await createUser({ role: "admin", timeZone: "UTC" });
    stub.sessions = [session({ id: 1 })];
    await queueMissChecks(new Date("2026-12-02T23:00:00Z"));
    const client = fakeClient();
    (client.messages.batches.create as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("overloaded"));
    expect(await submitDueChecks(client, new Date("2026-12-02T23:01:00Z"))).toBeNull();
    expect((await rows(u.id))[0]).toMatchObject({ status: "queued", batchId: null });
  });

  it("a batch still running after 6 hours is cancelled", async () => {
    const u = await createUser({ role: "admin" });
    await db.insert(coachProposals).values({ userId: u.id, trigger: "missed", triggerRefs: [1], day: "2026-11-30", status: "submitted", batchId: "batch_slow", dueAt: new Date() });
    const client = fakeClient();
    await collectResults(client);
    expect(client.cancelled).toEqual(["batch_slow"]);
  });

  it("coachTick does nothing without an API key", async () => {
    KEY.value = undefined;
    await expect(coachTick(null)).resolves.toBeUndefined();
  });
});

describe("off plan (docs/plans/coach-gaps.md, package 2)", () => {
  const PATTERN: CoachFacts["offPlan"][number] = {
    key: "bike:power:over:ftp=200",
    sport: "bike",
    metric: "power",
    way: "over",
    out: 2,
    of: 3,
    anchor: { kind: "ftp", value: 200 },
    marginPct: 5,
    unit: "W",
    sessions: [
      { id: 1, date: "2026-11-28", actual: 165, plan: "110-148", way: "over", outPct: 100, hr: 125, hrZone: 1 },
      { id: 2, date: "2026-11-30", actual: 130, plan: "110-148", way: null, outPct: 0, hr: null, hrZone: null },
      { id: 3, date: "2026-12-02", actual: 162, plan: "110-148", way: "over", outPct: 100, hr: 131, hrZone: 2 },
    ],
    lead: "ftp_may_be_low",
  };

  it("a pattern not told yet makes a green workout worth a call; the check keeps the keys it told, and the model never sees them", async () => {
    const u = await createUser({ role: "admin" });
    stub.sessions = [session({ id: 3, sport: "bike", state: "done", band: "green", loggedSessionId: 77 })];
    stub.offPlan = [PATTERN];
    stub.patternKeys = [PATTERN.key];
    await queueWorkoutCheck(u.id, 77, new Date("2026-12-02T08:00:00Z"));
    const client = fakeClient();
    expect(await submitDueChecks(client, new Date("2026-12-02T09:00:00Z"))).toBe("batch_1");
    const [r] = await rows(u.id);
    expect(r).toMatchObject({ status: "submitted", patterns: { holding: [PATTERN.key], told: [PATTERN.key] } });
    const body = client.created[0] as { requests: { params: { messages: { content: string }[] } }[] };
    const sent = JSON.parse(body.requests[0].params.messages[0].content);
    expect(sent.offPlan).toHaveLength(1);
    expect(sent.offPlan[0]).toMatchObject({ metric: "power", way: "over", out: 2, of: 3, anchor: { kind: "ftp", value: 200 }, lead: "ftp_may_be_low" });
    expect(sent.offPlan[0].sessions[0]).toMatchObject({ actual: 165, plan: "110-148", hr: 125 });
    expect(body.requests[0].params.messages[0].content).not.toContain(PATTERN.key);
  });

  it("a check with nothing new to tell is skipped and still keeps the patterns that hold", async () => {
    const u = await createUser({ role: "admin" });
    stub.sessions = [session({ id: 3, sport: "bike", state: "done", band: "green", loggedSessionId: 77 })];
    stub.patternKeys = [PATTERN.key];
    await queueWorkoutCheck(u.id, 77, new Date("2026-12-02T08:00:00Z"));
    expect(await submitDueChecks(fakeClient(), new Date("2026-12-02T09:00:00Z"))).toBeNull();
    expect((await rows(u.id))[0]).toMatchObject({ status: "skipped", note: "nothing_to_decide", patterns: { holding: [PATTERN.key], told: [] } });
  });

  it("a check that fails at the monthly limit keeps no patterns, so the next one tells them", async () => {
    const u = await createUser({ role: "admin" });
    KEY.limit = 0;
    stub.offPlan = [PATTERN];
    stub.patternKeys = [PATTERN.key];
    await queueWorkoutCheck(u.id, 77, new Date("2026-12-02T08:00:00Z"));
    await submitDueChecks(fakeClient(), new Date("2026-12-02T09:00:00Z"));
    expect((await rows(u.id))[0]).toMatchObject({ status: "failed", note: "monthly_limit", patterns: null });
  });

  describe("queueGarminChecks", () => {
    async function activity(userId: string, filed: boolean) {
      const [a] = await db
        .insert(garminActivities)
        .values({ userId, garminActivityId: Math.floor(Math.random() * 1e9), startTimeLocal: new Date("2026-12-02T07:00:00Z"), activityType: "indoor_cycling", data: {}, filesFetchedAt: filed ? new Date() : null })
        .returning({ id: garminActivities.id });
      return a.id;
    }

    it("queues a ride done on the watch alone once its file is in, once, with no wait", async () => {
      const u = await createUser({ role: "admin", timeZone: "UTC" });
      const now = new Date("2026-12-02T09:00:00Z");
      const waiting = await activity(u.id, false);
      stub.sessions = [session({ id: 3, sport: "bike", state: "done", band: "green", garminActivityId: waiting })];
      await queueGarminChecks(u.id, now);
      expect(await rows(u.id)).toHaveLength(0);

      const filed = await activity(u.id, true);
      stub.sessions = [session({ id: 3, sport: "bike", state: "done", band: "green", garminActivityId: filed })];
      await queueGarminChecks(u.id, now);
      await queueGarminChecks(u.id, new Date("2026-12-02T09:30:00Z"));
      const [r] = await rows(u.id);
      expect(r).toMatchObject({ trigger: "garmin", day: "2026-12-02", status: "queued", triggerRefs: [3] });
      expect(r.dueAt.getTime()).toBe(now.getTime());
      expect(await rows(u.id)).toHaveLength(1);
    });

    it("leaves out a session an app workout logged, a lift, a session not done, and users without the coach", async () => {
      const u = await createUser({ role: "admin", timeZone: "UTC" });
      const filed = await activity(u.id, true);
      stub.sessions = [
        session({ id: 3, sport: "bike", state: "done", garminActivityId: filed, loggedSessionId: 77 }),
        session({ id: 4, sport: null, state: "done", garminActivityId: filed }),
        session({ id: 5, sport: "run", state: "planned", garminActivityId: filed }),
      ];
      await queueGarminChecks(u.id, new Date("2026-12-02T09:00:00Z"));
      expect(await rows(u.id)).toHaveLength(0);

      const plain = await createUser({ timeZone: "UTC" });
      stub.sessions = [session({ id: 6, sport: "bike", state: "done", garminActivityId: await activity(plain.id, true) })];
      await queueGarminChecks(plain.id, new Date("2026-12-02T09:00:00Z"));
      expect(await rows(plain.id)).toHaveLength(0);
    });

    it("a second ride joins the day's check while it waits or closed with no call, not after it went out", async () => {
      const u = await createUser({ role: "admin", timeZone: "UTC" });
      const filed = await activity(u.id, true);
      stub.sessions = [session({ id: 3, sport: "bike", state: "done", garminActivityId: filed })];
      await queueGarminChecks(u.id, new Date("2026-12-02T09:00:00Z"));
      await db.update(coachProposals).set({ status: "skipped", note: "nothing_to_decide" }).where(eq(coachProposals.userId, u.id));
      stub.sessions.push(session({ id: 4, sport: "run", state: "done", garminActivityId: filed }));
      await queueGarminChecks(u.id, new Date("2026-12-02T17:00:00Z"));
      expect((await rows(u.id))[0]).toMatchObject({ status: "queued", triggerRefs: [3, 4], note: null });

      await db.update(coachProposals).set({ status: "submitted" }).where(eq(coachProposals.userId, u.id));
      stub.sessions.push(session({ id: 5, sport: "bike", state: "done", garminActivityId: filed }));
      await queueGarminChecks(u.id, new Date("2026-12-02T19:00:00Z"));
      expect((await rows(u.id))[0]).toMatchObject({ status: "submitted", triggerRefs: [3, 4] });
    });

    it("an open Garmin check is about a done session, so it does not expire as done after all", async () => {
      const u = await createUser({ role: "admin", timeZone: "UTC" });
      await db.insert(coachProposals).values({ userId: u.id, trigger: "garmin", triggerRefs: [3], day: "2026-12-02", status: "open", dueAt: new Date() });
      stub.sessions = [session({ id: 3, sport: "bike", state: "done", band: "green" })];
      await expireProposals(new Date("2026-12-02T20:00:00Z"));
      expect((await rows(u.id))[0].status).toBe("open");
    });
  });
});

describe("expireProposals", () => {
  it("expires an open proposal when its week is over, and keeps one from this week", async () => {
    const u = await createUser({ role: "admin", timeZone: "UTC" });
    const base = { userId: u.id, trigger: "workout" as const, triggerRefs: [1], status: "open" as const, dueAt: new Date() };
    await db.insert(coachProposals).values([{ ...base, day: "2026-11-29" }, { ...base, trigger: "workout", day: "2026-11-30" }]);
    await expireProposals(new Date("2026-12-02T12:00:00Z"));
    expect((await rows(u.id)).map((r) => [r.day, r.status, r.note])).toEqual([
      ["2026-11-29", "expired", "week_over"],
      ["2026-11-30", "open", null],
    ]);
  });

  it("expires a miss proposal when the session is done after all", async () => {
    const u = await createUser({ role: "admin", timeZone: "UTC" });
    await db.insert(coachProposals).values({ userId: u.id, trigger: "missed", triggerRefs: [1], day: "2026-12-02", status: "open", dueAt: new Date() });
    stub.sessions = [session({ id: 1 })];
    await expireProposals(new Date("2026-12-02T23:30:00Z"));
    expect((await rows(u.id))[0].status).toBe("open");
    stub.sessions = [session({ id: 1, state: "done", band: "green", matchedBy: "garmin" })];
    await expireProposals(new Date("2026-12-03T06:00:00Z"));
    expect((await rows(u.id))[0]).toMatchObject({ status: "expired", note: "done_after_all" });
  });
});

describe("caching (section 7, rule 5)", () => {
  it("one check alone has no cache marker; two in one batch share the reference through the cache", async () => {
    const a = await createUser({ role: "admin", timeZone: "UTC" });
    stub.sessions = [session({ id: 1 })];
    await queueMissChecks(new Date("2026-12-02T23:00:00Z"));
    const one = fakeClient();
    await submitDueChecks(one, new Date("2026-12-02T23:01:00Z"));
    type Body = { requests: { params: { system: { cache_control?: unknown }[] } }[] };
    expect((one.created[0] as Body).requests[0].params.system.some((b) => b.cache_control)).toBe(false);

    await db.delete(coachProposals).where(eq(coachProposals.userId, a.id));
    const b = await createUser({ role: "admin", timeZone: "UTC" });
    stub.sessions = [session({ id: 1 }), session({ id: 2 })];
    await queueMissChecks(new Date("2026-12-03T23:00:00Z"));
    const two = fakeClient();
    await submitDueChecks(two, new Date("2026-12-03T23:01:00Z"));
    const sent = (two.created[0] as Body).requests;
    expect(sent).toHaveLength(2);
    for (const r of sent) expect(r.params.system[1].cache_control).toEqual({ type: "ephemeral" });
    expect((await rows(b.id))[0].inputHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a check with the same input as an earlier answer reuses it, with no call and no cost", async () => {
    const u = await createUser({ role: "admin", timeZone: "UTC" });
    stub.sessions = [session({ id: 1 })];
    await queueMissChecks(new Date("2026-12-02T23:00:00Z"));
    const client = fakeClient();
    await submitDueChecks(client, new Date("2026-12-02T23:01:00Z"));
    const [first] = await rows(u.id);
    client.status = "ended";
    client.results = [succeeded(first.id, GOOD)];
    await collectResults(client);

    // The same facts again (a workout check of the same day, here), with the same input.
    await db.insert(coachProposals).values({ userId: u.id, trigger: "missed", triggerRefs: [1], day: "2026-12-03", status: "queued", dueAt: new Date("2026-12-02T00:00:00Z") });
    await submitDueChecks(client, new Date("2026-12-03T23:01:00Z"));
    expect(client.created).toHaveLength(1);
    const again = (await rows(u.id))[1];
    expect(again).toMatchObject({ status: "open", note: "answer_cache", summary: first.summary ?? "You missed the tempo run. Move it to Friday.", inputHash: first.inputHash });
    expect(Number(again.costUsd)).toBe(0);
  });
});

describe("review fixes", () => {
  it("a workout after a check that closed with no call opens it again, with both workouts", async () => {
    const u = await createUser({ role: "admin" });
    await queueWorkoutCheck(u.id, 1, new Date("2026-12-02T08:00:00Z"));
    await db.update(coachProposals).set({ status: "skipped", note: "nothing_to_decide" }).where(eq(coachProposals.userId, u.id));
    await queueWorkoutCheck(u.id, 2, new Date("2026-12-02T18:00:00Z"));
    const [r] = await rows(u.id);
    expect(r).toMatchObject({ status: "queued", note: null, triggerRefs: [1, 2] });
  });

  it("one check whose facts throw fails alone; the others still go out", async () => {
    const bad = await createUser({ role: "admin", timeZone: "UTC" });
    const good = await createUser({ role: "admin", timeZone: "UTC" });
    stub.sessions = [session({ id: 1 })];
    await queueMissChecks(new Date("2026-12-02T23:00:00Z"));
    stub.failUser = bad.id;
    const client = fakeClient();
    expect(await submitDueChecks(client, new Date("2026-12-02T23:01:00Z"))).toBe("batch_1");
    expect((await rows(bad.id))[0]).toMatchObject({ status: "failed", note: "facts_error" });
    expect((await rows(good.id))[0]).toMatchObject({ status: "submitted", batchId: "batch_1" });
  });

  it("the monthly limit counts each check's estimate and the checks still running", async () => {
    const a = await createUser({ role: "admin", timeZone: "UTC" });
    const b = await createUser({ role: "admin", timeZone: "UTC" });
    stub.sessions = [session({ id: 1 })];
    await queueMissChecks(new Date("2026-12-02T23:00:00Z"));
    // $0.12 left, minus one Sonnet check still running ($0.05): room for one more.
    KEY.limit = 0.12;
    const other = await createUser({ role: "admin" });
    await db.insert(coachProposals).values({ userId: other.id, trigger: "workout", triggerRefs: [9], day: "2026-12-01", status: "submitted", batchId: "batch_old", model: "claude-sonnet-5-5", dueAt: new Date() });
    const client = fakeClient();
    await submitDueChecks(client, new Date("2026-12-02T23:01:00Z"));
    const statuses = [...(await rows(a.id)), ...(await rows(b.id))].map((r) => r.status).sort();
    expect(statuses).toEqual(["failed", "submitted"]);
  });

  it("a claim that never got its batch id goes back to the queue after 10 minutes", async () => {
    const u = await createUser({ role: "admin" });
    await db.insert(coachProposals).values({ userId: u.id, trigger: "missed", triggerRefs: [1], day: "2026-12-02", status: "submitted", submittedAt: new Date("2026-12-02T23:01:00Z"), dueAt: new Date() });
    await requeueLostClaims(new Date("2026-12-02T23:05:00Z"));
    expect((await rows(u.id))[0].status).toBe("submitted");
    await requeueLostClaims(new Date("2026-12-02T23:12:00Z"));
    expect((await rows(u.id))[0]).toMatchObject({ status: "queued", submittedAt: null });
  });

  it("a Sunday night proposal lasts through Monday", async () => {
    const u = await createUser({ role: "admin", timeZone: "UTC" });
    await db.insert(coachProposals).values({ userId: u.id, trigger: "missed", triggerRefs: [], day: "2026-12-06", status: "open", dueAt: new Date() });
    await expireProposals(new Date("2026-12-07T07:00:00Z"));
    expect((await rows(u.id))[0].status).toBe("open");
    await expireProposals(new Date("2026-12-08T07:00:00Z"));
    expect((await rows(u.id))[0]).toMatchObject({ status: "expired", note: "week_over" });
  });

  it("a new proposal replaces the user's older open one", async () => {
    const u = await createUser({ role: "admin" });
    const [old] = await db.insert(coachProposals).values({ userId: u.id, trigger: "workout", triggerRefs: [1], day: "2026-12-02", status: "open", dueAt: new Date() }).returning();
    const [next] = await db.insert(coachProposals).values({ userId: u.id, trigger: "missed", triggerRefs: [1], day: "2026-12-02", status: "submitted", batchId: "batch_n", dueAt: new Date() }).returning();
    const client = fakeClient();
    client.status = "ended";
    client.results = [succeeded(next.id, GOOD)];
    await collectResults(client);
    const all = await rows(u.id);
    expect(all.find((r) => r.id === old.id)).toMatchObject({ status: "expired", note: "superseded" });
    expect(all.find((r) => r.id === next.id)?.status).toBe("open");
  });
});

describe("purgeOldProposals", () => {
  it("deletes closed checks older than 180 days and keeps open ones and newer ones", async () => {
    const u = await createUser({ role: "admin" });
    const old = new Date("2026-05-01T00:00:00Z");
    const base = { userId: u.id, trigger: "missed" as const, triggerRefs: [1], dueAt: old };
    await db.insert(coachProposals).values([
      { ...base, day: "2026-05-01", status: "accepted", createdAt: old },
      { ...base, day: "2026-05-02", status: "open", createdAt: old },
      { ...base, day: "2026-11-30", status: "dismissed", createdAt: new Date("2026-11-30T00:00:00Z") },
    ]);
    await purgeOldProposals(new Date("2026-12-05T00:00:00Z"));
    expect((await rows(u.id)).map((r) => r.day)).toEqual(["2026-05-02", "2026-11-30"]);
  });
});

describe("coach push", () => {
  it("an opened proposal sends one push to each device, with the count only and a link to the sheet", async () => {
    const keys = (await import("web-push")).default.generateVAPIDKeys();
    KEY.vapid = { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: "mailto:test@example.com" };
    const u = await createUser({ role: "admin" });
    await db.insert(pushSubscriptions).values({ userId: u.id, endpoint: "https://fcm.googleapis.com/fcm/send/d1", p256dh: "BNcR", auth: "tBHI" });
    const [p] = await db.insert(coachProposals).values({ userId: u.id, trigger: "missed", triggerRefs: [1], day: "2026-12-02", status: "submitted", batchId: "batch_p", dueAt: new Date() }).returning();
    const client = fakeClient();
    client.status = "ended";
    client.results = [succeeded(p.id, GOOD)];
    await collectResults(client);
    expect(sendNotification).toHaveBeenCalledTimes(1);
    const [, body, opts] = sendNotification.mock.calls[0];
    expect(JSON.parse(body as string)).toEqual({ title: "Coach", body: "1 plan change for this week · Tap to review", tag: "coach", url: `/?coach=${p.id}` });
    expect(opts).toMatchObject({ TTL: 43_200, urgency: "normal" });
  });

  it("with push off, a proposal still opens and nothing is sent", async () => {
    const u = await createUser({ role: "admin" });
    await db.insert(pushSubscriptions).values({ userId: u.id, endpoint: "https://fcm.googleapis.com/fcm/send/d2", p256dh: "BNcR", auth: "tBHI" });
    const [p] = await db.insert(coachProposals).values({ userId: u.id, trigger: "missed", triggerRefs: [1], day: "2026-12-02", status: "submitted", batchId: "batch_q", dueAt: new Date() }).returning();
    const client = fakeClient();
    client.status = "ended";
    client.results = [succeeded(p.id, GOOD)];
    await collectResults(client);
    expect(sendNotification).not.toHaveBeenCalled();
    expect((await rows(u.id))[0].status).toBe("open");
  });

  it("with the Coach switch off, a proposal opens and nothing is sent", async () => {
    const keys = (await import("web-push")).default.generateVAPIDKeys();
    KEY.vapid = { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: "mailto:test@example.com" };
    const u = await createUser({ role: "admin" });
    await db.insert(pushSubscriptions).values({ userId: u.id, endpoint: "https://fcm.googleapis.com/fcm/send/d3", p256dh: "BNcR", auth: "tBHI" });
    await db.insert(notificationPrefs).values({ userId: u.id, kind: "coach", enabled: false });
    const [p] = await db.insert(coachProposals).values({ userId: u.id, trigger: "missed", triggerRefs: [1], day: "2026-12-02", status: "submitted", batchId: "batch_r", dueAt: new Date() }).returning();
    const client = fakeClient();
    client.status = "ended";
    client.results = [succeeded(p.id, GOOD)];
    await collectResults(client);
    expect(sendNotification).not.toHaveBeenCalled();
    expect((await rows(u.id))[0].status).toBe("open");
  });

  it("a proposal with no changes sends no push", async () => {
    const keys = (await import("web-push")).default.generateVAPIDKeys();
    KEY.vapid = { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: "mailto:test@example.com" };
    const u = await createUser({ role: "admin" });
    await db.insert(pushSubscriptions).values({ userId: u.id, endpoint: "https://fcm.googleapis.com/fcm/send/d4", p256dh: "BNcR", auth: "tBHI" });
    const [p] = await db.insert(coachProposals).values({ userId: u.id, trigger: "missed", triggerRefs: [1], day: "2026-12-02", status: "submitted", batchId: "batch_s", dueAt: new Date() }).returning();
    const client = fakeClient();
    client.status = "ended";
    client.results = [succeeded(p.id, JSON.stringify({ summary: "Your week is on track.", changes: [] }))];
    await collectResults(client);
    expect(sendNotification).not.toHaveBeenCalled();
  });
});
