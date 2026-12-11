import {
  engineAlreadyDoes,
  engineLine,
  engineMovesSameWay,
  engineRefusal,
  loggedLine,
  planStrengthFix,
  scopeLine,
  snapWeight,
  staysLine,
  strengthFixTitle,
  strengthPatchSchema,
  undoWarning,
  warmupWeight,
  type FixPlan,
  type FixSet,
  type FixSlot,
} from "@/lib/utils/strength-fix";
import type { SetSuggestion } from "@/types/workout";
import { describe, expect, it } from "vitest";

/**
 * The strength correction's plan of rows and its card text
 * (docs/plans/coach-gaps.md, package 5). Made-up weights.
 */

const set = (id: number, setNumber: number, o: Partial<FixSet> = {}): FixSet => ({
  id,
  setNumber,
  setType: "working",
  targetReps: 5,
  repRangeMin: null,
  repRangeMax: null,
  targetRir: null,
  weightKg: 80,
  restTimeSeconds: 150,
  ...o,
});

function slot(o: Partial<FixSlot> = {}): FixSlot {
  return {
    exerciseName: "Bench press",
    equipment: "barbell",
    weightStack: null,
    strength: true,
    progression: { advance: "load", scope: "all", requiredHits: null, regress: "backoff", backoffPct: null, backoffAfter: null, readiness: "hold", incrementKg: 2.5 },
    sets: [
      set(1, 1, { setType: "warmup", weightKg: 20, targetReps: 10 }),
      set(2, 2, { setType: "warmup", weightKg: 50, targetReps: 5 }),
      set(3, 3),
      set(4, 4),
      set(5, 5),
    ],
    ...o,
  };
}

function plan(s: FixSlot, patch: Parameters<typeof planStrengthFix>[1], last: number | null = 80): FixPlan {
  const p = planStrengthFix(s, patch, last);
  if ("error" in p) throw new Error(p.error);
  return p;
}

const suggestion = (o: Partial<SetSuggestion>): SetSuggestion =>
  ({ suggestedWeightKg: 80, basedOnWeightKg: 80, basedOnReps: 5, basedOnFeeling: "OK", basedOnDate: "2026-12-07", basedOnHitCount: 0, hitsAchieved: 1, hitsRequired: 2, reason: "held", ...o }) as SetSuggestion;

describe("snapWeight", () => {
  it("snaps to the equipment's smallest step", () => {
    expect(snapWeight(71, "barbell", null)).toBe(70);
    expect(snapWeight(21, "dumbbell", null)).toBe(22);
    expect(snapWeight(18, "kettlebell", null)).toBe(20);
    expect(snapWeight(41, "machine", null)).toBe(41.25);
    expect(snapWeight(7, "bodyweight", null)).toBe(7);
  });

  it("snaps a weight stack machine to its nearest rung", () => {
    expect(snapWeight(41, "machine", "kg4_5")).toBe(40.5);
    expect(snapWeight(43, "cable", "kg5")).toBe(45);
    // A barbell never learns a stack.
    expect(snapWeight(71, "barbell", "kg5")).toBe(70);
  });
});

describe("warmupWeight", () => {
  it("scales with the working weight on 2.5 kg plates, keeps the empty bar and stays below the working weight", () => {
    expect(warmupWeight(20, 80, 70)).toBe(20);
    expect(warmupWeight(60, 80, 70)).toBe(52.5);
    expect(warmupWeight(60, 80, 100)).toBe(75);
    expect(warmupWeight(75, 80, 60)).toBe(57.5);
    expect(warmupWeight(40, 0, 60)).toBe(40);
  });
});

describe("planStrengthFix", () => {
  it("a lower working weight changes the working sets and the barbell warm-ups in place, and stamps the engine", () => {
    const p = plan(slot(), { weightKg: 70 });
    expect(p.updates).toEqual([
      { id: 2, fields: { weightKg: 45 } },
      { id: 3, fields: { weightKg: 70 } },
      { id: 4, fields: { weightKg: 70 } },
      { id: 5, fields: { weightKg: 70 } },
    ]);
    expect(p).toMatchObject({ add: null, remove: null, shifts: [], slot: {}, stamp: true, weight: { from: 80, to: 70 } });
    expect(strengthFixTitle("Bench press", p)).toBe("Bench press · working weight 80 → 70 kg");
    expect(staysLine(p)).toBe("Reps, RIR, rest, sets and progression settings stay. The engine then builds from 70 kg.");
    expect(undoWarning(p)).toEqual({ label: "Undo", text: "puts 80 kg and the warm-ups back. After Undo, sessions before this change still do not count for the engine." });
    expect(undoWarning(plan(slot({ sets: [set(1, 1), set(2, 2), set(3, 3)] }), { weightKg: 70 }))!.text).toBe("puts 80 kg back. After Undo, sessions before this change still do not count for the engine.");
    // Undo puts back every value of the card, not only the weight (journey review, round 2).
    expect(undoWarning(plan(slot(), { weightKg: 70, targetReps: 6 }))!.text).toBe("puts the old values back. After Undo, sessions before this change still do not count for the engine.");
  });

  it("leaves dumbbell warm-ups alone and says so", () => {
    const p = plan(slot({ equipment: "dumbbell", sets: [set(1, 1, { setType: "warmup", weightKg: 10 }), set(2, 2, { weightKg: 24 })] }), { weightKg: 21 }, 24);
    expect(p.updates).toEqual([{ id: 2, fields: { weightKg: 22 } }]);
    expect(p.lines).toContainEqual({ lead: "Warm-up", text: "Stays as it is" });
  });

  it("stamps a weight below the last logged one even when the plan was lower", () => {
    // The chips moved the lifter to 80 kg; the plan still says 60.
    const s = slot({ sets: [set(3, 1, { weightKg: 60 })] });
    expect(plan(s, { weightKg: 70 }, 80).stamp).toBe(true);
    expect(plan(s, { weightKg: 70 }, null).stamp).toBe(false);
  });

  it("does not stamp a higher weight, a new rep target, the rest, a set count or an increment (SI-9a)", () => {
    expect(plan(slot(), { weightKg: 85 }).stamp).toBe(false);
    expect(plan(slot(), { targetReps: 6 }).stamp).toBe(false);
    expect(plan(slot(), { restSeconds: 180 }).stamp).toBe(false);
    expect(plan(slot(), { lastSet: "add" }).stamp).toBe(false);
    expect(plan(slot(), { progression: { incrementKg: 1.25 } }).stamp).toBe(false);
  });

  it("stamps a rep range, a RIR cap and a rule of judging (SI-40a)", () => {
    const range = plan(slot(), { repRangeMin: 6, repRangeMax: 8 });
    expect(range.stamp).toBe(true);
    // The target moves into the range, as the exercise sheet writes it.
    expect(range.updates.find((u) => u.id === 3)!.fields).toEqual({ targetReps: 6, repRangeMin: 6, repRangeMax: 8 });
    expect(plan(slot(), { targetRir: 2 }).stamp).toBe(true);
    expect(plan(slot(), { progression: { requiredHits: 3 } }).stamp).toBe(true);
    expect(plan(slot(), { progression: { regress: "hold" } }).stamp).toBe(false);
  });

  it("adds the last working set after it and moves the sets behind it", () => {
    const s = slot({ sets: [set(3, 1), set(4, 2), set(9, 3, { setType: "warmup", weightKg: 40 })] });
    const p = plan(s, { lastSet: "add" });
    expect(p.add).toEqual({ copyOf: 4, setNumber: 3 });
    expect(p.shifts).toEqual([{ id: 9, setNumber: 4 }]);
    expect(p.lines).toEqual([{ lead: "Sets", text: "3 (was 2)" }]);
  });

  it("removes the last working set, never the only one", () => {
    const p = plan(slot(), { lastSet: "remove", weightKg: 75 });
    expect(p.remove).toBe(5);
    expect(p.updates.map((u) => u.id)).not.toContain(5);
    expect(p.lines[0]).toEqual({ lead: "2 × 5", text: "75 kg (was 80 kg)" });
    // Each part of the title reads "what from → to", the set count too (journey review, round 1).
    expect(strengthFixTitle("Bench press", plan(slot(), { lastSet: "remove", targetReps: 3 }))).toBe("Bench press · reps 5 → 3 and sets 3 → 2");
    expect(planStrengthFix(slot({ sets: [set(3, 1)] }), { lastSet: "remove" }, null)).toEqual({ error: expect.stringContaining("one working set") });
  });

  it("refuses what it cannot change well", () => {
    expect(planStrengthFix(slot({ strength: false }), { weightKg: 70 }, null)).toMatchObject({ error: expect.stringContaining("not a strength exercise") });
    const pyramid = slot({ sets: [set(3, 1, { weightKg: 70 }), set(4, 2, { weightKg: 80 })] });
    expect(planStrengthFix(pyramid, { weightKg: 75 }, null)).toMatchObject({ error: expect.stringContaining("different weights (70, 80 kg)") });
    expect(planStrengthFix(slot(), { weightKg: 81 }, null)).toMatchObject({ error: "The working weight of Bench press is already 80 kg (81 kg snaps to it)." });
    expect(planStrengthFix(slot(), { targetReps: 5 }, null)).toMatchObject({ error: "The reps of Bench press are already 5." });
    expect(planStrengthFix(slot(), { progression: { advance: "double" } }, null)).toMatchObject({ error: expect.stringContaining("needs a rep range") });
  });

  it("changes the rep target inside a range, and says so (code review of #325, round 3)", () => {
    const ranged = (id: number, n: number) => set(id, n, { targetReps: 6, repRangeMin: 6, repRangeMax: 8 });
    const s = slot({ sets: [ranged(3, 1), ranged(4, 2), ranged(5, 3)] });
    const p = plan(s, { targetReps: 8 });
    expect(p.updates.map((u) => u.fields)).toEqual([{ targetReps: 8 }, { targetReps: 8 }, { targetReps: 8 }]);
    expect(p.phrases).toEqual(["reps 6 in 6 to 8 → 8 in 6 to 8"]);
    expect(planStrengthFix(s, { targetReps: 6 }, null)).toMatchObject({ error: "The reps of Bench press are already 6 to 8." });
  });

  it("holds the plan weight when a heavier session would come back as a retry (code review of #325, round 3)", () => {
    const seventy = slot({ sets: [set(3, 1, { weightKg: 70 }), set(4, 2, { weightKg: 70 }), set(5, 3, { weightKg: 70 })] });
    const p = plan(seventy, { weightKg: 70 }, 80);
    expect(p.stamp).toBe(true);
    expect(p.updates).toEqual([]);
    expect(p.lines[0]).toEqual({ lead: "3 × 5", text: "70 kg (holds, logged up to 80 kg)" });
    expect(strengthFixTitle("Bench press", p)).toBe("Bench press · hold 70 kg");
    expect(staysLine(p)).toContain("The engine then builds from 70 kg.");
    // Nothing heavier logged: the weight is already the plan.
    expect(planStrengthFix(seventy, { weightKg: 70 }, 70)).toMatchObject({ error: "The working weight of Bench press is already 70 kg." });
  });

  it("refuses to remove the rep range of a slot that stays on double progression (code review of #325, round 2)", () => {
    const ranged = (id: number, n: number) => set(id, n, { targetReps: 10, repRangeMin: 8, repRangeMax: 12 });
    const double = slot({
      progression: { ...slot().progression, advance: "double" },
      sets: [ranged(3, 1), ranged(4, 2), ranged(5, 3)],
    });
    expect(planStrengthFix(double, { repRangeMin: null, repRangeMax: null }, null)).toMatchObject({ error: expect.stringContaining("needs a rep range") });
    // Leaving double progression in the same patch is fine.
    expect(planStrengthFix(double, { repRangeMin: null, repRangeMax: null, progression: { advance: "load" } }, null)).not.toHaveProperty("error");
  });
});

describe("strengthPatchSchema", () => {
  it("refuses keys it does not know, a half range and an empty patch", () => {
    expect(strengthPatchSchema.safeParse({ exerciseId: 3 }).success).toBe(false);
    expect(strengthPatchSchema.safeParse({ setType: "warmup" }).success).toBe(false);
    expect(strengthPatchSchema.safeParse({ repRangeMin: 6 }).success).toBe(false);
    expect(strengthPatchSchema.safeParse({ repRangeMin: 8, repRangeMax: 6 }).success).toBe(false);
    expect(strengthPatchSchema.safeParse({}).success).toBe(false);
    expect(strengthPatchSchema.safeParse({ progression: {} }).success).toBe(false);
    expect(strengthPatchSchema.safeParse({ progression: { applyToPlan: true } }).success).toBe(false);
    expect(strengthPatchSchema.safeParse({ repRangeMin: null, repRangeMax: null }).success).toBe(true);
  });
});

describe("engineMovesSameWay", () => {
  const lower = plan(slot(), { weightKg: 70 });
  const higher = plan(slot(), { weightKg: 85 });

  it("refuses a change the engine already makes", () => {
    expect(engineMovesSameWay(lower, suggestion({ reason: "deload", suggestedWeightKg: 72.5 }), "Bench press")).toBe(
      "The engine already lowers Bench press to 72.5 kg next session. No change is needed.",
    );
    expect(engineMovesSameWay(higher, suggestion({ reason: "progressed", suggestedWeightKg: 82.5 }), "Bench press")).toBe(
      "The engine already raises Bench press to 82.5 kg next session. No change is needed.",
    );
    const reps = plan(slot(), { targetReps: 6 });
    expect(engineMovesSameWay(reps, suggestion({ reason: "progressed-reps", suggestedReps: 6 }), "Bench press")).toContain("already adds reps");
  });

  it("refuses more reps the engine already adds when the working sets have different reps (code review of #325, round 2)", () => {
    const uneven = slot({ sets: [set(3, 1), set(4, 2), set(5, 3, { targetReps: 4 })] });
    const reps = plan(uneven, { targetReps: 6 });
    expect(engineMovesSameWay(reps, suggestion({ reason: "progressed-reps", suggestedReps: 6 }), "Bench press")).toContain("already adds reps");
  });

  it("reads both directions from the plan weight, not the last logged one (code review of #325)", () => {
    // Plan 80, last session 70 cleared, so the engine goes to 72.5: below the plan.
    const fromSeventy = suggestion({ reason: "progressed", basedOnWeightKg: 70, suggestedWeightKg: 72.5 });
    expect(engineMovesSameWay(plan(slot(), { weightKg: 75 }), fromSeventy, "Bench press")).toBe(
      "The engine already lowers Bench press to 72.5 kg next session. No change is needed.",
    );
    expect(engineMovesSameWay(plan(slot(), { weightKg: 85 }), fromSeventy, "Bench press")).toBeNull();
  });

  it("refuses only when the engine goes as far as the fix, under the as-far rule (owner choice 1)", () => {
    const fromSeventy = suggestion({ reason: "progressed", basedOnWeightKg: 70, suggestedWeightKg: 72.5 });
    expect(engineAlreadyDoes(80, 75, 72.5, "direction")).toBe(true);
    expect(engineAlreadyDoes(80, 75, 72.5, "as-far")).toBe(true);
    expect(engineAlreadyDoes(80, 70, 72.5, "direction")).toBe(true);
    expect(engineAlreadyDoes(80, 70, 72.5, "as-far")).toBe(false);
    expect(engineAlreadyDoes(80, 85, 82.5, "as-far")).toBe(false);
    expect(engineAlreadyDoes(80, 85, 87.5, "as-far")).toBe(true);
    expect(engineAlreadyDoes(80, 70, 80, "direction")).toBe(false);
    expect(engineMovesSameWay(plan(slot(), { weightKg: 75 }), fromSeventy, "Bench press")).not.toBeNull();
  });

  it("refuses only when every working set's next step moves the same way (code review of #325, round 3)", () => {
    const deload = suggestion({ reason: "deload", suggestedWeightKg: 72.5 });
    const held = suggestion({ reason: "held" });
    expect(engineRefusal(lower, [deload, held, held], "Bench press")).toBeNull();
    expect(engineRefusal(lower, [deload, deload, deload], "Bench press")).toBe("The engine already lowers Bench press to 72.5 kg next session. No change is needed.");
    expect(engineRefusal(lower, [], "Bench press")).toBeNull();
  });

  it("lets through a change against the engine's direction, or when it holds", () => {
    expect(engineMovesSameWay(lower, suggestion({ reason: "progressed", suggestedWeightKg: 82.5 }), "Bench press")).toBeNull();
    expect(engineMovesSameWay(lower, suggestion({ reason: "held" }), "Bench press")).toBeNull();
    expect(engineMovesSameWay(lower, null, "Bench press")).toBeNull();
  });
});

describe("the card's lines", () => {
  it("says the engine's own next step", () => {
    expect(engineLine(suggestion({ reason: "progressed", suggestedWeightKg: 82.5, hitsAchieved: 2 }))).toBe("The engine would go to 82.5 kg next (2 of 2 sessions on target at 80 kg).");
    expect(engineLine(suggestion({ reason: "held" }))).toBe("The engine holds 80 kg next (1 of 2 sessions on target at 80 kg).");
    expect(engineLine(null)).toBe("The engine has no step yet. Nothing of this exercise is logged in this program.");
  });

  it("writes logged sets, the scope, and no colons", () => {
    expect(loggedLine({ date: "2026-12-07", sets: [5, 5, 4].map((reps) => ({ reps, weightKg: 80, rir: reps === 4 ? 0 : 1 })) }, "Mon 7 Dec")).toBe(
      "Logged Mon 7 Dec · 80 kg × 5, 5, 4 · RIR 1, 1, 0",
    );
    expect(loggedLine({ date: "2026-12-07", sets: [{ reps: 5, weightKg: 80, rir: null }, { reps: 3, weightKg: 77.5, rir: null }] }, "Mon 7 Dec")).toBe("Logged Mon 7 Dec · 80 × 5, 77.5 × 3");
    expect(scopeLine("Strength A", { dateText: "Mon 14 Dec", more: 5 })).toBe("Strength A, every session · Mon 14 Dec and 5 more");
    expect(scopeLine("Strength A", { dateText: "Mon 14 Dec", more: 0 })).toBe("Strength A, every session · Mon 14 Dec");
    expect(scopeLine("Strength A", null)).toBe("Strength A, every session from now on");
    const p = plan(slot(), { weightKg: 70, targetReps: 6, restSeconds: 180, lastSet: "add", targetRir: 2, progression: { requiredHits: 3 } });
    const text = [strengthFixTitle("Bench press", p), staysLine(p), ...p.lines.flatMap((l) => [l.lead, l.text])].join(" ");
    // Times read 3:00; no other colon, and no em dash.
    expect(text).not.toMatch(/\D:|:\D|—/);
    expect(strengthFixTitle("Bench press", p)).toBe("Bench press · 6 changes");
  });
});
