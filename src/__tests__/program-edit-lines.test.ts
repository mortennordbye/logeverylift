import type { ExerciseSnap, ProgramSnapshot, Row } from "@/lib/utils/plan-revisions";
import { programEditCard, setListText } from "@/lib/utils/program-edit-lines";
import { describe, expect, it } from "vitest";

/**
 * The card text of a program edit from the coach chat
 * (docs plan "chat program edits"). Made-up weights.
 */

let nextSetId = 1000;
const set = (setNumber: number, o: Partial<Row> = {}): Row => ({
  id: nextSetId++,
  setNumber,
  setType: "working",
  targetReps: 5,
  repRangeMin: null,
  repRangeMax: null,
  weightKg: "100.00",
  durationSeconds: null,
  distanceMeters: null,
  targetRir: null,
  restTimeSeconds: 180,
  ...o,
});
const sets = (n: number, o: Partial<Row> = {}) => Array.from({ length: n }, (_, i) => set(i + 1, o));
const slot = (id: number, exerciseId: number, exerciseName: string, orderIndex: number, s: Row[]): ExerciseSnap => ({
  id,
  exerciseId,
  exerciseName,
  orderIndex,
  notes: null,
  progressionAdvance: "manual",
  progressionScope: "all",
  progressionRequiredHits: null,
  progressionRegress: "backoff",
  progressionBackoffPct: 10,
  progressionBackoffAfter: 3,
  progressionReadiness: "hold",
  overloadIncrementKg: null,
  overloadIncrementReps: 0,
  sets: s,
});
const snap = (name: string, exercises: ExerciseSnap[]): ProgramSnapshot => ({ v: 1, program: { id: 7, name }, exercises });

const squat = slot(1, 11, "Back squat", 0, sets(3));
const bench = slot(2, 12, "Bench press", 1, sets(3, { weightKg: "80", restTimeSeconds: 150 }));
const legExt = slot(3, 13, "Leg extension", 2, sets(3, { targetReps: 12, weightKg: "40", restTimeSeconds: 60 }));
const base = snap("Strength A", [squat, bench, legExt]);

const card = (after: ProgramSnapshot, opts = {}) => {
  const r = programEditCard(base, after, opts);
  if ("error" in r) throw new Error(r.error);
  return r;
};
const allText = (r: ReturnType<typeof card>) => [
  r.title,
  r.lines.scope ?? "",
  ...(r.lines.steps ?? []).flatMap((s) => [s.lead, s.text]),
  ...(r.lines.data ?? []),
  r.lines.warning?.label ?? "",
  r.lines.warning?.text ?? "",
];

describe("setListText", () => {
  it("counts a run of the same set and puts the shared rest at the end", () => {
    expect(setListText(sets(3))).toBe("3 × 5 · 100 kg · rest 3 min");
  });

  it("names warm-ups, a rep range, RIR and a pyramid", () => {
    const list = [
      set(1, { setType: "warmup", weightKg: "60", restTimeSeconds: 60 }),
      set(2, { targetReps: 8, repRangeMin: 6, repRangeMax: 8, weightKg: "90", targetRir: 2 }),
      set(3, { targetReps: 5, weightKg: "100" }),
      set(4, { targetReps: 3, weightKg: "107.5" }),
    ];
    expect(setListText(list)).toBe("Warm-up 1 × 5 · 60 kg, 1 × 6-8 · 90 kg · RIR 2, 1 × 5 · 100 kg, 1 × 3 · 107.5 kg · rest 3 min");
  });

  it("gives each run its rest when the working rests differ", () => {
    expect(setListText([set(1, { restTimeSeconds: 120 }), set(2, { targetReps: 8, weightKg: "80", restTimeSeconds: 90 })])).toBe(
      "1 × 5 · 100 kg · rest 2 min, 1 × 8 · 80 kg · rest 1 min 30 s",
    );
  });

  it("reads timed and distance sets", () => {
    expect(setListText(sets(3, { targetReps: null, weightKg: null, durationSeconds: 45, restTimeSeconds: 0 }))).toBe("3 × 45 s");
    expect(setListText(sets(2, { targetReps: null, weightKg: null, distanceMeters: 400, restTimeSeconds: 90 }))).toBe("2 × 400 m · rest 1 min 30 s");
    expect(setListText([])).toBe("No sets");
  });
});

describe("programEditCard", () => {
  it("swap: Before, After and Place, and the history warning", () => {
    const front = slot(1, 21, "Front squat", 0, sets(3, { weightKg: "80" }));
    const r = card(snap("Strength A", [front, bench, legExt]));
    expect(r.title).toBe("Strength A · Back squat becomes Front squat");
    expect(r.lines.scope).toBe("Strength A, every session from now on");
    expect(r.lines.steps).toEqual([
      { lead: "Before", text: "3 × 5 · 100 kg · rest 3 min" },
      { lead: "After", text: "3 × 5 · 80 kg · rest 3 min" },
      { lead: "Place", text: "First exercise, as before" },
    ]);
    expect(r.lines.warning).toEqual({ label: "History", text: "stays for Back squat. Front squat starts its own progression." });
  });

  it("swap that clears the weight stack says Undo does not bring it back", () => {
    const front = slot(1, 21, "Front squat", 0, sets(3, { weightKg: "80" }));
    const r = card(snap("Strength A", [front, bench, legExt]), { swapClearsStack: true });
    expect(r.lines.warning?.text).toBe("stays for Back squat. Front squat starts its own progression. Undo does not bring the learned weight stack back.");
  });

  it("takes the exercise name from the map before the snapshot", () => {
    const front = slot(1, 21, "Old name", 0, sets(3));
    const r = card(snap("Strength A", [front, bench, legExt]), { exerciseNames: new Map([[21, "Front squat"]]) });
    expect(r.title).toBe("Strength A · Back squat becomes Front squat");
  });

  it("add: the new sets and where the exercise goes", () => {
    const rdl = slot(9, 31, "Romanian deadlift", 1, sets(3, { targetReps: 8, weightKg: "70", restTimeSeconds: 120 }));
    const r = card(snap("Strength A", [squat, rdl, { ...bench, orderIndex: 2 }, { ...legExt, orderIndex: 3 }]));
    expect(r.title).toBe("Strength A · add Romanian deadlift");
    expect(r.lines.steps).toEqual([
      { lead: "Before", text: "Not in the program" },
      { lead: "After", text: "3 × 8 · 70 kg · rest 2 min" },
      { lead: "Place", text: "Second exercise, after Back squat" },
    ]);
    expect(r.lines.warning).toBeUndefined();
  });

  it("add as the first exercise names the one after it", () => {
    const rdl = slot(9, 31, "Romanian deadlift", -1, sets(3));
    const r = card(snap("Strength A", [rdl, squat, bench, legExt]));
    expect(r.lines.steps?.at(-1)).toEqual({ lead: "Place", text: "First exercise, before Back squat" });
  });

  it("remove: the old sets and the history warning", () => {
    const r = card(snap("Strength A", [squat, bench]));
    expect(r.title).toBe("Strength A · remove Leg extension");
    expect(r.lines.steps).toEqual([
      { lead: "Before", text: "3 × 12 · 40 kg · rest 1 min" },
      { lead: "After", text: "Not in the program" },
    ]);
    expect(r.lines.warning).toEqual({ label: "History", text: "stays for Leg extension." });
  });

  it("reorder: the order before and after, and no other change", () => {
    const r = card(snap("Strength A", [{ ...bench, orderIndex: 0 }, { ...squat, orderIndex: 1 }, legExt]));
    expect(r.title).toBe("Strength A · new order");
    expect(r.lines.steps).toEqual([
      { lead: "Before", text: "Back squat, Bench press, Leg extension" },
      { lead: "After", text: "Bench press, Back squat, Leg extension" },
    ]);
  });

  it("a removal that moves the others up is not a reorder", () => {
    const r = card(snap("Strength A", [{ ...bench, orderIndex: 0 }, { ...legExt, orderIndex: 1 }]));
    expect(r.title).toBe("Strength A · remove Back squat");
  });

  it("new set list: the old and new lists", () => {
    const pyramid = [set(1, { targetReps: 8, weightKg: "70" }), set(2, { targetReps: 6, weightKg: "75" }), set(3, { targetReps: 4, weightKg: "80" })];
    const r = card(snap("Strength A", [squat, { ...bench, sets: pyramid }, legExt]));
    expect(r.title).toBe("Bench press · new set list");
    expect(r.lines.steps).toEqual([
      { lead: "Before", text: "3 × 5 · 80 kg · rest 2 min 30 s" },
      { lead: "After", text: "1 × 8 · 70 kg, 1 × 6 · 75 kg, 1 × 4 · 80 kg · rest 3 min" },
    ]);
  });

  it("the same sets with new ids and a decimal weight as a number is no change", () => {
    const same = sets(3, { weightKg: 80, restTimeSeconds: 150 });
    expect(programEditCard(base, snap("Strength A", [squat, { ...bench, sets: same }, legExt]))).toEqual({
      error: "The edit changes nothing on Strength A that the card shows.",
    });
  });

  it("rename", () => {
    const r = card(snap("Lower A", [squat, bench, legExt]));
    expect(r.title).toBe("Strength A becomes Lower A");
    expect(r.lines.steps).toEqual([
      { lead: "Before", text: "Strength A" },
      { lead: "After", text: "Lower A" },
    ]);
  });

  it("scope names the coming sessions as the strength card does", () => {
    const r = card(snap("Lower A", [squat, bench, legExt]), { coming: { dateText: "Tue 15 Dec", more: 3 } });
    expect(r.lines.scope).toBe("Strength A, every session · Tue 15 Dec and 3 more");
  });

  it("two changes: both in the title, a named head row before each", () => {
    const front = slot(1, 21, "Front squat", 0, sets(3, { weightKg: "80" }));
    const r = card(snap("Strength A", [front, bench]));
    expect(r.title).toBe("Strength A · Back squat becomes Front squat and remove Leg extension");
    expect(r.lines.steps).toEqual([
      { lead: "Back squat", text: "Becomes Front squat" },
      { lead: "Before", text: "3 × 5 · 100 kg · rest 3 min" },
      { lead: "After", text: "3 × 5 · 80 kg · rest 3 min" },
      { lead: "Place", text: "First exercise, as before" },
      { lead: "Leg extension", text: "Remove" },
      { lead: "Before", text: "3 × 12 · 40 kg · rest 1 min" },
      { lead: "After", text: "Not in the program" },
    ]);
    expect(r.lines.warning?.text).toBe("stays for Back squat and Leg extension. Front squat starts its own progression.");
  });

  it("three or more changes: the title counts them", () => {
    const rdl = slot(9, 31, "Romanian deadlift", 3, sets(3));
    const r = card(snap("Lower A", [{ ...bench, orderIndex: 0 }, { ...squat, orderIndex: 1 }, rdl]));
    expect(r.title).toBe("Strength A · 4 changes");
    expect(r.lines.steps?.filter((s) => s.lead !== "Before" && s.lead !== "After" && s.lead !== "Place")).toEqual([
      { lead: "Name", text: "Rename to Lower A" },
      { lead: "Order", text: "New order" },
      { lead: "Romanian deadlift", text: "Add" },
      { lead: "Leg extension", text: "Remove" },
    ]);
  });

  it("progression: one row per setting that changes, in the strength card's words", () => {
    const r = card(
      snap("Strength A", [
        squat,
        { ...bench, progressionAdvance: "double", progressionScope: "first", progressionRequiredHits: 3, progressionBackoffPct: 15, overloadIncrementKg: "2.50", overloadIncrementReps: 2 },
        legExt,
      ]),
    );
    expect(r.title).toBe("Bench press · new progression");
    expect(r.lines.steps).toEqual([
      { lead: "Advance", text: "double progression (was manual)" },
      { lead: "Scope", text: "the first set decides (was every set decides)" },
      { lead: "Gate", text: "3 clears to move (was 2)" },
      { lead: "Back-off", text: "back-off 15% (was 10%)" },
      { lead: "Step", text: "steps of 2.5 kg (was the engine's choice)" },
      { lead: "Step", text: "steps of 2 reps (was the engine's choice)" },
    ]);
  });

  it("progression: regress, back-off wait, readiness, and a time step", () => {
    const r = card(snap("Strength A", [squat, bench, { ...legExt, progressionRegress: "hold", progressionBackoffAfter: 4, progressionReadiness: "reduce", progressionAdvance: "duration", overloadIncrementReps: 5 }]));
    expect(r.lines.steps).toEqual([
      { lead: "Advance", text: "duration (was manual)" },
      { lead: "Misses", text: "holds after misses (was backs off after misses)" },
      { lead: "Back-off", text: "back-off after 4 misses (was 3)" },
      { lead: "Readiness", text: "lowers on a low day (was holds on a low day)" },
      { lead: "Step", text: "steps of 5 s (was the engine's choice)" },
    ]);
  });

  it("the required hits at their default is no change", () => {
    expect("error" in programEditCard(base, snap("Strength A", [squat, { ...bench, progressionRequiredHits: 2 }, legExt]))).toBe(true);
  });

  it("note: new, changed and removed, never the text", () => {
    const withNote = snap("Strength A", [squat, { ...bench, notes: "Pause on the chest" }, legExt]);
    const added = card(withNote);
    expect(added.title).toBe("Bench press · new note");
    expect(added.lines.steps).toEqual([{ lead: "Note", text: "New note" }]);
    const changed = programEditCard(withNote, snap("Strength A", [squat, { ...bench, notes: "Touch and go" }, legExt]));
    expect("error" in changed ? null : changed.lines.steps).toEqual([{ lead: "Note", text: "Note changed" }]);
    const removed = programEditCard(withNote, snap("Strength A", [squat, { ...bench, notes: "" }, legExt]));
    expect("error" in removed ? null : removed.lines.steps).toEqual([{ lead: "Note", text: "Note removed" }]);
    expect(JSON.stringify([added, changed, removed])).not.toContain("Pause");
  });

  it("new sets, progression and note on one exercise make one change", () => {
    const r = card(snap("Strength A", [squat, { ...bench, sets: sets(4, { weightKg: "80", restTimeSeconds: 150 }), progressionAdvance: "load", notes: "x" }, legExt]));
    expect(r.title).toBe("Bench press · new set list, progression and note");
    expect(r.lines.steps).toEqual([
      { lead: "Before", text: "3 × 5 · 80 kg · rest 2 min 30 s" },
      { lead: "After", text: "4 × 5 · 80 kg · rest 2 min 30 s" },
      { lead: "Advance", text: "adds weight (was manual)" },
      { lead: "Note", text: "New note" },
    ]);
  });

  it("a swap shows a progression change under its rows", () => {
    const front = slot(1, 21, "Front squat", 0, sets(3, { weightKg: "80" }));
    const r = card(snap("Strength A", [{ ...front, progressionAdvance: "load" }, bench, { ...legExt, notes: "x" }]));
    expect(r.title).toBe("Strength A · Back squat becomes Front squat and new note for Leg extension");
    expect(r.lines.steps).toContainEqual({ lead: "Advance", text: "adds weight (was manual)" });
  });

  it("no text has a colon or an em dash", () => {
    const front = slot(1, 21, "Front squat", 0, sets(3, { weightKg: "80", restTimeSeconds: 90 }));
    const timed = slot(9, 31, "Plank", 2, sets(3, { targetReps: null, weightKg: null, durationSeconds: 75, restTimeSeconds: 45 }));
    const cards = [
      card(snap("Lower A", [{ ...bench, orderIndex: 0 }, { ...front, orderIndex: 1 }, timed]), { swapClearsStack: true, coming: { dateText: "Tue 15 Dec", more: 1 } }),
      card(snap("Strength A", [squat, bench])),
      card(snap("Strength A", [squat, { ...bench, sets: [set(1, { setType: "warmup", restTimeSeconds: 75 }), set(2)] }, legExt])),
      card(snap("Strength A", [squat, { ...bench, progressionAdvance: "double", progressionScope: "set", progressionRegress: "hold", progressionReadiness: "ignore", progressionBackoffPct: 20, progressionBackoffAfter: 2, progressionRequiredHits: 4, overloadIncrementKg: 5, overloadIncrementReps: 1, notes: "Tempo: 3 s down" }, legExt])),
    ];
    for (const text of cards.flatMap(allText)) {
      expect(text).not.toContain(":");
      expect(text).not.toContain("—");
    }
  });
});
