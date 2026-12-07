import { db } from "@/db";
import { coachMemory, coachProposals, planRevisions, plannedSessions, trainingCycleSlots, trainingCycles } from "@/db/schema";
import { acceptCoachProposal, dismissCoachProposal } from "@/lib/actions/coach-proposals";
import { getAssistantChanges } from "@/lib/actions/plan-revisions";
import { applyCoachChange } from "@/lib/coach/apply";
import { getActiveCycleForUser } from "@/lib/actions/training-cycles";
import { openCoachProposal } from "@/lib/coach/proposals";
import { limitContext } from "@/lib/training-limits";
import { COACH_CHAT_CLIENT_ID, type StoredChange } from "@/lib/utils/coach";
import { and, asc, eq, isNull } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExercise, createProgram, createUser } from "./factories";
import { asUser } from "./setup";

/**
 * Accept and Dismiss of the adaptive coach (docs/plans/adaptive-coach.md,
 * section 3, step 7). The picked changes are written as the assistant with
 * the coach's reason; a change whose target moved on is refused and the
 * others still apply. The clock is fixed at Thu 2026-11-05 12:00 UTC.
 */

const KEY = vi.hoisted(() => ({ value: "sk-ant-test" as string | undefined }));
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  return { ...actual, env: new Proxy(actual.env, { get: (t, p) => (p === "ANTHROPIC_API_KEY" ? KEY.value : Reflect.get(t, p)) }) };
});

const TODAY = "2026-11-05";
let me: string;

beforeEach(async () => {
  KEY.value = "sk-ant-test";
  me = (await createUser({ role: "admin", timeZone: "UTC", enduranceEnabled: true })).id;
  asUser(me, "admin");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`));
});

afterEach(() => vi.useRealTimers());

/** A block with an easy 30-minute run on Thu, Fri and Sat. */
async function week() {
  const runEx = (await createExercise({ name: `Run ${Math.random()}`, category: "cardio", discipline: "run" })).id;
  const { program } = await createProgram(me, [{ exerciseId: runEx, sets: [{ durationSeconds: 1800, targetReps: null, weightKg: null }] }]);
  const [c] = await db.insert(trainingCycles).values({ userId: me, name: "Block", durationWeeks: 4, status: "active", startDate: "2026-11-02" }).returning();
  await db.insert(trainingCycleSlots).values([4, 5, 6].map((dayOfWeek) => ({ trainingCycleId: c.id, daySlot: 1, dayOfWeek, programId: program.id })));
  await getActiveCycleForUser();
  const rows = await db
    .select()
    .from(plannedSessions)
    .where(and(eq(plannedSessions.cycleId, c.id), isNull(plannedSessions.deletedAt)))
    .orderBy(asc(plannedSessions.date));
  const on = (d: string) => rows.find((r) => r.date === d)!;
  return { program, thu: on("2026-11-05"), fri: on("2026-11-06"), sat: on("2026-11-07") };
}

async function proposal(changes: StoredChange[], userId = me) {
  const [p] = await db
    .insert(coachProposals)
    .values({ userId, trigger: "missed", triggerRefs: [], day: TODAY, status: "open", dueAt: new Date(), model: "claude-sonnet-5-5", summary: "You missed the run.", changes, costUsd: "0.0312" })
    .returning();
  return p;
}

describe("acceptCoachProposal", () => {
  it("applies the picked changes as the assistant, refuses a stale one, and leaves the rest", async () => {
    const { thu, fri, sat } = await week();
    const p = await proposal([
      { kind: "move_session", sessionId: thu.id, expectedVersion: thu.version, date: "2026-11-08", position: null, reason: "Rest first." },
      { kind: "skip_session", sessionId: fri.id, expectedVersion: fri.version + 5, reason: "Stale version." },
      { kind: "add_memory", memoryKind: "observation", text: "Left knee sore after runs.", reason: "You named it." },
      { kind: "skip_session", sessionId: sat.id, expectedVersion: sat.version, reason: "Not picked." },
    ]);

    const r = await acceptCoachProposal({ id: p.id, picks: [0, 1, 2] });
    expect(r).toEqual({
      success: true,
      data: {
        outcomes: [
          { status: "applied" },
          { status: "refused", why: "This changed after the coach read it." },
          { status: "applied" },
          { status: "not_picked" },
        ],
      },
    });

    const after = new Map((await db.select().from(plannedSessions).where(eq(plannedSessions.userId, me))).map((s) => [s.id, s]));
    expect(after.get(thu.id)?.date).toBe("2026-11-08");
    expect(after.get(fri.id)?.status).toBe(fri.status);
    expect(after.get(sat.id)?.status).toBe(sat.status);
    expect(await db.select({ text: coachMemory.text }).from(coachMemory).where(eq(coachMemory.userId, me))).toEqual([{ text: "Left knee sore after runs." }]);

    const [rev] = await db
      .select()
      .from(planRevisions)
      .where(and(eq(planRevisions.userId, me), eq(planRevisions.objectType, "planned_session"), eq(planRevisions.objectId, thu.id), eq(planRevisions.writer, "assistant")));
    expect(rev).toMatchObject({ clientId: "adaptive-coach", reason: "Rest first." });

    const [row] = await db.select().from(coachProposals).where(eq(coachProposals.id, p.id));
    expect(row.status).toBe("accepted");
    expect((row.changes as StoredChange[]).map((c) => c.outcome?.status)).toEqual(["applied", "refused", "applied", "not_picked"]);

    // A second tap (another tab) applies nothing.
    expect(await acceptCoachProposal({ id: p.id, picks: [3] })).toEqual({ success: false, error: "This proposal is no longer open." });
    expect((await db.select().from(plannedSessions).where(eq(plannedSessions.id, sat.id)))[0].status).toBe(sat.status);
  });

  it("another user's proposal, a normal user, or no API key gets nothing", async () => {
    const other = await createUser({ role: "admin" });
    const theirs = await proposal([], other.id);
    expect(await acceptCoachProposal({ id: theirs.id, picks: [] })).toEqual({ success: false, error: "This proposal is no longer open." });
    expect(await dismissCoachProposal({ id: theirs.id })).toEqual({ success: false, error: "This proposal is no longer open." });

    const mine = await proposal([]);
    KEY.value = undefined;
    expect(await acceptCoachProposal({ id: mine.id, picks: [] })).toMatchObject({ success: false });
    KEY.value = "sk-ant-test";
    const user = await createUser();
    asUser(user.id);
    expect(await dismissCoachProposal({ id: mine.id })).toMatchObject({ success: false });
    const [row] = await db.select().from(coachProposals).where(eq(coachProposals.id, mine.id));
    expect(row.status).toBe("open");
  });
});

describe("dismissCoachProposal", () => {
  it("closes the proposal and changes nothing", async () => {
    const { thu } = await week();
    const p = await proposal([{ kind: "skip_session", sessionId: thu.id, expectedVersion: thu.version, reason: "Rest." }]);
    expect(await dismissCoachProposal({ id: p.id })).toEqual({ success: true, data: null });
    const [row] = await db.select().from(coachProposals).where(eq(coachProposals.id, p.id));
    expect(row.status).toBe("dismissed");
    expect((await db.select().from(plannedSessions).where(eq(plannedSessions.id, thu.id)))[0].status).toBe(thu.status);
    expect(await openCoachProposal(me, TODAY)).toBeNull();
  });
});

describe("openCoachProposal", () => {
  it("names the sessions and the days in the card", async () => {
    const { program, thu, fri } = await week();
    await db.update(coachProposals).set({ status: "dismissed" }).where(eq(coachProposals.userId, me));
    const [p] = await db
      .insert(coachProposals)
      .values({
        userId: me,
        trigger: "missed",
        triggerRefs: [thu.id],
        day: TODAY,
        status: "open",
        dueAt: new Date(),
        model: "claude-opus-5-5",
        summary: "You missed the run. Move it to Saturday.",
        costUsd: "0.0660",
        changes: [
          { kind: "move_session", sessionId: thu.id, expectedVersion: thu.version, date: "2026-11-07", position: null, reason: "Rest first." },
          { kind: "skip_session", sessionId: fri.id, expectedVersion: fri.version, reason: "Easy day." },
        ],
      })
      .returning();
    expect(await openCoachProposal(me, TODAY)).toEqual({
      id: p.id,
      headline: `Missed today's ${program.name}`,
      meta: "Opus 5.5 · $0.07",
      summary: "You missed the run. Move it to Saturday.",
      changes: [
        { index: 0, title: `Move ${program.name} from Thu to Sat`, detail: null, reason: "Rest first." },
        { index: 1, title: `Skip ${program.name} on Fri`, detail: null, reason: "Easy day." },
      ],
    });
  });
});

/** docs/plans/coach-chat-and-swap.md, B1: the apply code out of Accept, a miss for the chat, and the writers' names. */
describe("applyCoachChange", () => {
  it("writes a miss with its reason as the coach chat, and Changes names both coach writers", async () => {
    const { thu, fri } = await week();
    const p = await proposal([{ kind: "skip_session", sessionId: fri.id, expectedVersion: fri.version, reason: "Easy day." }]);
    await acceptCoachProposal({ id: p.id, picks: [0] });

    await applyCoachChange(me, COACH_CHAT_CLIENT_ID, { kind: "miss_session", sessionId: thu.id, expectedVersion: thu.version, missedReason: "Another sport · Run 58 min", reason: "You ran instead." }, await limitContext(me));

    const [row] = await db.select().from(plannedSessions).where(eq(plannedSessions.id, thu.id));
    expect(row).toMatchObject({ status: "missed", missedReason: "Another sport · Run 58 min" });

    const changes = await getAssistantChanges();
    expect(changes.success && changes.data.map((c) => c.clientName).sort()).toEqual(["Coach chat", "Coach check"]);
  });
});
