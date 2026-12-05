import { db } from "@/db";
import { coachProposals } from "@/db/schema";
import { completeWorkoutSession } from "@/lib/actions/workout-sessions";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSession, createUser } from "./factories";
import { asUser } from "./setup";

/**
 * Finishing a workout queues the adaptive coach's check (docs/plans/adaptive-coach.md,
 * section 3, step 1), only for an admin with the API key set, and the finish
 * never fails because of the coach.
 */

const KEY = vi.hoisted(() => ({ value: "sk-ant-test" as string | undefined }));
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  return { ...actual, env: new Proxy(actual.env, { get: (t, p) => (p === "ANTHROPIC_API_KEY" ? KEY.value : Reflect.get(t, p)) }) };
});

beforeEach(() => {
  KEY.value = "sk-ant-test";
});

async function proposalsOf(userId: string) {
  return db.select().from(coachProposals).where(eq(coachProposals.userId, userId));
}

describe("completeWorkoutSession and the adaptive coach", () => {
  it("an admin's finished workout queues one coach check", async () => {
    const u = await createUser({ role: "admin" });
    asUser(u.id, "admin");
    const s = await createSession(u.id, null);
    const r = await completeWorkoutSession({ sessionId: s.id });
    expect(r.success).toBe(true);
    const rows = await proposalsOf(u.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ trigger: "workout", status: "queued", triggerRefs: [s.id] });
  });

  it("finishing the same workout again does not queue it twice", async () => {
    const u = await createUser({ role: "admin" });
    asUser(u.id, "admin");
    const s = await createSession(u.id, null);
    await completeWorkoutSession({ sessionId: s.id });
    await completeWorkoutSession({ sessionId: s.id });
    expect((await proposalsOf(u.id))[0].triggerRefs).toEqual([s.id]);
  });

  it("a normal user's workout, or one with no API key, queues nothing", async () => {
    const user = await createUser();
    asUser(user.id);
    const s1 = await createSession(user.id, null);
    expect((await completeWorkoutSession({ sessionId: s1.id })).success).toBe(true);
    expect(await proposalsOf(user.id)).toHaveLength(0);

    KEY.value = undefined;
    const admin = await createUser({ role: "admin" });
    asUser(admin.id, "admin");
    const s2 = await createSession(admin.id, null);
    expect((await completeWorkoutSession({ sessionId: s2.id })).success).toBe(true);
    expect(await proposalsOf(admin.id)).toHaveLength(0);
  });
});
