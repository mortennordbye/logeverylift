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
import { applyCoachChange, refusalText } from "@/lib/coach/apply";
import { limitContext, type LimitContext } from "@/lib/training-limits";
import {
  coachChangeTitle,
  coachHeadline,
  modelLabel,
  COACH_CLIENT_ID,
  type ChangeOutcome,
  type CoachCardView,
  type SessionName,
  type StoredChange,
} from "@/lib/utils/coach";
import { and, desc, eq, inArray } from "drizzle-orm";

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
      await applyCoachChange(userId, COACH_CLIENT_ID, c, lc);
      outcomes.push({ status: "applied" });
    } catch (e) {
      const why = refusalText(e);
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
