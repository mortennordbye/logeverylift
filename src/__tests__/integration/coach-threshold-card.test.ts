/**
 * The coach chat's threshold card (docs/plans/coach-gaps.md, package 4b,
 * decision D5) against a real database. Cards are made through the chat tool
 * and stored on a turn as the chat stores them, then applied through the
 * Server Action. The clock is fixed at Thu 2026-11-05 12:00 UTC. Made-up
 * values only.
 */
import { db } from "@/db";
import {
  athleteThresholds,
  coachChatTurns,
  coachChats,
  garminActivities,
  garminActivityMetrics,
  garminActivityStreams,
  garminConnections,
  planRevisions,
  plannedSessions,
  trainingCycleSlots,
  trainingCycles,
} from "@/db/schema";
import { applyChatProposal } from "@/lib/actions/coach-chat";
import { getAssistantChanges, undoPlanChangeSet } from "@/lib/actions/plan-revisions";
import { getActiveCycleForUser } from "@/lib/actions/training-cycles";
import { deleteThresholdValue } from "@/lib/actions/athlete-profile";
import { addThreshold, listDeletedThresholds, listThresholds, syncGarminThreshold } from "@/lib/athlete-profile";
import { restoreRevision } from "@/lib/plan-revisions";
import { acceptProposal, listOpenProposals, proposeThreshold } from "@/lib/threshold-proposals";
import { runChatTool, type ToolContext } from "@/lib/coach/chat-tools";
import type { ChatProposal } from "@/lib/utils/coach-chat";
import { currentThresholds } from "@/lib/utils/thresholds";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExercise, createStepProgram, createUser } from "./factories";
import { asUser } from "./setup";

// Garmin is on for admins only when the key is set; the chat needs a key.
vi.mock("@/lib/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  return {
    ...actual,
    env: new Proxy(actual.env, {
      get: (t, k) => (k === "GARMIN_KEY_ENCRYPTION_KEY" ? "k" : k === "ANTHROPIC_API_KEY" ? "sk-ant-test" : k === "COACH_CHAT_MONTHLY_USD" ? 20 : Reflect.get(t, k)),
    }),
  };
});

const TODAY = "2026-11-05";
const MIN = 60;
let me: string;
let other: string;
let bikeEx: number;

beforeEach(async () => {
  me = (await createUser({ role: "admin", timeZone: "UTC", enduranceEnabled: true })).id;
  other = (await createUser({ role: "admin", timeZone: "UTC", enduranceEnabled: true })).id;
  asUser(me, "admin");
  bikeEx = (await createExercise({ name: `Bike ${Math.random()}`, category: "cardio", discipline: "bike" })).id;
  await db.insert(garminConnections).values([
    { userId: me, encryptedKey: "x", lastSyncedAt: new Date() },
    { userId: other, encryptedKey: "x", lastSyncedAt: new Date() },
  ]);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`));
});

afterEach(() => vi.useRealTimers());

/** A Garmin activity with its computed metrics (best efforts, NP, HR). */
async function activity(userId: string, id: number, o: { date?: string; type?: string; seconds?: number; best20?: number; np?: number; hr?: number; hr30?: number } = {}) {
  const date = o.date ?? "2026-11-01";
  const start = new Date(`${date}T07:00:00Z`);
  const type = o.type ?? "indoor_cycling";
  const seconds = o.seconds ?? 62 * MIN;
  await db.insert(garminActivities).values({ userId, garminActivityId: id, startTimeLocal: start, activityType: type, data: { duration: seconds, distance: 0, averageHR: o.hr ?? 131 } });
  await db.insert(garminActivityMetrics).values({
    userId,
    garminActivityId: id,
    modelVersion: 5,
    sport: type.includes("running") ? "run" : "bike",
    day: date,
    load: 60,
    loadMethod: "power",
    metrics: { durationS: seconds, avgHr: o.hr ?? 131, np: o.np ?? null, indoor: type.includes("indoor"), efforts: { power: o.best20 ? { 1200: o.best20 } : {}, speed: {}, distance: {}, vo2: null, hr30: o.hr30 ?? null, dynamics: [] } },
  });
}

const ctx = (): ToolContext => ({ userId: me, today: TODAY, proposals: [] });

async function onTurn(userId: string, proposals: ChatProposal[]): Promise<number> {
  const [chat] = await db.insert(coachChats).values({ userId }).returning();
  const [t] = await db.insert(coachChatTurns).values({ chatId: chat.id, userId, role: "assistant", status: "done", text: "", proposals }).returning();
  return t.id;
}

const propose = (input: Record<string, unknown>, c: ToolContext = ctx()) => runChatTool(c, "propose_threshold", { reason: "Two steady rides at a low heart rate.", ...input }) as Promise<Record<string, unknown>>;

/** Make a card and store it on a turn. Throws when the tool refuses. */
async function card(input: Record<string, unknown>) {
  const c = ctx();
  const out = await propose(input, c);
  if ("error" in out) throw new Error(JSON.stringify(out));
  return { out, proposal: c.proposals[0], turnId: await onTurn(me, c.proposals) };
}

const rowsOf = (userId: string) => db.select().from(athleteThresholds).where(eq(athleteThresholds.userId, userId)).orderBy(asc(athleteThresholds.id));
const ftpNow = async () => currentThresholds(await listThresholds(me)).ftp ?? null;

describe("the threshold card", () => {
  it("shows the rides and the current value, writes a coach value as the coach chat on Apply, and Undo in Changes gives the value from before", async () => {
    await db.insert(athleteThresholds).values({ userId: me, kind: "ftp", value: 190, measuredOn: "2026-10-20", source: "garmin" });
    // Two programs on FTP, one on heart rate only.
    await createStepProgram(me, bikeEx, { v: 2, sport: "bike", name: "Z2", steps: [{ type: "work", end: { type: "time", seconds: 60 * MIN }, target: { metric: "power", anchor: "ftp", low: 60, high: 70 } }] });
    await createStepProgram(me, bikeEx, { v: 2, sport: "bike", name: "Tempo", steps: [{ type: "work", end: { type: "time", seconds: 40 * MIN }, target: { metric: "power", anchor: "ftp", zone: 3 } }] });
    await createStepProgram(me, bikeEx, { v: 2, sport: "bike", name: "HR ride", steps: [{ type: "work", end: { type: "time", seconds: 40 * MIN }, target: { metric: "hr", anchor: "lthr", zone: 2 } }] });
    await activity(me, 7001, { date: "2026-11-01", best20: 214, np: 182 });
    await activity(me, 7002, { date: "2026-10-25", type: "road_biking", seconds: 95 * MIN, np: 176, hr: 128 });

    const { out, proposal, turnId } = await card({ kind: "ftp", value: 203.4, activityIds: [7001, 7002] });
    expect(proposal.title).toBe("FTP becomes 203 W");
    expect(proposal.lines).toEqual({
      scope: "Every program that uses FTP. 2 programs get new targets.",
      steps: [
        { lead: "25 Oct", text: "Ride · 95 min · NP 176 W · HR 128" },
        { lead: "1 Nov", text: "Indoor ride · 62 min · best 20 min 214 W · NP 182 W · HR 131" },
      ],
      data: ["Before 190 W · Garmin estimate · 20 Oct."],
      warning: { label: "Garmin", text: "does not change FTP after this. The sync only replaces a value Garmin set." },
    });
    expect(proposal.change).toMatchObject({ kind: "set_threshold", thresholdKind: "ftp", value: 203, current: { value: 190 } });
    expect(out).toMatchObject({ proposed: "FTP becomes 203 W", data: { evidence: ["25 Oct Ride · 95 min · NP 176 W · HR 128", "1 Nov Indoor ride · 62 min · best 20 min 214 W · NP 182 W · HR 131"] } });
    // A proposal changes nothing.
    expect(await rowsOf(me)).toHaveLength(1);

    expect(await applyChatProposal({ turnId, index: 0 })).toEqual({ success: true, data: { outcome: { status: "applied" } } });
    expect(await ftpNow()).toMatchObject({ value: 203, source: "coach", measuredOn: TODAY });
    const [rev] = await db.select().from(planRevisions).where(and(eq(planRevisions.userId, me), eq(planRevisions.objectType, "threshold"))).orderBy(asc(planRevisions.id));
    expect(rev).toMatchObject({ action: "create", writer: "assistant", reason: "Two steady rides at a low heart rate." });

    // The Garmin sync replaces only a current garmin row: the coach value stays (D5).
    await syncGarminThreshold(me, "ftp", 195, TODAY);
    expect(await ftpNow()).toMatchObject({ value: 203, source: "coach" });

    const changes = await getAssistantChanges();
    expect(changes.success && changes.data.map((c) => [c.clientName, c.undone, c.objects.map((o) => [o.name, o.changes])])).toEqual([["Coach chat", false, [["FTP", ["FTP 190 → 203 W · coach · 5 Nov"]]]]]);
    expect((await undoPlanChangeSet({ changeSetId: changes.success ? changes.data[0].changeSetId : "" })).success).toBe(true);
    expect(await ftpNow()).toMatchObject({ value: 190, source: "garmin", measuredOn: "2026-10-20" });
    const after = await getAssistantChanges();
    expect(after.success && after.data.map((c) => c.undone)).toEqual([true]);
    // The undone coach value is not a value the user deleted: Recently deleted does not list it.
    expect(await listDeletedThresholds(me)).toEqual([]);
    const [mine] = await db.insert(athleteThresholds).values({ userId: me, kind: "lthr_bike", value: 160, measuredOn: "2026-10-20", source: "manual", deletedAt: new Date() }).returning();
    expect((await listDeletedThresholds(me)).map((r) => r.id)).toEqual([mine.id]);
  });

  it("keeps a value the user deleted in Recently deleted after Undo of an assistant's restore of it (code review of #327)", async () => {
    const [mine] = await db.insert(athleteThresholds).values({ userId: me, kind: "ftp", value: 190, measuredOn: "2026-10-20", source: "manual" }).returning();
    expect((await deleteThresholdValue({ id: mine.id })).success).toBe(true);
    const [rev] = await db.select().from(planRevisions).where(and(eq(planRevisions.objectType, "threshold"), eq(planRevisions.objectId, mine.id))).orderBy(desc(planRevisions.id)).limit(1);
    await restoreRevision({ userId: me, writer: "assistant", reason: "x", changeSetId: "mcp-restore-1" }, rev.id);
    expect(await listDeletedThresholds(me)).toEqual([]);
    expect((await undoPlanChangeSet({ changeSetId: "mcp-restore-1" })).success).toBe(true);
    expect((await listDeletedThresholds(me)).map((r) => r.id)).toEqual([mine.id]);
  });

  it("names a replaced value in Changes only when the added value becomes current (code review of #327, round 2)", async () => {
    await db.insert(athleteThresholds).values({ userId: me, kind: "ftp", value: 210, measuredOn: "2026-11-01", source: "manual" });
    const added = (measuredOn: string, value: number) =>
      addThreshold({ userId: me, writer: "assistant", reason: "x", changeSetId: `mcp-${measuredOn}` }, { kind: "ftp", value, measuredOn, source: "manual" });
    const replacedOf = async (changeSetId: string) =>
      ((await db.select().from(planRevisions).where(eq(planRevisions.changeSetId, changeSetId)))[0].snapshot as { replaced?: unknown }).replaced;
    // Dated before the current 210 W: 210 W stays current, nothing is replaced.
    await added("2026-10-10", 190);
    expect(await replacedOf("mcp-2026-10-10")).toBeNull();
    // Dated after it: 220 W is current and replaces 210 W.
    await added("2026-11-03", 220);
    expect(await replacedOf("mcp-2026-11-03")).toEqual({ value: 210 });
  });

  it("proposes a first value when none is set", async () => {
    await activity(me, 7101, { type: "running", hr: 150, hr30: 171 });
    const { proposal } = await card({ kind: "lthr_run", value: 171, activityIds: [7101] });
    expect(proposal.title).toBe("Run threshold HR becomes 171 bpm");
    expect(proposal.lines?.data).toEqual(["Not set before."]);
    expect(proposal.lines?.scope).toBe("Every program that uses run threshold HR. No program uses it now.");
    expect(proposal.lines?.steps).toEqual([{ lead: "1 Nov", text: "Run · 62 min · HR 150 · hardest 30 min HR 171" }]);
    expect((await applyChatProposal({ turnId: await onTurn(me, [proposal]), index: 0 })).success).toBe(true);
    expect(currentThresholds(await listThresholds(me)).lthr_run).toMatchObject({ value: 171, source: "coach" });
  });

  it("refuses at Apply when the current value changed after the card, and writes nothing", async () => {
    const [g] = await db.insert(athleteThresholds).values({ userId: me, kind: "ftp", value: 190, measuredOn: TODAY, source: "garmin" }).returning();
    await activity(me, 7201, { best20: 214 });
    const a = await card({ kind: "ftp", value: 203, activityIds: [7201] });
    // The Garmin sync updates its own row of today in place.
    await syncGarminThreshold(me, "ftp", 194, TODAY);
    expect((await rowsOf(me)).map((r) => [r.id, r.value])).toEqual([[g.id, 194]]);
    expect(await applyChatProposal({ turnId: a.turnId, index: 0 })).toEqual({
      success: true,
      data: { outcome: { status: "refused", why: "Your FTP changed after this card. Ask the coach for a new one." } },
    });
    expect((await rowsOf(me)).map((r) => [r.id, r.value])).toEqual([[g.id, 194]]);

    // A value typed in after the card: a new current row.
    const b = await card({ kind: "ftp", value: 203, activityIds: [7201] });
    await db.insert(athleteThresholds).values({ userId: me, kind: "ftp", value: 200, measuredOn: TODAY, source: "manual" });
    expect(await applyChatProposal({ turnId: b.turnId, index: 0 })).toMatchObject({ data: { outcome: { status: "refused" } } });
    expect(await ftpNow()).toMatchObject({ value: 200, source: "manual" });
    expect(await db.select().from(planRevisions).where(and(eq(planRevisions.userId, me), eq(planRevisions.writer, "assistant")))).toEqual([]);

    // A first value set after a card that showed none.
    const c = await card({ kind: "lthr_bike", value: 158, activityIds: [7201] });
    await db.insert(athleteThresholds).values({ userId: me, kind: "lthr_bike", value: 155, measuredOn: TODAY, source: "manual" });
    expect(await applyChatProposal({ turnId: c.turnId, index: 0 })).toMatchObject({ data: { outcome: { status: "refused", why: "Your bike threshold HR changed after this card. Ask the coach for a new one." } } });
  });

  it("refuses the value it already is, and goes back to the model with no card", async () => {
    await db.insert(athleteThresholds).values({ userId: me, kind: "ftp", value: 203, measuredOn: "2026-10-20", source: "test" });
    await activity(me, 7301, { best20: 214 });
    const c = ctx();
    expect(await propose({ kind: "ftp", value: 203.2, activityIds: [7301] }, c)).toEqual({ error: "FTP is already 203 W. It needs no change." });
    expect(await propose({ kind: "ftp", value: 900, activityIds: [7301] }, c)).toEqual({ error: "FTP must be between 50 W and 600 W" });
    expect(c.proposals).toEqual([]);
  });

  it("needs rides or tests of the value's sport from the last 90 days, with the numbers it rests on", async () => {
    await activity(me, 7401, { type: "running", hr: 150 });
    await activity(me, 7402, { date: "2026-07-01", best20: 214 });
    await activity(me, 7403, { hr: 130 });
    expect(await propose({ kind: "ftp", value: 203 })).toEqual({
      error: "Name 1 to 5 rides, runs or tests the value comes from: activityIds from get_garmin_activities, sessionIds of done sessions from get_sessions.",
    });
    expect(await propose({ kind: "ftp", value: 203, activityIds: [7401, 7402, 7403] })).toEqual({
      error: "The card cannot rest on these rides or tests.",
      problems: ["Garmin activity 7401 is not a ride.", "Garmin activity 7402 is from 2026-07-01, outside the last 90 days.", "The indoor ride of 2026-11-01 has no power numbers."],
    });
  });

  it("reads only the user's own activities and sessions, and applies only the user's own cards", async () => {
    await activity(other, 7501, { best20: 214 });
    const [c] = await db.insert(trainingCycles).values({ userId: other, name: "Theirs", durationWeeks: 4, status: "active", startDate: "2026-11-02" }).returning();
    const [s] = await db.insert(plannedSessions).values({ userId: other, cycleId: c.id, date: "2026-11-03", position: 1 }).returning();
    expect(await propose({ kind: "ftp", value: 203, activityIds: [7501], sessionIds: [s.id] })).toEqual({
      error: "The card cannot rest on these rides or tests.",
      problems: ["No Garmin activity 7501.", `No session ${s.id}.`],
    });

    // Another user's turn cannot be applied from this session.
    await activity(other, 7502, { best20: 214 });
    const theirs = ctx();
    theirs.userId = other;
    expect(await runChatTool(theirs, "propose_threshold", { kind: "ftp", value: 203, activityIds: [7502], reason: "x" })).toHaveProperty("proposed");
    const turnId = await onTurn(other, theirs.proposals);
    expect(await applyChatProposal({ turnId, index: 0 })).toMatchObject({ success: false });
    expect(await rowsOf(other)).toEqual([]);
  });

  it("rests on a done session's step check: its work time, power and heart rate", async () => {
    const ride = (await createStepProgram(me, bikeEx, { v: 2, sport: "bike", name: "Tempo", steps: [{ type: "work", end: { type: "time", seconds: 60 * MIN }, target: { metric: "power", anchor: "ftp", low: 76, high: 90 } }] })).program.id;
    await db.insert(athleteThresholds).values({ userId: me, kind: "ftp", value: 190, measuredOn: "2026-10-01", source: "test" });
    const [cy] = await db.insert(trainingCycles).values({ userId: me, name: "Block", durationWeeks: 4, status: "active", startDate: "2026-11-02" }).returning();
    await db.insert(trainingCycleSlots).values({ trainingCycleId: cy.id, dayOfWeek: 2, daySlot: 1, programId: ride, label: "Tempo ride" });
    await getActiveCycleForUser();
    const [tue] = await db.select().from(plannedSessions).where(and(eq(plannedSessions.cycleId, cy.id), eq(plannedSessions.date, "2026-11-03"), isNull(plannedSessions.deletedAt)));
    // The ride on Garmin, done on Tuesday: 60 min at 172 W and HR 138.
    const start = new Date("2026-11-03T07:00:00Z");
    const n = 60 * MIN;
    await db.insert(garminActivities).values({
      userId: me,
      garminActivityId: 7601,
      startTimeLocal: start,
      activityType: "indoor_cycling",
      data: { activityId: 7601, activityName: "Ride", startTimeGMT: start.toISOString().slice(0, 19).replace("T", " "), duration: n, elapsedDuration: n, distance: 0 },
      filesFetchedAt: new Date(),
    });
    await db.insert(garminActivityStreams).values({
      userId: me,
      garminActivityId: 7601,
      parserVersion: 3,
      sport: "cycling",
      subSport: "indoor_cycling",
      streams: { t: Array.from({ length: n }, (_, i) => i), power: Array(n).fill(172), hr: Array(n).fill(138), cadence: Array(n).fill(85), distance: Array(n).fill(0) },
      laps: [{ startTime: start.toISOString(), totalElapsedTime: n, totalTimerTime: n }],
      sets: [],
      timeInZone: [],
      session: { startTime: start.toISOString(), totalElapsedTime: n },
      lengths: [],
      events: [],
    });
    const { proposal } = await card({ kind: "ftp", value: 200, sessionIds: [tue.id] });
    expect(proposal.lines?.steps).toEqual([{ lead: "3 Nov", text: "Tempo ride · work 60 min · 172 W · HR 138" }]);
    expect(proposal.lines?.scope).toBe("Every program that uses FTP. 1 program gets new targets.");
  });

  it("refuses at Apply when a value dated after today stays current, and writes nothing", async () => {
    const [later] = await db.insert(athleteThresholds).values({ userId: me, kind: "ftp", value: 210, measuredOn: "2026-11-20", source: "manual" }).returning();
    await activity(me, 7501, { best20: 214 });
    const a = await card({ kind: "ftp", value: 203, activityIds: [7501] });
    expect(await applyChatProposal({ turnId: a.turnId, index: 0 })).toEqual({
      success: true,
      data: { outcome: { status: "refused", why: "Your FTP has a value dated after today, so this value would not be used." } },
    });
    expect((await rowsOf(me)).map((r) => r.id)).toEqual([later.id]);
    expect(await db.select().from(planRevisions).where(and(eq(planRevisions.userId, me), eq(planRevisions.writer, "assistant")))).toEqual([]);
  });

  it("closes an open MCP proposal of the same kind on Apply, so a later Accept cannot write over the card", async () => {
    await db.insert(athleteThresholds).values({ userId: me, kind: "ftp", value: 190, measuredOn: "2026-10-20", source: "garmin" });
    const { proposal: ftpProposal } = await proposeThreshold(me, { kind: "ftp", value: 195, reason: "An older estimate" });
    const { proposal: hrProposal } = await proposeThreshold(me, { kind: "lthr_bike", value: 158, reason: "Another kind" });
    await activity(me, 7601, { best20: 214 });
    const a = await card({ kind: "ftp", value: 203, activityIds: [7601] });
    expect(await applyChatProposal({ turnId: a.turnId, index: 0 })).toMatchObject({ data: { outcome: { status: "applied" } } });
    expect((await listOpenProposals(me)).map((p) => p.id)).toEqual([hrProposal.id]);
    await expect(acceptProposal(me, ftpProposal.id)).rejects.toThrow("This proposal is no longer open");
    expect(await ftpNow()).toMatchObject({ value: 203, source: "coach" });
  });
});
