/**
 * Reads the coach uses: the MCP tools (src/lib/mcp/tools) and the in-app
 * coach chat (docs/plans/coach-chat-and-swap.md, B1) call the same functions,
 * so both see the same numbers. Server-only. Each takes the user id from its
 * caller's session, never from the model.
 */

import { db } from "@/db";
import { trainingCycles } from "@/db/schema";
import { enduranceEnabledFor } from "@/lib/endurance";
import { getActivitiesData } from "@/lib/garmin/queries";
import { liveCycles, liveSlotProgram } from "@/lib/plan-live";
import { startDueScheduledCycle } from "@/lib/plan-revisions";
import { countTouchedFuture, listPlanned } from "@/lib/planned-sessions";
import { readinessSwapFor } from "@/lib/readiness-swap";
import { moveSuggestion } from "@/lib/session-answers";
import { sessionCompliance, thresholdValues } from "@/lib/session-compliance";
import { raceForCycle } from "@/lib/seasons";
import { appSessionLoads, type SessionLoadRow } from "@/lib/training-load";
import { heavyLegsNotes, syncLimitWarnings } from "@/lib/training-limits";
import { userToday } from "@/lib/user-settings";
import { toDateStr } from "@/lib/utils/cycle-position";
import { addDaysStr } from "@/lib/utils/planned-sessions";
import { consistency, mondayOf } from "@/lib/utils/session-compliance";
import { workoutPlannedLoad } from "@/lib/utils/step-results";
import { and, eq } from "drizzle-orm";

const roundLoad = (p: { load: number; partial: boolean }) => ({ value: Math.round(p.load), partial: p.partial });

/** The planned load of a session: the sum of its structured exercises. */
const plannedLoadOf = (loads: { load: number; partial: boolean }[]) => ({ load: loads.reduce((a, l) => a + l.load, 0), partial: loads.some((l) => l.partial) });

/** The load of a logged session for the planned session's sport (all sports when it has none). */
function doneLoad(rows: SessionLoadRow[], sessionId: number, sport: string | null) {
  const mine = rows.filter((r) => r.id === sessionId && (sport === null || r.sport === sport));
  if (!mine.length) return null;
  const known = mine.filter((r) => r.load !== null);
  return known.length
    ? { value: Math.round(known.reduce((a, r) => a + r.load!, 0)), method: known.map((r) => r.method).join("+") }
    : { value: null, method: "none", reason: mine[0].reason ?? null };
}

/**
 * The planned sessions of a date range with their compliance facts, load,
 * move suggestion, readiness swap and heavy-legs notes, as list_planned_sessions
 * returns them. The caller checks the range.
 */
export async function plannedSessionsDetail(userId: string, from: string, to: string, cycleId?: number) {
  const sessions = await listPlanned(userId, from, to, cycleId);
  const facts = new Map((await sessionCompliance(userId, from, to, { cycleId })).map((s) => [s.id, s]));
  // Load (docs/plans/endurance-app.md, 7): planned from the program's step targets, done from what was logged.
  // Endurance switch only (review fix 7); by the linked sessions' ids, so one logged on another day counts (review fix 8).
  const endurance = await enduranceEnabledFor(userId);
  const linked = [...facts.values()].flatMap((f) => (f.loggedSessionId != null ? [f.loggedSessionId] : []));
  const [anchors, logged] = endurance ? await Promise.all([thresholdValues(userId), appSessionLoads(userId, null, null, { sessionIds: linked })]) : [{}, []];
  // D3 and D4 (docs/plans/limits-strength-readiness.md): the same rule and suggestion the app shows.
  const swap = endurance ? await readinessSwapFor(userId) : null;
  const legs = endurance ? await heavyLegsNotes(userId, from, to) : [];
  const out = [];
  for (const s of sessions) {
    const f = s.id != null ? facts.get(s.id) : undefined;
    if (!f) {
      out.push(s);
      continue;
    }
    const suggestion = await moveSuggestion(userId, f);
    out.push({
      ...s,
      sport: f.sport,
      priority: f.priority,
      storedPriority: f.storedPriority,
      hard: f.hard,
      workoutSummary: f.workoutSummary,
      brickParentId: f.brickParentId,
      planned: f.planned,
      done: f.done,
      state: f.state,
      matchedBy: f.matchedBy,
      ratio: f.ratio,
      band: f.band,
      missedReason: f.missedReason,
      illnessId: f.illnessId,
      ...(endurance && f.programWorkouts.length > 0 && { plannedLoad: roundLoad(plannedLoadOf(f.programWorkouts.map((p) => workoutPlannedLoad(p.workout, anchors)))) }),
      ...(endurance && f.loggedSessionId != null && { load: doneLoad(logged, f.loggedSessionId, f.sport) }),
      ...(suggestion && { suggestedMoveTo: suggestion }),
      ...(swap?.sessionId === f.id && {
        readinessSwap: { why: swap.flag.text, numbers: swap.flag.numbers, becomes: swap.workout, minutes: swap.minutes, text: swap.text, apply: "manage_planned_session operation='apply_readiness_swap'" },
      }),
      ...(legs.some((l) => l.liftId === f.id) && {
        heavyLegsBeforeKey: legs.filter((l) => l.liftId === f.id).map((l) => ({ keySessionId: l.keyId, key: l.keyLabel, keyDate: l.keyDate, daysBefore: l.daysBefore })),
      }),
      ...(legs.some((l) => l.keyId === f.id) && {
        heavyLegsBeforeKeyOf: legs.filter((l) => l.keyId === f.id).map((l) => ({ liftSessionId: l.liftId, lift: l.liftLabel, liftDate: l.liftDate, daysBefore: l.daysBefore })),
      }),
    });
  }
  return { sessions: out };
}

/** Planned versus done over `weeks` weeks, with the bands and the counts per sport, as get_compliance returns them. */
export async function complianceSummary(userId: string, weeks: number) {
  const today = toDateStr(await userToday(userId));
  const from = addDaysStr(mondayOf(today), -7 * weeks);
  const sessions = await sessionCompliance(userId, from, addDaysStr(mondayOf(today), 6));
  const c = consistency(
    sessions.map((s) => ({ date: s.date, done: s.state === "done", skipped: s.status === "skipped", statusOn: s.statusOn })),
    today,
    weeks,
  );
  const bands: Record<string, number> = {};
  for (const s of sessions) if (s.band) bands[s.band] = (bands[s.band] ?? 0) + 1;
  const bySport: Record<string, { planned: number; done: number }> = {};
  for (const s of sessions) {
    if (s.date >= today && s.state !== "done") continue;
    const k = s.sport ?? "strength";
    bySport[k] ??= { planned: 0, done: 0 };
    bySport[k].planned++;
    if (s.state === "done") bySport[k].done++;
  }
  return { ...c, bands, bySport, evidence: "IOC 2022 (study) for the 80% predictor; per-week counting is inference" };
}

/** One training cycle with its slots, race, touched sessions and limit warnings, as get_training_cycle returns it. Null when it is not the user's. */
export async function trainingCycleDetail(userId: string, cycleId: number) {
  await startDueScheduledCycle(userId);
  const cycle = await db.query.trainingCycles.findFirst({
    where: and(
      eq(trainingCycles.id, cycleId),
      eq(trainingCycles.userId, userId),
      liveCycles,
    ),
    with: { slots: { with: { program: true } } },
  });
  if (!cycle) return null;
  // The race the cycle reads: its season's A race, or its own (D8).
  const race = await raceForCycle(userId, cycle);
  // Dated sessions from today on that the user or an assistant changed:
  // a template edit leaves these alone (docs/plans/sessions.md, T7).
  const touchedFutureSessions = await countTouchedFuture(userId, cycle.id);
  // T4: what this week's sync broke, stored on its revision (docs/plans/limits-strength-readiness.md, 6).
  const limitWarnings = cycle.status === "active" ? await syncLimitWarnings(userId, cycle.id, cycle.lastSyncedWeek) : [];
  return { ...cycle, race, slots: cycle.slots.map(liveSlotProgram), touchedFutureSessions, ...(limitWarnings.length && { limitWarnings }) };
}

const r1 = (n: number | null | undefined) => (typeof n === "number" ? Math.round(n * 10) / 10 : null);

/** The user's recent Garmin activities, newest first, as list_garmin_activities returns them. */
export async function garminActivityList(userId: string, limit: number) {
  const a = await getActivitiesData(userId, limit ?? 20);
  return a.list.map((x) => ({
    id: x.id,
    date: new Date(x.start).toISOString().slice(0, 10),
    sport: x.sport,
    name: x.name,
    durationMin: x.durationS ? Math.round(x.durationS / 60) : null,
    distanceKm: x.distanceM ? r1(x.distanceM / 1000) : null,
    load: r1(x.load),
    avgHr: x.avgHr,
    avgCadence: x.avgCadence,
    }));
}
