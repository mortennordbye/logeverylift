/**
 * The strength correction (docs/plans/coach-gaps.md, package 5): a patch to
 * one exercise of one program. Pure: it plans the rows a patch writes, checks
 * it against the engine's own next step, and builds the card's text. The
 * write is in src/lib/strength-fix.ts.
 *
 * A patch changes only the fields it names. Every other field and every id
 * stays, so the engine's history, which it matches by slot and set number,
 * stays whole.
 */

import { BAR_KG } from "@/lib/utils/plates";
import {
  MAX_BACKOFF_AFTER,
  MAX_BACKOFF_PCT,
  MAX_REQUIRED_HITS,
  MIN_BACKOFF_AFTER,
  MIN_BACKOFF_PCT,
  MIN_REQUIRED_HITS,
  PROGRESSION_READINESSES,
  PROGRESSION_REGRESSES,
  PROGRESSION_SCOPES,
  DELOAD_PCT,
  DELOAD_THRESHOLD,
  REQUIRED_HITS,
  judgingRuleChanged,
  loadableStepKg,
} from "@/lib/utils/progression";
import { formatTime } from "@/lib/utils/format";
import { nearestRung, usableStack } from "@/lib/utils/weight-stacks";
import type { SetSuggestion } from "@/types/workout";
import { z } from "zod";

/** The advances a rep-and-weight exercise can take: time and distance belong to other exercises. */
export const STRENGTH_ADVANCES = ["none", "manual", "load", "reps", "double"] as const;

/** The most working sets "add the last set" builds up to. */
export const STRENGTH_SETS_MAX = 10;
/** The longest rest a patch writes, in seconds. */
export const STRENGTH_REST_MAX = 600;
/** Days without the exercise that the card names as a break. */
export const STRENGTH_BREAK_DAYS = 14;

const progressionPatch = z
  .object({
    advance: z.enum(STRENGTH_ADVANCES).optional(),
    scope: z.enum(PROGRESSION_SCOPES).optional(),
    requiredHits: z.number().int().min(MIN_REQUIRED_HITS).max(MAX_REQUIRED_HITS).optional(),
    regress: z.enum(PROGRESSION_REGRESSES).optional(),
    backoffPct: z.number().int().min(MIN_BACKOFF_PCT).max(MAX_BACKOFF_PCT).optional(),
    backoffAfter: z.number().int().min(MIN_BACKOFF_AFTER).max(MAX_BACKOFF_AFTER).optional(),
    readiness: z.enum(PROGRESSION_READINESSES).optional(),
    // decimal(4,2): 99.99 at most. Null gives the step back to the engine.
    incrementKg: z.number().min(0).max(99.99).nullable().optional(),
  })
  .strict();

/**
 * What a correction may change, and nothing else: the working weight, the
 * target reps or rep range, the RIR cap, the rest, the last working set, and
 * the progression settings. An exercise swap, adding, removing or reordering
 * an exercise, a set's type, the set list and "apply to plan" have no field
 * here, so the strict object refuses them by name.
 */
export const strengthPatchSchema = z
  .object({
    weightKg: z.number().min(0).max(999).optional(),
    targetReps: z.number().int().min(1).max(100).optional(),
    repRangeMin: z.number().int().min(1).max(100).nullable().optional(),
    repRangeMax: z.number().int().min(1).max(100).nullable().optional(),
    targetRir: z.number().int().min(0).max(5).nullable().optional(),
    restSeconds: z.number().int().min(0).max(STRENGTH_REST_MAX).optional(),
    lastSet: z.enum(["add", "remove"]).optional(),
    progression: progressionPatch.optional(),
  })
  .strict()
  .refine((p) => Object.values(p).some((v) => v !== undefined) && (p.progression == null || Object.keys(p.progression).length > 0), {
    message: "Give at least one change",
  })
  .refine((p) => (p.repRangeMin === undefined) === (p.repRangeMax === undefined) && (p.repRangeMin === null) === (p.repRangeMax === null), {
    message: "Give repRangeMin and repRangeMax together, both numbers or both null",
    path: ["repRangeMin"],
  })
  .refine((p) => p.repRangeMin == null || p.repRangeMax == null || p.repRangeMin <= p.repRangeMax, {
    message: "repRangeMin must not be above repRangeMax",
    path: ["repRangeMin"],
  });

export type StrengthPatch = z.infer<typeof strengthPatchSchema>;

/** One planned set of the slot, as the plan reads it. */
export type FixSet = {
  id: number;
  setNumber: number;
  setType: string;
  targetReps: number | null;
  repRangeMin: number | null;
  repRangeMax: number | null;
  targetRir: number | null;
  weightKg: number | null;
  restTimeSeconds: number;
};

/** The exercise slot a correction is for: its live sets in set order and its progression settings. */
export type FixSlot = {
  exerciseName: string;
  equipment: string | null;
  weightStack: string | null;
  /** A rep-and-weight exercise: no steps, not timed, not cardio. */
  strength: boolean;
  progression: {
    advance: string | null;
    scope: string | null;
    requiredHits: number | null;
    regress: string | null;
    backoffPct: number | null;
    backoffAfter: number | null;
    readiness: string | null;
    incrementKg: number | null;
  };
  sets: FixSet[];
};

type SetFields = Partial<Pick<FixSet, "targetReps" | "repRangeMin" | "repRangeMax" | "targetRir" | "weightKg" | "restTimeSeconds">>;

/** A line of the card: a short lead and its text, like a step line. */
export type CardLine = { lead: string; text: string };

/** The rows a correction writes, and what the card says about them. */
export type FixPlan = {
  /** Set id to the fields that change on it. */
  updates: { id: number; fields: SetFields }[];
  /** A new last working set: a copy of `copyOf` after the patch, at `setNumber`. */
  add: { copyOf: number; setNumber: number } | null;
  /** The last working set, soft deleted. */
  remove: number | null;
  /** Sets after the last working set that move up or down one place. */
  shifts: { id: number; setNumber: number }[];
  /** Fields of the slot row (`program_exercises`) that change. */
  slot: Record<string, unknown>;
  /** The engine's start date moves to now (`progressionConfigAt`). */
  stamp: boolean;
  /** The working weight before and after, when it changes. */
  /** `loggedKg`: set when the weight holds (from equals to) against a heavier logged session. */
  weight: { from: number; to: number; loggedKg?: number } | null;
  /** Reps after the patch, when they change: a number or "6 to 8". */
  /** `lastFrom` is the last working set's reps before, which `to` is read against. */
  reps: { from: string; to: string; lastFrom: string } | null;
  lines: CardLine[];
  /** One short phrase per change, for the title. */
  phrases: string[];
  /** What the patch leaves alone, for the "stay" line. */
  stays: string[];
};

export const kg = (n: number) => `${Math.round(n * 100) / 100}`;
export const repsText = (s: Pick<FixSet, "targetReps" | "repRangeMin" | "repRangeMax">) =>
  s.repRangeMin != null && s.repRangeMax != null ? `${s.repRangeMin} to ${s.repRangeMax}` : s.targetReps != null ? `${s.targetReps}` : "open";
/** The rep target with its range, for a target that moves inside a range. */
const targetText = (s: Pick<FixSet, "targetReps" | "repRangeMin" | "repRangeMax">) =>
  s.repRangeMin != null && s.repRangeMax != null && s.targetReps != null ? `${s.targetReps} in ${s.repRangeMin} to ${s.repRangeMax}` : repsText(s);
const rirText = (n: number | null) => (n == null ? "none" : `${n}`);
const restText = (s: number) => (s >= 60 ? formatTime(s).replace(/^0/, "") : `${s} s`);

/** A weight the exercise can load: a rung of its weight stack, else the equipment's smallest step. */
export function snapWeight(weightKg: number, equipment: string | null, weightStack: string | null): number {
  const stack = usableStack(weightStack, equipment);
  if (stack) return nearestRung(weightKg, stack);
  const step = loadableStepKg(equipment);
  if (step <= 0) return weightKg;
  return Math.round(Math.round(weightKg / step) * step * 100) / 100;
}

/**
 * A warm-up row's weight for a new working weight: scaled with it, on the
 * 2.5 kg plates, never below the empty bar it started at, and below the new
 * working weight. The rows stay where they are (same count, same ids): the
 * engine matches history by set number, and a rebuilt ramp would shift it.
 */
export function warmupWeight(oldKg: number, fromKg: number, toKg: number): number {
  if (fromKg <= 0) return oldKg;
  const scaled = Math.round((oldKg * toKg) / fromKg / 2.5) * 2.5;
  const floor = Math.min(oldKg, BAR_KG);
  return Math.min(Math.max(scaled, floor), Math.max(toKg - 2.5, floor));
}

export const ADVANCE_WORDS: Record<string, string> = { none: "off", manual: "manual", load: "adds weight", reps: "adds reps", double: "double progression" };
export const SCOPE_WORDS: Record<string, string> = { all: "every set decides", first: "the first set decides", last: "the last set decides", set: "each set on its own" };
export const REGRESS_WORDS: Record<string, string> = { hold: "holds after misses", backoff: "backs off after misses" };
export const READINESS_WORDS: Record<string, string> = { ignore: "ignores readiness", hold: "holds on a low day", reduce: "lowers on a low day" };

/**
 * Plan a patch against the slot as it is now. `lastLoggedKg` is the heaviest
 * working weight of the slot's last two finished sessions, or null: the
 * engine's retry goes back to the session before the last.
 *
 * A lower working weight stamps the engine's start date, or the engine offers
 * the heavier weight back as a retry. So do a new rep range, RIR cap or a
 * rule of judging (SI-40a). A target rep change does not (SI-9a), nor a higher
 * weight, the rest, the set count or the increment.
 */
export function planStrengthFix(slot: FixSlot, patch: StrengthPatch, lastLoggedKg: number | null): FixPlan | { error: string } {
  if (!slot.strength) return { error: `${slot.exerciseName} is not a strength exercise with reps and weight. The strength card changes only those.` };
  const working = slot.sets.filter((s) => s.setType === "working").sort((a, b) => a.setNumber - b.setNumber);
  if (working.length === 0) return { error: `${slot.exerciseName} has no working sets.` };
  const warmups = slot.sets.filter((s) => s.setType === "warmup");
  const last = working[working.length - 1];

  const next = new Map<number, SetFields>(working.map((s) => [s.id, {}]));
  const set = (id: number, f: SetFields) => next.set(id, { ...next.get(id), ...f });
  const updates = new Map<number, SetFields>();
  const lines: CardLine[] = [];
  const phrases: string[] = [];
  let stamp = false;
  let weight: FixPlan["weight"] = null;
  let reps: FixPlan["reps"] = null;

  // ── The working weight ──
  if (patch.weightKg !== undefined) {
    const weights = [...new Set(working.map((s) => s.weightKg ?? 0))];
    if (weights.length > 1) {
      return { error: `The working sets of ${slot.exerciseName} have different weights (${weights.map(kg).join(", ")} kg). The card changes one working weight; the athlete changes these in the program.` };
    }
    const from = weights[0];
    const to = snapWeight(patch.weightKg, slot.equipment, slot.weightStack);
    // The same weight still holds it when a heavier session would come back as the engine's retry.
    const hold = to === from && (lastLoggedKg ?? 0) > to;
    if (to === from && !hold) return { error: `The working weight of ${slot.exerciseName} is already ${kg(from)} kg${to !== patch.weightKg ? ` (${kg(patch.weightKg)} kg snaps to it)` : ""}.` };
    weight = { from, to, ...(hold && { loggedKg: lastLoggedKg! }) };
    if (!hold) for (const s of working) set(s.id, { weightKg: to });
    if (to < Math.max(from, lastLoggedKg ?? 0) || hold) stamp = true;
    phrases.push(hold ? `hold ${kg(to)} kg` : `working weight ${kg(from)} → ${kg(to)} kg`);
    if (hold) {
      // Nothing moves, so the warm-ups stay too.
    } else if (warmups.length > 0 && slot.equipment === "barbell") {
      const after = warmups.map((w) => warmupWeight(w.weightKg ?? 0, from, to));
      warmups.forEach((w, i) => {
        if (after[i] !== (w.weightKg ?? 0)) updates.set(w.id, { weightKg: after[i] });
      });
      lines.push({ lead: "Warm-up", text: `${after.map(kg).join(", ")} kg (was ${warmups.map((w) => kg(w.weightKg ?? 0)).join(", ")})` });
    } else if (warmups.length > 0) {
      lines.push({ lead: "Warm-up", text: "Stays as it is" });
    }
  }

  // ── Reps and the rep range ──
  if (patch.targetReps !== undefined || patch.repRangeMin !== undefined) {
    let rangeMoved = false;
    for (const s of working) {
      const min = patch.repRangeMin !== undefined ? patch.repRangeMin : s.repRangeMin;
      const max = patch.repRangeMax !== undefined ? patch.repRangeMax : s.repRangeMax;
      let target = patch.targetReps ?? s.targetReps;
      // Inside the range the set will carry, as the exercise sheet writes it.
      if (min != null && max != null && target != null) target = Math.min(Math.max(target, min), max);
      const f: SetFields = {};
      if (target !== s.targetReps) f.targetReps = target;
      if (min !== s.repRangeMin) f.repRangeMin = min;
      if (max !== s.repRangeMax) f.repRangeMax = max;
      if (f.repRangeMin !== undefined || f.repRangeMax !== undefined) rangeMoved = true;
      set(s.id, f);
    }
    const moved = working.some((s) => {
      const f = next.get(s.id)!;
      return f.targetReps !== undefined || f.repRangeMin !== undefined || f.repRangeMax !== undefined;
    });
    if (!moved) return { error: `The reps of ${slot.exerciseName} are already ${[...new Set(working.map(repsText))].join(", ")}.` };
    const afterSet = { ...last, ...next.get(last.id) };
    // Only the target moved inside an unchanged range: name the target with the range.
    const show = repsText(afterSet) === repsText(last) ? targetText : repsText;
    const before = show(last);
    const after = show(afterSet);
    const allBefore = new Set(working.map(show));
    if (rangeMoved) stamp = true;
    reps = { from: [...allBefore].join(", "), to: after, lastFrom: before };
    phrases.push(`reps ${reps.from} → ${after}`);
  }

  // ── The RIR cap ──
  if (patch.targetRir !== undefined) {
    if (working.every((s) => s.targetRir === patch.targetRir)) return { error: `The RIR cap of ${slot.exerciseName} is already ${rirText(patch.targetRir)}.` };
    for (const s of working) if (s.targetRir !== patch.targetRir) set(s.id, { targetRir: patch.targetRir });
    stamp = true;
    lines.push({ lead: "RIR", text: `${rirText(patch.targetRir)} (was ${[...new Set(working.map((s) => rirText(s.targetRir)))].join(", ")})` });
    phrases.push(patch.targetRir == null ? "no RIR cap" : `RIR cap ${patch.targetRir}`);
  }

  // ── The rest ──
  if (patch.restSeconds !== undefined) {
    if (working.every((s) => s.restTimeSeconds === patch.restSeconds)) return { error: `The rest of ${slot.exerciseName} is already ${restText(patch.restSeconds)}.` };
    for (const s of working) if (s.restTimeSeconds !== patch.restSeconds) set(s.id, { restTimeSeconds: patch.restSeconds });
    const was = [...new Set(working.map((s) => restText(s.restTimeSeconds)))].join(", ");
    lines.push({ lead: "Rest", text: `${restText(patch.restSeconds)} (was ${was})` });
    phrases.push(`rest ${was} → ${restText(patch.restSeconds)}`);
  }

  for (const [id, f] of next) if (Object.keys(f).length) updates.set(id, { ...updates.get(id), ...f });

  // ── The last working set ──
  let add: FixPlan["add"] = null;
  let remove: FixPlan["remove"] = null;
  const shifts: FixPlan["shifts"] = [];
  let count = working.length;
  if (patch.lastSet === "add") {
    if (working.length >= STRENGTH_SETS_MAX) return { error: `${slot.exerciseName} already has ${working.length} working sets.` };
    add = { copyOf: last.id, setNumber: last.setNumber + 1 };
    for (const s of slot.sets) if (s.setNumber > last.setNumber) shifts.push({ id: s.id, setNumber: s.setNumber + 1 });
    count += 1;
  } else if (patch.lastSet === "remove") {
    if (working.length < 2) return { error: `${slot.exerciseName} has one working set; the card does not remove the exercise.` };
    remove = last.id;
    updates.delete(last.id);
    for (const s of slot.sets) if (s.setNumber > last.setNumber) shifts.push({ id: s.id, setNumber: s.setNumber - 1 });
    count -= 1;
  }
  if (patch.lastSet) {
    lines.push({ lead: "Sets", text: `${count} (was ${working.length})` });
    phrases.push(`sets ${working.length} → ${count}`);
  }

  // ── The progression settings ──
  const slotFields: Record<string, unknown> = {};
  // Double progression needs a range on every working set, also when the patch keeps it and removes the range.
  const advanceAfter = patch.progression?.advance !== undefined ? patch.progression.advance : slot.progression.advance;
  const ranged = working.every((s) => {
    const f = { ...s, ...next.get(s.id) };
    return f.repRangeMin != null && f.repRangeMax != null;
  });
  if (advanceAfter === "double" && !ranged) return { error: "Double progression needs a rep range on the working sets: give repRangeMin and repRangeMax too." };
  if (patch.progression) {
    const p = patch.progression;
    const cur = slot.progression;
    const changed: string[] = [];
    const words = (map: Record<string, string>, v: string | null) => map[v ?? ""] ?? v ?? "default";
    if (p.advance !== undefined && p.advance !== cur.advance) {
      slotFields.progressionAdvance = p.advance;
      changed.push(`${words(ADVANCE_WORDS, p.advance)} (was ${words(ADVANCE_WORDS, cur.advance)})`);
    }
    if (p.scope !== undefined && p.scope !== cur.scope) {
      slotFields.progressionScope = p.scope;
      changed.push(`${words(SCOPE_WORDS, p.scope)} (was ${words(SCOPE_WORDS, cur.scope)})`);
    }
    if (p.requiredHits !== undefined && p.requiredHits !== (cur.requiredHits ?? REQUIRED_HITS)) {
      slotFields.progressionRequiredHits = p.requiredHits;
      changed.push(`${p.requiredHits} clears to move (was ${cur.requiredHits ?? REQUIRED_HITS})`);
    }
    if (p.regress !== undefined && p.regress !== cur.regress) {
      slotFields.progressionRegress = p.regress;
      changed.push(`${words(REGRESS_WORDS, p.regress)} (was ${words(REGRESS_WORDS, cur.regress)})`);
    }
    if (p.backoffPct !== undefined && p.backoffPct !== (cur.backoffPct ?? DELOAD_PCT)) {
      slotFields.progressionBackoffPct = p.backoffPct;
      changed.push(`back-off ${p.backoffPct}% (was ${cur.backoffPct ?? DELOAD_PCT}%)`);
    }
    if (p.backoffAfter !== undefined && p.backoffAfter !== (cur.backoffAfter ?? DELOAD_THRESHOLD)) {
      slotFields.progressionBackoffAfter = p.backoffAfter;
      changed.push(`back-off after ${p.backoffAfter} misses (was ${cur.backoffAfter ?? DELOAD_THRESHOLD})`);
    }
    if (p.readiness !== undefined && p.readiness !== cur.readiness) {
      slotFields.progressionReadiness = p.readiness;
      changed.push(`${words(READINESS_WORDS, p.readiness)} (was ${words(READINESS_WORDS, cur.readiness)})`);
    }
    if (p.incrementKg !== undefined && p.incrementKg !== cur.incrementKg) {
      slotFields.overloadIncrementKg = p.incrementKg == null ? null : p.incrementKg.toString();
      changed.push(`steps of ${p.incrementKg == null ? "the engine's choice" : `${kg(p.incrementKg)} kg`} (was ${cur.incrementKg == null ? "the engine's choice" : `${kg(cur.incrementKg)} kg`})`);
    }
    if (changed.length === 0) return { error: `The progression settings of ${slot.exerciseName} are already so.` };
    const rule = { progressionAdvance: cur.advance, progressionScope: cur.scope, progressionRequiredHits: cur.requiredHits };
    // Only the values that moved: a gate sent at its default changes nothing.
    const moved = slotFields as { progressionAdvance?: string; progressionScope?: string; progressionRequiredHits?: number };
    if (judgingRuleChanged(rule, { progressionAdvance: moved.progressionAdvance, progressionScope: moved.progressionScope, progressionRequiredHits: moved.progressionRequiredHits })) stamp = true;
    lines.push({ lead: "Progression", text: changed.join(" · ") });
    phrases.push("progression settings");
  }

  // The weight and reps line leads, as the mock-up shows it.
  if (weight || reps) {
    const r = reps?.to ?? repsText(last);
    const lead = `${count} × ${r.replace(" to ", "-")}`;
    const text = weight
      ? weight.loggedKg != null
        ? `${kg(weight.to)} kg (holds, logged up to ${kg(weight.loggedKg)} kg)`
        : `${kg(weight.to)} kg (was ${kg(weight.from)} kg)`
      : `${kg(last.weightKg ?? 0)} kg · reps ${r} (was ${reps!.from})`;
    lines.unshift({ lead, text: weight && reps ? `${text} · reps ${r} (was ${reps.from})` : text });
  }

  const stays = [
    !weight && "weight",
    !reps && "reps",
    patch.targetRir === undefined && "RIR",
    patch.restSeconds === undefined && "rest",
    !patch.lastSet && "sets",
    !patch.progression && "progression settings",
  ].filter((s): s is string => !!s);

  return {
    updates: [...updates].map(([id, fields]) => ({ id, fields })),
    add,
    remove,
    shifts,
    slot: slotFields,
    stamp,
    weight,
    reps,
    lines,
    phrases,
    stays,
  };
}

/** Reasons the engine moves the weight, and so the ones its direction is read from. */
const WEIGHT_MOVES: ReadonlySet<SetSuggestion["reason"]> = new Set(["progressed", "deload", "re-approach", "reset"]);

/**
 * When the engine "already does" a weight fix. "direction": its next weight
 * moves away from the plan weight the same way as the fix. "as-far": it also
 * goes at least as far as the fix. Owner choice 1 in docs/plans/coach-gaps.md
 * is still open; a yes there switches ENGINE_REFUSAL to "as-far".
 */
export type EngineRefusal = "direction" | "as-far";
export const ENGINE_REFUSAL: EngineRefusal = "direction";

export function engineAlreadyDoes(planKg: number, fixKg: number, engineKg: number, rule: EngineRefusal = ENGINE_REFUSAL): boolean {
  const fix = Math.sign(fixKg - planKg);
  if (fix === 0 || Math.sign(engineKg - planKg) !== fix) return false;
  return rule === "direction" || (fix < 0 ? engineKg <= fixKg : engineKg >= fixKg);
}

/**
 * The refusal when the engine already moves the same way as the patch: a
 * lower weight when its next step is already lower, a higher one when its
 * next step is already higher, more reps when it already adds reps. Null
 * otherwise. Both directions are read from the plan weight, which is what the
 * fix changes (`engineAlreadyDoes`).
 */
export function engineMovesSameWay(plan: FixPlan, s: SetSuggestion | null, exerciseName: string): string | null {
  if (!s) return null;
  const weightMove = WEIGHT_MOVES.has(s.reason) || (s.reason === "retry" && s.suggestedReps === undefined);
  if (plan.weight && weightMove && engineAlreadyDoes(plan.weight.from, plan.weight.to, s.suggestedWeightKg)) {
    const lowers = s.suggestedWeightKg < plan.weight.from;
    return `The engine already ${lowers ? "lowers" : "raises"} ${exerciseName} to ${kg(s.suggestedWeightKg)} kg next session. No change is needed.`;
  }
  if (plan.reps && s.reason === "progressed-reps" && s.suggestedReps !== undefined) {
    if (parseInt(plan.reps.to) > parseInt(plan.reps.lastFrom)) return `The engine already adds reps to ${exerciseName} next session (${s.suggestedReps}). No change is needed.`;
  }
  return null;
}

/**
 * The refusal for the slot: only when the next step of every working set
 * moves the same way as the patch, since under a per-set scope one set can
 * back off while the others hold. Null otherwise.
 */
export function engineRefusal(plan: FixPlan, steps: readonly (SetSuggestion | null)[], exerciseName: string): string | null {
  const each = steps.map((s) => engineMovesSameWay(plan, s, exerciseName));
  return each.length > 0 && each.every((r) => r != null) ? each[0] : null;
}

/** The engine's own next step, in one line. */
export function engineLine(s: SetSuggestion | null): string {
  if (!s) return "The engine has no step yet. Nothing of this exercise is logged in this program.";
  const at = `${kg(s.basedOnWeightKg)} kg`;
  const clears = `${s.hitsAchieved ?? 0} of ${s.hitsRequired ?? 0} sessions on target at ${at}`;
  switch (s.reason) {
    case "progressed":
      return `The engine would go to ${kg(s.suggestedWeightKg)} kg next (${clears}).`;
    case "deload":
      return `The engine would back off to ${kg(s.suggestedWeightKg)} kg next, after missed sessions at ${at}.`;
    case "re-approach":
      return `The engine would go to ${kg(s.suggestedWeightKg)} kg next, back after a break.`;
    case "retry":
      return s.suggestedReps !== undefined
        ? `The engine would ask for ${s.suggestedReps} reps at ${at} next.`
        : `The engine would go back to ${kg(s.suggestedWeightKg)} kg next.`;
    case "reset":
      return `The engine would go to ${kg(s.suggestedWeightKg)} kg${s.suggestedReps !== undefined ? ` for ${s.suggestedReps} reps` : ""} next.`;
    case "progressed-reps":
      return `The engine would go to ${s.suggestedReps} reps at ${at} next.`;
    case "manual":
      return `The engine proposes nothing, the progression is manual. Last ${at}.`;
    default:
      return `The engine holds ${at} next (${clears}).`;
  }
}

/** A logged session of the slot, for the data lines: newest first, working sets only. */
export type LoggedSession = { date: string; sets: { reps: number | null; weightKg: number; rir: number | null }[] };

/** "Mon 7 Dec · 80 kg × 5, 5, 4 · RIR 2, 1, 0" */
export function loggedLine(s: LoggedSession, dateText: string): string {
  const weights = [...new Set(s.sets.map((x) => x.weightKg))];
  const work =
    weights.length === 1
      ? `${kg(weights[0])} kg × ${s.sets.map((x) => x.reps ?? 0).join(", ")}`
      : s.sets.map((x) => `${kg(x.weightKg)} × ${x.reps ?? 0}`).join(", ");
  const rir = s.sets.some((x) => x.rir != null) ? ` · RIR ${s.sets.map((x) => (x.rir == null ? "-" : x.rir)).join(", ")}` : "";
  return `Logged ${dateText} · ${work}${rir}`;
}

/** The card's scope line: the program and the coming sessions that run it. */
export function scopeLine(program: string, next: { dateText: string; more: number } | null): string {
  if (!next) return `${program}, every session from now on`;
  return `${program}, every session · ${next.dateText}${next.more > 0 ? ` and ${next.more} more` : ""}`;
}

/** The line of what stays, and what the engine then does. */
export function staysLine(plan: FixPlan): string {
  const list = plan.stays.map((s, i) => (i === 0 ? s[0].toUpperCase() + s.slice(1) : s));
  const stays = list.length === 0 ? "" : `${list.length === 1 ? list[0] : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`} stay.`;
  const engine = plan.stamp
    ? plan.weight && plan.weight.to <= plan.weight.from
      ? ` The engine then builds from ${kg(plan.weight.to)} kg.`
      : " The engine then judges only sessions after this change."
    : "";
  return `${stays}${engine}`.trim();
}

/** The warning box: what Undo keeps, when the engine's start date moves. */
export function undoWarning(plan: FixPlan): { label: string; text: string } | null {
  if (!plan.stamp) return null;
  return {
    label: "Undo",
    text: `puts ${plan.weight && plan.weight.loggedKg == null && plan.phrases.length === 1 ? `${kg(plan.weight.from)} kg${plan.lines.some((l) => l.lead === "Warm-up" && l.text !== "Stays as it is") ? " and the warm-ups" : ""}` : "the old values"} back. After Undo, sessions before this change still do not count for the engine.`,
  };
}

/** The card's title: the exercise and its change, or the count of changes. */
export function strengthFixTitle(exerciseName: string, plan: FixPlan): string {
  const p = plan.phrases;
  return `${exerciseName} · ${p.length <= 2 ? p.join(" and ") : `${p.length} changes`}`;
}
