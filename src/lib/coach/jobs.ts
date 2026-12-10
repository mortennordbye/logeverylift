/**
 * The adaptive coach's background work (docs/plans/adaptive-coach.md,
 * sections 3 and 7). Server-only. `coachTick` runs every minute from
 * src/instrumentation.ts:
 *
 * 1. At 23:00 in the user's time zone, queue a miss check for today.
 * 2. Send the due checks as one Message Batch, after the monthly limit and
 *    the "nothing to decide" rule.
 * 3. Collect ended batches: open proposals, or failed with a short note.
 *
 * Every state change is a conditional update on the row's status, so two
 * pods never send or store the same check twice.
 */

import { db } from "@/db";
import { coachProposals, garminActivities, users } from "@/db/schema";
import { coachAllowedFor } from "@/lib/coach/access";
import { failStaleChatTurns, purgeOldChatTurns } from "@/lib/coach/chat";
import { coachClient, coachRequest, coachSystem, requestHash, type CoachBatchClient } from "@/lib/coach/claude";
import { coachFacts } from "@/lib/coach/facts";
import { env } from "@/lib/env";
import { sessionCompliance } from "@/lib/session-compliance";
import { getUserSettings } from "@/lib/user-settings";
import { notify } from "@/lib/push";
import { COACH_MODEL_HARD, batchCostUsd, coachPushPayload, needsCall, parseProposal, pickModel, type CoachTrigger } from "@/lib/utils/coach";
import { addDaysStr } from "@/lib/utils/planned-sessions";
import { mondayOf } from "@/lib/utils/session-compliance";
import { instantInZone, localDateStr } from "@/lib/utils/user-date";
import { and, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";

/** A workout check waits this long, so the Garmin activity is in (D6). */
export const COACH_WORKOUT_DELAY_MS = 30 * 60 * 1000;
/** The hour, in the user's time zone, of the miss check (D3). */
export const COACH_MISS_HOUR = 23;
/** A batch still running after this long is cancelled (section 7, rule 1). */
export const COACH_BATCH_TIMEOUT_MS = 6 * 60 * 60 * 1000;
export const COACH_TICK_MS = 60 * 1000;
/** A claim with no batch id after this long was lost (the pod stopped mid-submit). */
export const COACH_LOST_CLAIM_MS = 10 * 60 * 1000;
/** Rough costs of one check at batch price, above the measured $0.03 and $0.07 (section 7). */
export const COACH_ESTIMATE_USD = 0.05;
export const COACH_ESTIMATE_HARD_USD = 0.1;
/** A closed check is deleted after this many days (docs/privacy/data-inventory.md). */
export const COACH_KEEP_DAYS = 180;
/** A coach push waits this long for a device that is off (a check at 23:00 reaches the phone in the morning). */
export const COACH_PUSH_TTL_S = 12 * 60 * 60;

async function localDay(userId: string, now: Date): Promise<{ day: string; timeZone: string | null }> {
  const { timeZone } = await getUserSettings(userId);
  return { day: localDateStr(now, timeZone), timeZone };
}

/**
 * Queue a check of a finished workout (section 3, step 1). A second workout
 * the same day joins the queued check and moves it 30 minutes on, so a brick
 * is one call. A check that closed with no call (skipped) opens again for
 * it. Once the day's check was sent, a later workout that day gets no check
 * of its own: at most one call per day (section 7, rule 3). Never throws:
 * finishing a workout must not fail because of the coach.
 */
export async function queueWorkoutCheck(userId: string, workoutSessionId: number, now: Date = new Date()): Promise<void> {
  try {
    if (!(await coachAllowedFor(userId))) return;
    const { day } = await localDay(userId, now);
    const dueAt = new Date(now.getTime() + COACH_WORKOUT_DELAY_MS);
    await db
      .insert(coachProposals)
      .values({ userId, trigger: "workout", triggerRefs: [workoutSessionId], day, dueAt })
      .onConflictDoUpdate({
        target: [coachProposals.userId, coachProposals.trigger, coachProposals.day],
        set: {
          triggerRefs: sql`array_append(array_remove(${coachProposals.triggerRefs}, ${workoutSessionId}), ${workoutSessionId})`,
          dueAt,
          status: "queued",
          note: null,
          decidedAt: null,
        },
        setWhere: inArray(coachProposals.status, ["queued", "skipped"]),
      });
  } catch (e) {
    console.error("[queueWorkoutCheck] failed", { userId, workoutSessionId, error: e instanceof Error ? e.message : "unknown" });
  }
}

/**
 * Queue a check of a session swapped for another sport, when the day's miss
 * check already ran without the swap (docs/plans/coach-chat-and-swap.md, A2).
 * Before 23:00, or while that check is still queued, it reads the swap
 * itself, so nothing is queued. A miss check has one row per day, so the
 * swap gets a row of its own; a second swap that day joins it. Never throws:
 * the answer must not fail because of the coach.
 */
export async function queueSwapCheck(userId: string, plannedSessionId: number, day: string, now: Date = new Date()): Promise<void> {
  try {
    if (!(await coachAllowedFor(userId))) return;
    const [missCheck] = await db
      .select({ status: coachProposals.status })
      .from(coachProposals)
      .where(and(eq(coachProposals.userId, userId), eq(coachProposals.trigger, "missed"), eq(coachProposals.day, day)));
    if (!missCheck || missCheck.status === "queued") return;
    await db
      .insert(coachProposals)
      .values({ userId, trigger: "swap", triggerRefs: [plannedSessionId], day, dueAt: now })
      .onConflictDoUpdate({
        target: [coachProposals.userId, coachProposals.trigger, coachProposals.day],
        set: {
          triggerRefs: sql`array_append(array_remove(${coachProposals.triggerRefs}, ${plannedSessionId}), ${plannedSessionId})`,
          dueAt: now,
          status: "queued",
          note: null,
          decidedAt: null,
        },
        setWhere: inArray(coachProposals.status, ["queued", "skipped"]),
      });
  } catch (e) {
    console.error("[queueSwapCheck] failed", { userId, plannedSessionId, error: e instanceof Error ? e.message : "unknown" });
  }
}

/**
 * Queue a check of each bike or run session of today or yesterday done on the
 * watch alone (docs/plans/coach-gaps.md, package 2): no app workout queued a
 * check for it. Only once Garmin's activity is in with its file, since the
 * step check splits the file. One check per day; a session already in the
 * day's check is not queued again, so the Garmin worker can call this every
 * run. A check that closed with no call opens again for a new session.
 * Never throws: the Garmin worker must not fail because of the coach.
 */
export async function queueGarminChecks(userId: string, now: Date = new Date()): Promise<void> {
  try {
    if (!(await coachAllowedFor(userId))) return;
    const { day } = await localDay(userId, now);
    const watchOnly = (await sessionCompliance(userId, addDaysStr(day, -1), day)).filter(
      (s) => s.state === "done" && s.loggedSessionId === null && s.garminActivityId !== null && (s.sport === "bike" || s.sport === "run"),
    );
    if (!watchOnly.length) return;
    const filed = await db
      .select({ id: garminActivities.id })
      .from(garminActivities)
      .where(and(eq(garminActivities.userId, userId), inArray(garminActivities.id, watchOnly.map((s) => s.garminActivityId!)), isNotNull(garminActivities.filesFetchedAt)));
    for (const s of watchOnly.filter((x) => filed.some((f) => f.id === x.garminActivityId))) {
      await db
        .insert(coachProposals)
        .values({ userId, trigger: "garmin", triggerRefs: [s.id], day: s.date, dueAt: now })
        .onConflictDoUpdate({
          target: [coachProposals.userId, coachProposals.trigger, coachProposals.day],
          set: {
            triggerRefs: sql`array_append(${coachProposals.triggerRefs}, ${s.id})`,
            dueAt: now,
            status: "queued",
            note: null,
            decidedAt: null,
          },
          setWhere: and(inArray(coachProposals.status, ["queued", "skipped"]), sql`not (${s.id} = any(${coachProposals.triggerRefs}))`),
        });
    }
  } catch (e) {
    console.error("[queueGarminChecks] failed", { userId, error: e instanceof Error ? e.message : "unknown" });
  }
}

/** The planned sessions of a day that are still not done, skipped or excused. */
async function openSessionsOn(userId: string, day: string): Promise<number[]> {
  const rows = await sessionCompliance(userId, day, day);
  return rows.filter((s) => s.state === "planned" || s.state === "missed" || s.state === "unconfirmed").map((s) => s.id);
}

/** Queue today's miss check for each coach user past 23:00 local time (section 3, step 2). */
export async function queueMissChecks(now: Date = new Date()): Promise<void> {
  const admins = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
  for (const { id: userId } of admins) {
    // One user's bad data must not stop the others.
    try {
      if (!(await coachAllowedFor(userId))) continue;
      const { day, timeZone } = await localDay(userId, now);
      if (now < instantInZone(day, COACH_MISS_HOUR, 0, timeZone)) continue;
      const [seen] = await db
        .select({ id: coachProposals.id })
        .from(coachProposals)
        .where(and(eq(coachProposals.userId, userId), eq(coachProposals.trigger, "missed"), eq(coachProposals.day, day)));
      if (seen) continue;
      const refs = await openSessionsOn(userId, day);
      // A day with no miss is stored as skipped, so the check runs once a day.
      await db
        .insert(coachProposals)
        .values({ userId, trigger: "missed", triggerRefs: refs, day, dueAt: now, status: refs.length ? "queued" : "skipped", note: refs.length ? null : "no_miss" })
        .onConflictDoNothing();
    } catch (e) {
      console.error("[queueMissChecks] user failed", { userId, error: e instanceof Error ? e.message : "unknown" });
    }
  }
}

/** What this calendar month (UTC) has cost so far, in US dollars. */
export async function monthSpendUsd(now: Date = new Date()): Promise<number> {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [row] = await db
    .select({ total: sql<string | null>`sum(${coachProposals.costUsd})` })
    .from(coachProposals)
    .where(and(gte(coachProposals.createdAt, start), isNotNull(coachProposals.costUsd)));
  return Number(row?.total ?? 0);
}

function triggerOf(row: typeof coachProposals.$inferSelect): CoachTrigger {
  if (row.trigger === "workout") return { kind: "workout", workoutSessionIds: row.triggerRefs };
  if (row.trigger === "garmin") return { kind: "garmin", plannedSessionIds: row.triggerRefs };
  return { kind: "missed", plannedSessionIds: row.triggerRefs };
}

/**
 * Keep the check's read of the off-plan patterns on its row as soon as its
 * facts are built, so the next check of the same pass already counts what
 * this one tells (toldPatterns in src/lib/coach/facts.ts;
 * docs/plans/coach-gaps.md, package 2).
 */
async function keepPatterns(id: number, facts: Awaited<ReturnType<typeof coachFacts>>): Promise<void> {
  if (!facts.patternKeys) return;
  const patterns = { at: new Date().toISOString(), holding: facts.patternKeys, told: facts.offPlan.map((p) => p.key) };
  await db.update(coachProposals).set({ patterns }).where(eq(coachProposals.id, id));
}

/** A proposal opened: replace the older ones and tell the user's devices. Never throws. */
async function opened(userId: string, id: number, changes: number): Promise<void> {
  await supersedeOlder(userId, id);
  // No changes, nothing to do: no push.
  if (!changes) return;
  try {
    await notify(userId, "coach", coachPushPayload(id, changes), { ttl: COACH_PUSH_TTL_S, urgency: "normal", log: "coachPush" });
  } catch (e) {
    console.error("[coachPush] failed", { id, error: e instanceof Error ? e.message : "unknown" });
  }
}

/** A newer proposal replaces the user's older open ones: Home shows one at a time. */
async function supersedeOlder(userId: string, id: number): Promise<void> {
  await db
    .update(coachProposals)
    .set({ status: "expired", note: "superseded", decidedAt: new Date() })
    .where(and(eq(coachProposals.userId, userId), eq(coachProposals.status, "open"), ne(coachProposals.id, id)));
}

async function closeAs(id: number, from: "queued" | "submitted", status: "skipped" | "failed", note: string) {
  await db
    .update(coachProposals)
    .set({ status, note, decidedAt: new Date() })
    .where(and(eq(coachProposals.id, id), eq(coachProposals.status, from)));
}

/**
 * Copy an earlier answer to the same input onto this check, at no cost.
 * Only an answer that came back (open, accepted, dismissed or expired), from
 * the last 7 days. Returns whether it did.
 */
async function reuseAnswer(id: number, userId: string, hash: string, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const [hit] = await db
    .select()
    .from(coachProposals)
    .where(
      and(
        eq(coachProposals.userId, userId),
        eq(coachProposals.inputHash, hash),
        inArray(coachProposals.status, ["open", "accepted", "dismissed", "expired"]),
        gte(coachProposals.createdAt, since),
      ),
    )
    .orderBy(desc(coachProposals.id))
    .limit(1);
  if (!hit) return false;
  const [done] = await db
    .update(coachProposals)
    .set({ status: "open", note: "answer_cache", inputHash: hash, model: hit.model, summary: hit.summary, changes: hit.changes, dropped: hit.dropped, costUsd: "0" })
    .where(and(eq(coachProposals.id, id), eq(coachProposals.status, "queued")))
    .returning({ id: coachProposals.id });
  if (done) await opened(userId, id, Array.isArray(hit.changes) ? hit.changes.length : 0);
  return Boolean(done);
}

/** Send every due check as one batch (section 7, rules 1, 2 and 7). Returns the batch id, if one went out. */
export async function submitDueChecks(client: CoachBatchClient, now: Date = new Date()): Promise<string | null> {
  const due = await db
    .select()
    .from(coachProposals)
    .where(and(eq(coachProposals.status, "queued"), lte(coachProposals.dueAt, now)));
  if (!due.length) return null;

  if ((await monthSpendUsd(now)) >= env.COACH_MONTHLY_USD) {
    for (const row of due) await closeAs(row.id, "queued", "failed", "monthly_limit");
    return null;
  }

  const plain = await coachSystem();
  // What is left of the month: the spend so far, minus an estimate for the
  // checks still running, so one batch cannot go far past the limit.
  const inFlight = await db.select({ model: coachProposals.model }).from(coachProposals).where(eq(coachProposals.status, "submitted"));
  let budget = env.COACH_MONTHLY_USD - (await monthSpendUsd(now)) - inFlight.reduce((sum, r) => sum + checkEstimateUsd(r.model), 0);
  const pending: { row: typeof due[number]; facts: Awaited<ReturnType<typeof coachFacts>> }[] = [];
  for (const row of due) {
    // One bad row must not stop the loop for the others: it fails on its own.
    try {
      // A user whose coach was turned off since the check was queued.
      if (!(await coachAllowedFor(row.userId))) {
        await closeAs(row.id, "queued", "skipped", "coach_off");
        continue;
      }
      const facts = await coachFacts(row.userId, triggerOf(row), now, row.id);
      await keepPatterns(row.id, facts);
      if (!needsCall(facts)) {
        await closeAs(row.id, "queued", "skipped", "nothing_to_decide");
        continue;
      }
      // The answer cache (section 7, rule 5): the same input as an earlier check gets its answer, no call.
      const hash = requestHash(coachRequest(row.id, facts, plain).params);
      if (await reuseAnswer(row.id, row.userId, hash, now)) continue;
      const estimate = checkEstimateUsd(pickModel(facts));
      if (estimate > budget) {
        await closeAs(row.id, "queued", "failed", "monthly_limit");
        continue;
      }
      budget -= estimate;
      pending.push({ row, facts });
    } catch (e) {
      console.error("[submitDueChecks] check failed", { id: row.id, error: e instanceof Error ? e.message : "unknown" });
      await closeAs(row.id, "queued", "failed", "facts_error");
    }
  }
  // Two or more checks in one batch share the training reference through the prompt cache.
  const system = pending.length >= 2 ? await coachSystem(true) : plain;
  const requests = pending.map(({ row, facts }) => {
    const request = coachRequest(row.id, facts, system);
    return { id: row.id, model: request.params.model, hash: requestHash(coachRequest(row.id, facts, plain).params), request };
  });
  if (!requests.length) return null;

  // Claim the rows before the call; a pod that lost the race sends nothing.
  const claimed = await db
    .update(coachProposals)
    .set({ status: "submitted", submittedAt: now })
    .where(and(inArray(coachProposals.id, requests.map((r) => r.id)), eq(coachProposals.status, "queued")))
    .returning({ id: coachProposals.id });
  const mine = requests.filter((r) => claimed.some((c) => c.id === r.id));
  if (!mine.length) return null;

  let batchId: string;
  try {
    batchId = (await client.messages.batches.create({ requests: mine.map((r) => r.request) })).id;
  } catch (e) {
    // Back to the queue: the next tick tries again.
    await db.update(coachProposals).set({ status: "queued", submittedAt: null }).where(inArray(coachProposals.id, mine.map((r) => r.id)));
    console.error("[submitDueChecks] batch create failed", { count: mine.length, error: e instanceof Error ? e.message : "unknown" });
    return null;
  }
  // The batch is paid for now: never queue these rows again. The batch id
  // goes on in one statement, so the results can find every row.
  await db.update(coachProposals).set({ batchId }).where(inArray(coachProposals.id, mine.map((r) => r.id)));
  for (const r of mine) {
    await db.update(coachProposals).set({ model: r.model, inputHash: r.hash }).where(eq(coachProposals.id, r.id));
  }
  return batchId;
}

/** A rough cost of one check at batch price, for the monthly limit before the result is in. */
function checkEstimateUsd(model: string | null): number {
  return model === COACH_MODEL_HARD ? COACH_ESTIMATE_HARD_USD : COACH_ESTIMATE_USD;
}

/**
 * Rows claimed for a batch that never got its id (the pod stopped between the
 * claim and the create): back to the queue after COACH_LOST_CLAIM_MS.
 */
export async function requeueLostClaims(now: Date = new Date()): Promise<void> {
  await db
    .update(coachProposals)
    .set({ status: "queued", submittedAt: null })
    .where(
      and(
        eq(coachProposals.status, "submitted"),
        isNull(coachProposals.batchId),
        lte(coachProposals.submittedAt, new Date(now.getTime() - COACH_LOST_CLAIM_MS)),
      ),
    );
}

type BatchResult = Awaited<ReturnType<CoachBatchClient["messages"]["batches"]["results"]>> extends AsyncIterable<infer R> ? R : never;

async function storeResult(r: BatchResult): Promise<void> {
  const id = Number(r.custom_id);
  if (!Number.isInteger(id)) return;
  if (r.result.type !== "succeeded") {
    await closeAs(id, "submitted", "failed", r.result.type);
    return;
  }
  const msg = r.result.message;
  const usage = {
    inputTokens: msg.usage.input_tokens,
    outputTokens: msg.usage.output_tokens,
    cacheReadTokens: msg.usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: msg.usage.cache_creation_input_tokens ?? 0,
    costUsd: batchCostUsd(msg.model, msg.usage).toFixed(4),
  };
  const fail = (note: string) =>
    db
      .update(coachProposals)
      .set({ status: "failed", note, decidedAt: new Date(), ...usage })
      .where(and(eq(coachProposals.id, id), eq(coachProposals.status, "submitted")));
  if (msg.stop_reason === "refusal") return void (await fail("refusal"));
  if (msg.stop_reason === "max_tokens") return void (await fail("max_tokens"));
  const text = msg.content.find((b) => b.type === "text");
  const proposal = text && text.type === "text" ? parseProposal(text.text) : null;
  if (!proposal) return void (await fail("bad_json"));
  const [row] = await db
    .update(coachProposals)
    .set({ status: "open", summary: proposal.summary, changes: proposal.changes, dropped: proposal.dropped, ...usage })
    .where(and(eq(coachProposals.id, id), eq(coachProposals.status, "submitted")))
    .returning({ userId: coachProposals.userId });
  if (row) await opened(row.userId, id, proposal.changes.length);
}

/** Store the results of every batch that ended; cancel one that ran too long (section 7, rule 1). */
export async function collectResults(client: CoachBatchClient, now: Date = new Date()): Promise<void> {
  const rows = await db
    .selectDistinct({ batchId: coachProposals.batchId })
    .from(coachProposals)
    .where(and(eq(coachProposals.status, "submitted"), isNotNull(coachProposals.batchId)));
  for (const { batchId } of rows) {
    if (!batchId) continue;
    try {
      const batch = await client.messages.batches.retrieve(batchId);
      if (batch.processing_status === "ended") {
        for await (const r of await client.messages.batches.results(batchId)) await storeResult(r);
        // A request the results did not list.
        const left = await db
          .select({ id: coachProposals.id })
          .from(coachProposals)
          .where(and(eq(coachProposals.batchId, batchId), eq(coachProposals.status, "submitted")));
        for (const { id } of left) await closeAs(id, "submitted", "failed", "no_result");
      } else if (now.getTime() - new Date(batch.created_at).getTime() > COACH_BATCH_TIMEOUT_MS && batch.processing_status === "in_progress") {
        await client.messages.batches.cancel(batchId);
      }
    } catch (e) {
      console.error("[collectResults] failed", { batchId, error: e instanceof Error ? e.message : "unknown" });
    }
  }
}

/**
 * Expire open proposals that no longer fit (section 3, step 8): the week of
 * the check has ended, or the sessions a miss check was about are done after
 * all (a Garmin activity that came in late). A change whose session moved
 * since is caught at Accept by its version.
 */
export async function expireProposals(now: Date = new Date()): Promise<void> {
  const open = await db.select().from(coachProposals).where(eq(coachProposals.status, "open"));
  for (const p of open) {
    const { day: today } = await localDay(p.userId, now);
    let note: string | null = null;
    // The week of the check is over, and the owner had at least the next day
    // to see it: a Sunday night check would otherwise expire at midnight.
    const lastDay = [addDaysStr(mondayOf(p.day), 6), addDaysStr(p.day, 1)].sort()[1];
    if (lastDay < today) note = "week_over";
    else if ((p.trigger === "missed" || p.trigger === "swap") && p.triggerRefs.length) {
      const still = await openSessionsOn(p.userId, p.day);
      if (!p.triggerRefs.some((id) => still.includes(id))) note = "done_after_all";
    }
    if (!note) continue;
    await db
      .update(coachProposals)
      .set({ status: "expired", note, decidedAt: now })
      .where(and(eq(coachProposals.id, p.id), eq(coachProposals.status, "open")));
  }
}

/** Delete closed checks older than COACH_KEEP_DAYS; queued, submitted and open ones stay. */
export async function purgeOldProposals(now: Date = new Date()): Promise<void> {
  await db
    .delete(coachProposals)
    .where(
      and(
        inArray(coachProposals.status, ["skipped", "accepted", "dismissed", "expired", "failed"]),
        lte(coachProposals.createdAt, new Date(now.getTime() - COACH_KEEP_DAYS * 24 * 60 * 60 * 1000)),
      ),
    );
}

/** One run of the loop. Never throws. */
export async function coachTick(client: CoachBatchClient | null = coachClient(), now: Date = new Date()): Promise<void> {
  if (!client) return;
  try {
    await queueMissChecks(now);
    await requeueLostClaims(now);
    await submitDueChecks(client, now);
    await collectResults(client, now);
    await expireProposals(now);
    await purgeOldProposals(now);
    await failStaleChatTurns(now);
    await purgeOldChatTurns(now);
  } catch (e) {
    console.error("[coachTick] failed", e instanceof Error ? e.message : "unknown");
  }
}
