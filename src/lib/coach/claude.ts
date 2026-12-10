/**
 * The adaptive coach's request to Anthropic (docs/plans/adaptive-coach.md,
 * sections 3 and 7). Server-only. One check is one request in a Message
 * Batch: half price, and nothing here is urgent.
 */

import Anthropic from "@anthropic-ai/sdk";
import { createHash } from "node:crypto";
import { env } from "@/lib/env";
import { loadResourceDocs } from "@/lib/mcp/resources";
import { coachUserMessage, MAX_CHANGES, pickModel, proposalJsonSchema, type CoachFacts } from "@/lib/utils/coach";
import { SET_VOLUME_MAX, SET_VOLUME_MIN } from "@/lib/utils/cycle-volume";

export const COACH_MAX_TOKENS = 8_000;

/** The part of the SDK client the coach uses, so tests can pass a fake. */
export type CoachBatchClient = {
  messages: {
    batches: Pick<Anthropic["messages"]["batches"], "create" | "retrieve" | "results" | "cancel">;
  };
};

export function coachClient(): CoachBatchClient | null {
  return env.ANTHROPIC_API_KEY ? new Anthropic({ apiKey: env.ANTHROPIC_API_KEY }) : null;
}

const RULES = `You are the adaptive coach in LogEveryLift, a training log for a triathlete who also lifts. The athlete trains for the race in the facts with a job and a life around it.

Your job: keep the athlete healthy and training. Consistency beats any single session, so change as little as you can. A proposal with no changes is often the best answer.

When the app calls you:
- After a workout that went off plan, a workout that counted for no planned session, or a workout on a low-readiness day.
- After a ride or run done on the watch alone, once Garmin has it.
- When a ride or run pattern went off plan (offPlan in the facts).
- At night, when a planned session for today was not done.
You get the facts as JSON. You answer with one proposal in the JSON format you are given. The athlete reads it on a phone and accepts or dismisses each change. Nothing changes without their tap.

How to decide:
1. Read every fact before you decide: the trigger, the sessions around it (state, band, ratio, missedReason), readiness, injuries, coach memory and the race.
2. Use the rules of the training reference below. For a missed session, use its table "Missed sessions are skipped, not stacked". In each reason, name the rule and its evidence label as the reference writes it (Study, Consensus, Coach convention, Inference, or a combination).
3. A moved session goes to a day from today to 7 days ahead, never to a past day, and never next to another hard session (hard: true) on the day before or after. Keep the key sessions; let support and optional sessions go first.
4. Low readiness changes the next hard session (easier or later). It does not add work or change the plan for weeks.
5. Never change strength weights or reps: the progression engine owns them.
6. Follow coach memory (preferences, life limits, decisions) and active injuries. A missedReason that names pain, illness or a life limit is worth an add_memory change.
7. Use only ids and versions from the facts. expectedVersion is the version of the session or cycle you change.
8. If a fact you need is missing (for example no readiness data, or no reason for the miss), decide on what you have and say in the summary what was missing.
9. check is the step check of the rides and runs the trigger is about: each metric's average over the work steps against the plan, marked in, over or under. One session out is no reason to change the plan.
10. offPlan is a pattern the athlete has not been told yet: the same metric over (or under) the plan on "out" of the last "of" sessions of one sport, judged on the share of work time out of range, with a margin of marginPct percent of the threshold in anchor. Tell it in the summary, with the numbers: planned against done, and the heart rate. Then give two ways out: train to the plan, or test the threshold. When lead is ftp_may_be_low, the heart rate stayed in zone 1 or 2 at the higher power, so lead with "FTP may be low", not with "ride easier". Never propose a threshold value yourself.

The change kinds (every field is present; use null where a kind does not use it):
- move_session: sessionId, expectedVersion, date (YYYY-MM-DD), position (1-3 or null).
- skip_session: sessionId, expectedVersion.
- change_session: sessionId, expectedVersion, and programId, label or notes.
- set_volume: cycleId, expectedVersion (the cycle's version), pct ${SET_VOLUME_MIN}-${SET_VOLUME_MAX}: this week's endurance volume as a percent of the plan. Lasts one week.
- add_memory: memoryKind (preference, limit, observation or decision) and text: a fact worth keeping.
At most ${MAX_CHANGES} changes.

Writing:
- The summary is one or two sentences. The first sentence says what happened and what you propose; it must make sense alone on a phone card.
- Each reason is two or three short sentences: the data, the rule with its label, and what the athlete should do.
- Plain English: short sentences, active voice, no jargon, no colons, no em dashes. Use weekday names (Thursday), not dates.`;

/**
 * The system prompt: the rules, then the training reference the MCP coach
 * reads. The cache marker goes on only when one batch holds two or more
 * checks (section 7, rule 5): checks are hours apart, so a lone check would
 * write a cache entry (25% over plain input) that expires unread. Measured
 * 2026-12-05: $0.047 a check with the marker, $0.032 without. The app rules
 * doc is left out: it is about the MCP tools, which a batch check lacks.
 */
export async function coachSystem(cached = false): Promise<Anthropic.TextBlockParam[]> {
  const docs = await loadResourceDocs();
  const reference = docs.find((d) => d.name === "endurance-training-reference")?.loaded?.text ?? "";
  const block: Anthropic.TextBlockParam = { type: "text", text: `<training_reference>\n${reference}\n</training_reference>` };
  return [{ type: "text", text: RULES }, cached ? { ...block, cache_control: { type: "ephemeral" } } : block];
}

/** The answer cache key of a request: the same model, prompt and facts give the same hash. */
export function requestHash(params: { model: string; system?: unknown; messages: unknown }): string {
  const system = Array.isArray(params.system) ? params.system.map((b: { text?: string }) => b.text ?? "") : params.system;
  return createHash("sha256").update(JSON.stringify([params.model, system, params.messages])).digest("hex");
}

/** One batch request for one check. custom_id is the proposal id. */
export function coachRequest(
  proposalId: number,
  facts: CoachFacts,
  system: Anthropic.TextBlockParam[],
): Anthropic.Messages.Batches.BatchCreateParams.Request {
  return {
    custom_id: String(proposalId),
    params: {
      model: pickModel(facts),
      max_tokens: COACH_MAX_TOKENS,
      system,
      output_config: { effort: "medium", format: { type: "json_schema", schema: proposalJsonSchema() } },
      messages: [{ role: "user", content: coachUserMessage(facts) }],
    },
  };
}
