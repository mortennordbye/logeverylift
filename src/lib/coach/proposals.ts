/**
 * The adaptive coach's open proposal on Home, and Accept (docs/plans/adaptive-coach.md,
 * section 3, step 7). Server-only. Each picked change is written as the
 * assistant, with the reason the coach gave, so the Changes page shows it and
 * can restore it. Session moves and changes and the volume change run the
 * training limits; a change that breaks one is refused and the others still
 * apply.
 */

import { db } from "@/db";
import { coachProposals, plannedSessions, programs, workoutSessions } from "@/db/schema";
import { addCoachMemory } from "@/lib/coach-memory";
import { setCycleVolume } from "@/lib/cycle-volume";
import { assistantContext } from "@/lib/mcp/revisions";
import { PlanConflictError, PlanNotFoundError, PlanStateError } from "@/lib/plan-revisions";
import { applySessionOp } from "@/lib/planned-sessions";
import { LimitRefusedError, NO_OVERRIDE, limitContext, type LimitContext } from "@/lib/training-limits";
import {
  coachChangeTitle,
  coachHeadline,
  modelLabel,
  type ChangeOutcome,
  type CoachCardView,
  type CoachChange,
  type SessionName,
  type StoredChange,
} from "@/lib/utils/coach";
import { and, desc, eq, inArray } from "drizzle-orm";

/** The client id on the coach's revisions. */
export const COACH_CLIENT_ID = "adaptive-coach";

async function sessionNames(userId: string, ids: number[]): Promise<Map<number, SessionName>> {
  if (!ids.length) return new Map();
  // plan-read: includes deleted (a proposal names a session even after it was removed)
  const rows = await db
    .select({ id: plannedSessions.id, date: plannedSessions.date, label: plannedSessions.label, program: programs.name })
    .from(plannedSessions)
    .leftJoin(programs, eq(programs.id, plannedSessions.programId))
    .where(and(eq(plannedSessions.userId, userId), inArray(plannedSessions.id, ids)));
  return new Map(rows.map((r) => [r.id, { name: r.label ?? r.program ?? "Session", date: r.date }]));
}

async function programNames(userId: string, ids: number[]): Promise<Map<number, string>> {
  if (!ids.length) return new Map();
  // plan-read: includes deleted (a proposal names a program even after it was removed)
  const rows = await db
    .select({ id: programs.id, name: programs.name })
    .from(programs)
    .where(and(eq(programs.userId, userId), inArray(programs.id, ids)));
  return new Map(rows.map((r) => [r.id, r.name]));
}

async function workoutNames(userId: string, ids: number[]): Promise<string[]> {
  if (!ids.length) return [];
  // plan-read: includes deleted (the finished workout keeps its program's name)
  const rows = await db
    .select({ id: workoutSessions.id, name: programs.name })
    .from(workoutSessions)
    .leftJoin(programs, eq(programs.id, workoutSessions.programId))
    .where(and(eq(workoutSessions.userId, userId), inArray(workoutSessions.id, ids)));
  return ids.flatMap((id) => rows.find((r) => r.id === id)?.name ?? []);
}

/** The newest open proposal as the Home card shows it, or null. Call only for a user with the coach. */
export async function openCoachProposal(userId: string, today: string): Promise<CoachCardView | null> {
  const [p] = await db
    .select()
    .from(coachProposals)
    .where(and(eq(coachProposals.userId, userId), eq(coachProposals.status, "open")))
    .orderBy(desc(coachProposals.id))
    .limit(1);
  if (!p) return null;
  const changes = (p.changes ?? []) as StoredChange[];
  const sessionIds = changes.flatMap((c) => ("sessionId" in c ? [c.sessionId] : []));
  if (p.trigger !== "workout") sessionIds.push(...p.triggerRefs);
  const programIds = changes.flatMap((c) => (c.kind === "change_session" && c.programId != null ? [c.programId] : []));
  const [sessions, progs, workouts] = await Promise.all([
    sessionNames(userId, [...new Set(sessionIds)]),
    programNames(userId, [...new Set(programIds)]),
    p.trigger === "workout" ? workoutNames(userId, p.triggerRefs) : Promise.resolve([]),
  ]);
  const names = p.trigger === "workout" ? workouts : p.triggerRefs.flatMap((id) => sessions.get(id)?.name ?? []);
  const model = modelLabel(p.model);
  const cost = p.note === "answer_cache" ? "no cost" : `$${Number(p.costUsd ?? 0).toFixed(2)}`;
  return {
    id: p.id,
    headline: coachHeadline(p.trigger, p.day, names, today),
    meta: [model, cost].filter(Boolean).join(" · "),
    summary: p.summary ?? "",
    changes: changes.map((c, index) => ({ index, ...coachChangeTitle(c, sessions, progs), reason: c.reason })),
  };
}

/** The text a refused change shows in the sheet. Null: not a refusal the user can act on. */
function refusal(e: unknown): string | null {
  if (e instanceof LimitRefusedError) return e.blocking.map((b) => b.message).join(" ");
  if (e instanceof PlanConflictError) return "This changed after the coach read it.";
  if (e instanceof PlanNotFoundError) return "This is no longer in your plan.";
  if (e instanceof PlanStateError) return e.message;
  return null;
}

async function applyChange(userId: string, c: CoachChange, lc: LimitContext): Promise<void> {
  const ctx = assistantContext(userId, COACH_CLIENT_ID, c.reason);
  const limits = { lc, override: NO_OVERRIDE };
  switch (c.kind) {
    case "move_session":
      await applySessionOp(ctx, { op: "move", id: c.sessionId, date: c.date, position: c.position ?? undefined, expectedVersion: c.expectedVersion }, limits);
      return;
    case "skip_session":
      await applySessionOp(ctx, { op: "skip", id: c.sessionId, expectedVersion: c.expectedVersion });
      return;
    case "change_session":
      await applySessionOp(
        ctx,
        { op: "change", id: c.sessionId, programId: c.programId ?? undefined, label: c.label ?? undefined, notes: c.notes ?? undefined, expectedVersion: c.expectedVersion },
        limits,
      );
      return;
    case "set_volume":
      await setCycleVolume(ctx, { cycleId: c.cycleId, pct: c.pct, expectedVersion: c.expectedVersion, note: `Set by the coach: ${c.reason}` }, NO_OVERRIDE);
      return;
    case "add_memory":
      await addCoachMemory(ctx, { kind: c.memoryKind, text: c.text });
      return;
  }
}

export class ProposalClosedError extends Error {}

/**
 * Accept: claim the open proposal, apply the picked changes in order, store
 * each outcome. A refused change does not stop the others. Throws
 * ProposalClosedError when the proposal is not open (or not the user's).
 */
export async function acceptProposal(userId: string, id: number, picks: number[]): Promise<ChangeOutcome[]> {
  const [p] = await db
    .update(coachProposals)
    .set({ status: "accepted", decidedAt: new Date() })
    .where(and(eq(coachProposals.id, id), eq(coachProposals.userId, userId), eq(coachProposals.status, "open")))
    .returning();
  if (!p) throw new ProposalClosedError("This proposal is no longer open.");
  const changes = (p.changes ?? []) as StoredChange[];
  let lc: LimitContext;
  try {
    lc = await limitContext(userId);
  } catch (e) {
    await db.update(coachProposals).set({ status: "open", decidedAt: null }).where(eq(coachProposals.id, id));
    throw e;
  }
  const outcomes: ChangeOutcome[] = [];
  for (const [i, c] of changes.entries()) {
    if (!picks.includes(i)) {
      outcomes.push({ status: "not_picked" });
      continue;
    }
    try {
      await applyChange(userId, c, lc);
      outcomes.push({ status: "applied" });
    } catch (e) {
      const why = refusal(e);
      if (why === null) console.error("[acceptProposal] change_failed", { id, index: i, kind: c.kind, error: e instanceof Error ? e.name : "unknown" });
      outcomes.push({ status: "refused", why: why ?? "This change could not be saved." });
    }
  }
  await db
    .update(coachProposals)
    .set({ changes: changes.map((c, i) => ({ ...c, outcome: outcomes[i] })) })
    .where(eq(coachProposals.id, id));
  return outcomes;
}

/** Dismiss: nothing changes. Returns false when the proposal was not open. */
export async function dismissProposal(userId: string, id: number): Promise<boolean> {
  const rows = await db
    .update(coachProposals)
    .set({ status: "dismissed", decidedAt: new Date() })
    .where(and(eq(coachProposals.id, id), eq(coachProposals.userId, userId), eq(coachProposals.status, "open")))
    .returning({ id: coachProposals.id });
  return rows.length > 0;
}
