import { db } from "@/db";
import { planRevisions, plannedSessions, programs, trainingCycleSlots, trainingCycles } from "@/db/schema";
import { restorePlanRevision, undoPlanChangeSet } from "@/lib/actions/plan-revisions";
import { getActiveCycleForUser } from "@/lib/actions/training-cycles";
import { runChatTool } from "@/lib/coach/chat-tools";
import { applySessionOp } from "@/lib/planned-sessions";
import { and, asc, eq, isNull } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExercise, createProgram, createUser } from "./factories";
import { asUser } from "./setup";

/**
 * Two gaps around one-day program copies (docs/plans/coach-gaps.md, package
 * 1b): a session must not run another session's copy, and restoring one
 * revision of a session must leave it on a live program. The clock is fixed
 * at Thu 2026-11-05 12:00 UTC; the user's zone is UTC.
 */

const TODAY = "2026-11-05";
let me: string;

beforeEach(async () => {
  me = (await createUser({ timeZone: "UTC", enduranceEnabled: true })).id;
  asUser(me);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`));
});

afterEach(() => vi.useRealTimers());

/** A block with an easy 30-minute run on Thu and Fri. */
async function week() {
  const runEx = (await createExercise({ name: `Run ${Math.random()}`, category: "cardio", discipline: "run" })).id;
  const { program } = await createProgram(me, [{ exerciseId: runEx, sets: [{ durationSeconds: 1800, targetReps: null, weightKg: null }] }]);
  const [c] = await db.insert(trainingCycles).values({ userId: me, name: "Block", durationWeeks: 4, status: "active", startDate: "2026-11-02" }).returning();
  await db.insert(trainingCycleSlots).values([4, 5].map((dayOfWeek) => ({ trainingCycleId: c.id, daySlot: 1, dayOfWeek, programId: program.id })));
  await getActiveCycleForUser();
  const rows = await db
    .select()
    .from(plannedSessions)
    .where(and(eq(plannedSessions.cycleId, c.id), isNull(plannedSessions.deletedAt)))
    .orderBy(asc(plannedSessions.date));
  const on = (d: string) => rows.find((r) => r.date === d)!;
  return { cycleId: c.id, template: program.id, thu: on("2026-11-05"), fri: on("2026-11-06") };
}

const ctx = () => ({ userId: me, writer: "user" as const });
const session = async (id: number) => (await db.select().from(plannedSessions).where(eq(plannedSessions.id, id)))[0];
const program = async (id: number) => (await db.select().from(programs).where(eq(programs.id, id)))[0];
const revisionsOf = (id: number) =>
  db
    .select()
    .from(planRevisions)
    .where(and(eq(planRevisions.objectType, "planned_session"), eq(planRevisions.objectId, id)))
    .orderBy(asc(planRevisions.id));
const GONE = "The program this change used was deleted, so it cannot come back.";

describe("one-day copies stay with their own session", () => {
  it("a session cannot be given another session's day copy, in the app or in the coach chat", async () => {
    const { cycleId, thu, fri } = await week();
    const copy = (await applySessionOp(ctx(), { op: "own_day", id: fri.id })).row.programId!;
    expect((await program(copy)).forPlannedSessionId).toBe(fri.id);

    await expect(applySessionOp(ctx(), { op: "change", id: thu.id, programId: copy })).rejects.toThrow(/Program not found/);
    await expect(applySessionOp(ctx(), { op: "add", cycleId, date: "2026-11-07", programId: copy })).rejects.toThrow(/Program not found/);
    expect((await session(thu.id)).programId).toBe(thu.programId);

    const chat = { userId: me, today: TODAY, proposals: [] };
    expect(await runChatTool(chat, "propose_change", { sessionId: thu.id, programId: copy, reason: "Shoes left at the gym" })).toEqual({ error: "No such program." });
    expect(chat.proposals).toHaveLength(0);

    // The session's own copy is still its program.
    await expect(applySessionOp(ctx(), { op: "change", id: fri.id, programId: copy, notes: "Easy" })).resolves.toBeDefined();
  });

  it("restoring one revision of a swapped session drops its copy, and never puts it on a deleted program", async () => {
    const { template, fri } = await week();
    const copy = (await applySessionOp(ctx(), { op: "own_day", id: fri.id })).row.programId!;
    const revs = await db
      .select()
      .from(planRevisions)
      .where(and(eq(planRevisions.objectType, "planned_session"), eq(planRevisions.objectId, fri.id)))
      .orderBy(asc(planRevisions.id));
    const runs = (programId: number) => revs.find((r) => (r.snapshot as { session: { programId: number } }).session.programId === programId)!;

    // Back to the template's program: the copy goes with it.
    expect(await restorePlanRevision({ revisionId: runs(template).id })).toMatchObject({ success: true });
    expect((await session(fri.id)).programId).toBe(template);
    expect((await program(copy)).deletedAt).not.toBeNull();

    // The version that ran the copy is refused now that the copy is gone.
    expect(await restorePlanRevision({ revisionId: runs(copy).id })).toMatchObject({ success: false });
    expect((await session(fri.id)).programId).toBe(template);
  });

  it("a removed session comes back on its program, and never on its deleted copy", async () => {
    const { cycleId, template } = await week();
    const added = (await applySessionOp(ctx(), { op: "add", cycleId, date: "2026-11-07", programId: template })).row;
    const copy = (await applySessionOp(ctx(), { op: "own_day", id: added.id })).row.programId!;
    await applySessionOp(ctx(), { op: "remove", id: added.id });
    expect((await program(copy)).deletedAt).not.toBeNull();
    const revs = await revisionsOf(added.id);
    const runs = (programId: number) => revs.find((r) => (r.snapshot as { session: { programId: number } }).session.programId === programId)!;

    expect(await restorePlanRevision({ revisionId: runs(copy).id })).toEqual({ success: false, error: GONE });
    expect((await session(added.id)).deletedAt).not.toBeNull();

    expect(await restorePlanRevision({ revisionId: runs(template).id })).toMatchObject({ success: true });
    expect(await session(added.id)).toMatchObject({ deletedAt: null, programId: template });
    expect((await program(copy)).deletedAt).not.toBeNull();
  });

  it("an undo whose earlier program was deleted since says why it cannot run", async () => {
    const { cycleId, template } = await week();
    const runEx = (await createExercise({ name: `Run ${Math.random()}`, category: "cardio", discipline: "run" })).id;
    const earlier = (await createProgram(me, [{ exerciseId: runEx, sets: [{ durationSeconds: 1200, targetReps: null, weightKg: null }] }])).program.id;
    const added = (await applySessionOp(ctx(), { op: "add", cycleId, date: "2026-11-07", programId: earlier })).row;
    await applySessionOp(ctx(), { op: "change", id: added.id, programId: template });
    await db.update(programs).set({ deletedAt: new Date() }).where(eq(programs.id, earlier));
    const change = (await revisionsOf(added.id)).at(-1)!;

    expect(await undoPlanChangeSet({ changeSetId: change.changeSetId! })).toEqual({ success: false, error: GONE });
    expect(await session(added.id)).toMatchObject({ deletedAt: null, programId: template });
  });
});
