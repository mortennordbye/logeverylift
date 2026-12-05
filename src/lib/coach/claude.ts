/**
 * The adaptive coach's request to Anthropic (docs/plans/adaptive-coach.md,
 * sections 3 and 7). Server-only. One check is one request in a Message
 * Batch: half price, and nothing here is urgent.
 */

import Anthropic from "@anthropic-ai/sdk";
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

const RULES = `You are the adaptive coach in LogEveryLift, a training log for a triathlete who also lifts.
The app calls you after a workout, or at night when a planned session was not done. You get the facts as JSON. You answer with one proposal in the JSON format you are given. The athlete reads it on a phone and accepts or dismisses each change. Nothing changes without their tap.

How to decide:
1. Read every fact before you decide: the trigger, the sessions around it (planned vs done, band, ratio, missedReason), readiness, injuries, coach memory and the race.
2. Propose the smallest change that keeps the week's purpose. Often the right answer is no change: then return an empty list and say why in the summary.
3. A missed easy or support session is usually let go. A missed key session may move to a free day this week or next, never onto the day before or after another hard session, and never into a past day.
4. Low readiness (the readiness fact) is a reason to make the next hard session easier or move it, not to add work.
5. Never change strength weights or reps: the progression engine owns them.
6. Respect coach memory (preferences, life limits, decisions) and active injuries.
7. Use only ids and versions from the facts. expectedVersion is the version of the session or cycle you change.

The change kinds (every field is present; use null where a kind does not use it):
- move_session: sessionId, expectedVersion, date (YYYY-MM-DD), position (1-3 or null).
- skip_session: sessionId, expectedVersion.
- change_session: sessionId, expectedVersion, and programId, label or notes.
- set_volume: cycleId, expectedVersion (the cycle's version), pct ${SET_VOLUME_MIN}-${SET_VOLUME_MAX}: this week's endurance volume as a percent of the plan. Lasts one week.
- add_memory: memoryKind (preference, limit, observation or decision) and text: a fact worth keeping, for example an injury note the athlete gave as missedReason.
At most ${MAX_CHANGES} changes. Each reason names the data and, where one applies, the rule from the training reference with its evidence label.

Write the summary and reasons in plain, short English: short sentences, active voice, no jargon, no colons, no em dashes.`;

/**
 * The system prompt: the rules, then the training reference the MCP coach
 * reads. No cache marker: checks are hours apart, so a cache entry (5 minutes,
 * or 1 hour at twice the write price) is almost never read, and writing it
 * costs 25% more than plain input (measured 2026-12-05, section 7, rule 5).
 * The app rules doc is left out: it is about the MCP tools, which a batch
 * check does not have.
 */
export async function coachSystem(): Promise<Anthropic.TextBlockParam[]> {
  const docs = await loadResourceDocs();
  const reference = docs.find((d) => d.name === "endurance-training-reference")?.loaded?.text ?? "";
  return [
    { type: "text", text: RULES },
    { type: "text", text: `<training_reference>\n${reference}\n</training_reference>` },
  ];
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
