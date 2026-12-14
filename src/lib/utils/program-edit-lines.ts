/**
 * The card text of a program edit the coach chat proposes: add, remove, swap
 * or reorder exercises, replace one exercise's set list, change its
 * progression settings or note, rename the program.
 * Pure: it reads the program before and after the edit (the revision
 * snapshots) and builds the title and the card lines. The numbers come from
 * the snapshots, never from the model's text.
 */

import type { ChatCardLines } from "@/lib/utils/coach-chat";
import { formatEnduranceDistance, pushTime } from "@/lib/utils/format";
import { sameValue, type ExerciseSnap, type ProgramSnapshot, type Row } from "@/lib/utils/plan-revisions";
import { DELOAD_PCT, DELOAD_THRESHOLD, REQUIRED_HITS } from "@/lib/utils/progression";
import { ADVANCE_WORDS, READINESS_WORDS, REGRESS_WORDS, SCOPE_WORDS, kg, repsText, scopeLine, type CardLine } from "@/lib/utils/strength-fix";

export type ProgramEditCardOptions = {
  /** Exercise id to name. Falls back to the name in the snapshot. */
  exerciseNames?: ReadonlyMap<number, string>;
  /** The program's next session and how many more follow, as `scopeLine` takes it. Null: none planned. */
  coming?: { dateText: string; more: number } | null;
  /** The swap clears the slot's learned weight stack, which a restore never writes back. */
  swapClearsStack?: boolean;
};

/** The set fields the summary shows, so the fields a change compares. */
const SET_FIELDS = ["setType", "targetReps", "repRangeMin", "repRangeMax", "weightKg", "durationSeconds", "distanceMeters", "targetRir", "restTimeSeconds"] as const;

const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
const ordinal = (i: number) => ORDINALS[i] ?? `number ${i + 1}`;
const upper = (s: string) => s[0].toUpperCase() + s.slice(1);
const num = (v: unknown) => (v == null || v === "" ? null : Number(v));
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const bySlotOrder = (a: Row, b: Row) => Number(a.orderIndex ?? 0) - Number(b.orderIndex ?? 0) || a.id - b.id;
const bySetNumber = (a: Row, b: Row) => Number(a.setNumber ?? 0) - Number(b.setNumber ?? 0) || a.id - b.id;

/** One set without its rest: "5 · 100 kg", "6-8 · 60 kg · RIR 2", "45 s", "400 m". */
function setText(s: Row): string {
  const reps = { targetReps: num(s.targetReps), repRangeMin: num(s.repRangeMin), repRangeMax: num(s.repRangeMax) };
  const weight = num(s.weightKg) ?? 0;
  const duration = num(s.durationSeconds);
  const distance = num(s.distanceMeters);
  const rir = num(s.targetRir);
  const parts: string[] = [];
  if (duration != null) parts.push(pushTime(duration));
  if (distance != null) parts.push(formatEnduranceDistance("m", distance));
  if (parts.length === 0 || reps.targetReps != null || reps.repRangeMin != null) parts.unshift(repsText(reps).replace(" to ", "-"));
  if (weight > 0) parts.push(`${kg(weight)} kg`);
  if (rir != null) parts.push(`RIR ${rir}`);
  return parts.join(" · ");
}

/**
 * A set list in one line: runs of the same set as "3 × 5 · 100 kg", other set
 * types named ("warm-up 2 × 5 · 60 kg"), and the working rest once at the end
 * when every working set rests the same, else after each run.
 */
export function setListText(sets: Row[]): string {
  if (sets.length === 0) return "No sets";
  const sorted = [...sets].sort(bySetNumber);
  const rest = (s: Row) => num(s.restTimeSeconds) ?? 0;
  const working = sorted.filter((s) => s.setType == null || s.setType === "working");
  const rests = new Set(working.map(rest));
  const oneRest = rests.size === 1 ? [...rests][0] : null;
  const runs: { set: Row; text: string; count: number }[] = [];
  for (const s of sorted) {
    const text = setText(s);
    const last = runs.at(-1);
    if (last && last.text === text && last.set.setType === s.setType && rest(last.set) === rest(s)) last.count += 1;
    else runs.push({ set: s, text, count: 1 });
  }
  const parts = runs.map(({ set, text, count }) => {
    const type = set.setType == null || set.setType === "working" ? "" : `${set.setType === "warmup" ? "warm-up" : String(set.setType)} `;
    const own = type === "" && oneRest == null && rest(set) > 0 ? ` · rest ${pushTime(rest(set))}` : "";
    return `${type}${count} × ${text}${own}`;
  });
  const text = upper(parts.join(", "));
  return oneRest ? `${text} · rest ${pushTime(oneRest)}` : text;
}

function sameSets(a: Row[], b: Row[]): boolean {
  if (a.length !== b.length) return false;
  const x = [...a].sort(bySetNumber);
  const y = [...b].sort(bySetNumber);
  return x.every((s, i) => SET_FIELDS.every((f) => sameValue(s[f] ?? null, y[i][f] ?? null)));
}

const words = (map: Record<string, string>, v: unknown) => (v == null ? "default" : (map[String(v)] ?? String(v)));
const stepText = (v: unknown, unit: string) => (num(v) ? `${kg(num(v)!)}${unit}` : "the engine's choice");
/** The rep increment counts seconds under a time advance and metres under a distance one. */
const repStepUnit = (advance: unknown) => (advance === "duration" ? " s" : advance === "distance" ? " m" : " reps");

/**
 * One row per progression setting that changes, in the strength card's words
 * ("adds weight (was manual)"), and a row for the note without its text.
 */
function settingRows(old: Row, now: Row): { progression: CardLine[]; note: CardLine | null } {
  // The field, its lead, its value in words, and the words around the new value ("back-off 15% (was 10%)").
  const same = (x: string) => x;
  const fields: [string, string, (v: unknown, r: Row) => string, (x: string) => string][] = [
    ["progressionAdvance", "Advance", (v) => words(ADVANCE_WORDS, v), same],
    ["progressionScope", "Scope", (v) => words(SCOPE_WORDS, v), same],
    ["progressionRequiredHits", "Gate", (v) => `${num(v) ?? REQUIRED_HITS}`, (x) => `${x} clears to move`],
    ["progressionRegress", "Misses", (v) => words(REGRESS_WORDS, v), same],
    ["progressionBackoffPct", "Back-off", (v) => `${num(v) ?? DELOAD_PCT}%`, (x) => `back-off ${x}`],
    ["progressionBackoffAfter", "Back-off", (v) => `${num(v) ?? DELOAD_THRESHOLD}`, (x) => `back-off after ${x} misses`],
    ["progressionReadiness", "Readiness", (v) => words(READINESS_WORDS, v), same],
    ["overloadIncrementKg", "Step", (v) => stepText(v, " kg"), (x) => `steps of ${x}`],
    ["overloadIncrementReps", "Step", (v, r) => stepText(v, repStepUnit(r.progressionAdvance)), (x) => `steps of ${x}`],
  ];
  const progression: CardLine[] = [];
  for (const [field, lead, value, wrap] of fields) {
    const from = value(old[field], old);
    const to = value(now[field], now);
    if (from !== to) progression.push({ lead, text: `${wrap(to)} (was ${from})` });
  }
  const had = old.notes != null && old.notes !== "";
  const has = now.notes != null && now.notes !== "";
  const note = had === has && (!has || sameValue(old.notes, now.notes)) ? null : { lead: "Note", text: !had ? "New note" : !has ? "Note removed" : "Note changed" };
  return { progression, note };
}

type Change = {
  /** The change for the title, after the program's name. */
  phrase: string;
  /** The title when it is the card's only change, when it is not "<Program> · <phrase>". */
  alone?: string;
  /** The row that names the change when the card has more than one. */
  head: CardLine;
  rows: CardLine[];
};

/**
 * The title and card lines of a program edit, from the program before and
 * after it. Slots match on their id, so a swap is a slot whose exercise
 * changed. An edit that changes none of what the card shows is an error, for
 * the model.
 */
export function programEditCard(before: ProgramSnapshot, after: ProgramSnapshot, opts: ProgramEditCardOptions = {}): { title: string; lines: ChatCardLines } | { error: string } {
  const program = String(before.program.name);
  const name = (e: ExerciseSnap) => opts.exerciseNames?.get(Number(e.exerciseId)) ?? e.exerciseName ?? "Exercise";
  const was = [...before.exercises].sort(bySlotOrder);
  const now = [...after.exercises].sort(bySlotOrder);
  const wasById = new Map(was.map((e) => [e.id, e]));
  const nowIds = new Set(now.map((e) => e.id));
  const changes: Change[] = [];
  const kept: string[] = [];
  const swapped: string[] = [];
  const out = "Not in the program";

  if (!sameValue(before.program.name, after.program.name)) {
    const to = String(after.program.name);
    changes.push({
      phrase: `rename to ${to}`,
      alone: `${program} becomes ${to}`,
      head: { lead: "Name", text: `Rename to ${to}` },
      rows: [
        { lead: "Before", text: program },
        { lead: "After", text: to },
      ],
    });
  }

  // The order of the slots in both, read apart from what is added or removed.
  const common = now.filter((e) => wasById.has(e.id)).map((e) => e.id);
  const commonBefore = was.filter((e) => nowIds.has(e.id)).map((e) => e.id);
  if (common.some((id, i) => id !== commonBefore[i])) {
    changes.push({
      phrase: "new order",
      head: { lead: "Order", text: "New order" },
      rows: [
        { lead: "Before", text: was.map(name).join(", ") },
        { lead: "After", text: now.map(name).join(", ") },
      ],
    });
  }

  now.forEach((e, i) => {
    const old = wasById.get(e.id);
    const sets = setListText(e.sets);
    if (!old) {
      const neighbour = i > 0 ? `, after ${name(now[i - 1])}` : now.length > 1 ? `, before ${name(now[1])}` : "";
      changes.push({
        phrase: `add ${name(e)}`,
        head: { lead: name(e), text: "Add" },
        rows: [
          { lead: "Before", text: out },
          { lead: "After", text: sets },
          { lead: "Place", text: `${upper(ordinal(i))} exercise${neighbour}` },
        ],
      });
      return;
    }
    const { progression, note } = settingRows(old, e);
    const settings = [...progression, ...(note ? [note] : [])];
    if (!sameValue(old.exerciseId, e.exerciseId)) {
      const from = was.indexOf(old);
      swapped.push(name(old));
      kept.push(name(e));
      changes.push({
        phrase: `${name(old)} becomes ${name(e)}`,
        head: { lead: name(old), text: `Becomes ${name(e)}` },
        rows: [
          { lead: "Before", text: setListText(old.sets) },
          { lead: "After", text: sets },
          { lead: "Place", text: `${upper(ordinal(i))} exercise, ${from === i ? "as before" : `was ${ordinal(from)}`}` },
          ...settings,
        ],
      });
      return;
    }
    const newSets = !sameSets(old.sets, e.sets);
    const parts = [newSets && "set list", progression.length > 0 && "progression", note && "note"].filter((p): p is string => !!p);
    if (parts.length === 0) return;
    changes.push({
      phrase: `new ${parts.length === 1 && newSets ? "sets" : list(parts)} for ${name(e)}`,
      alone: `${name(e)} · new ${list(parts)}`,
      head: { lead: name(e), text: `New ${list(parts)}` },
      rows: [
        ...(newSets
          ? [
              { lead: "Before", text: setListText(old.sets) },
              { lead: "After", text: sets },
            ]
          : []),
        ...settings,
      ],
    });
  });

  const removed = was.filter((e) => !nowIds.has(e.id));
  for (const e of removed) {
    changes.push({
      phrase: `remove ${name(e)}`,
      head: { lead: name(e), text: "Remove" },
      rows: [
        { lead: "Before", text: setListText(e.sets) },
        { lead: "After", text: out },
      ],
    });
  }

  if (changes.length === 0) return { error: `The edit changes nothing on ${program} that the card shows.` };

  const phrases = changes.map((c) => c.phrase);
  const title =
    changes.length === 1
      ? (changes[0].alone ?? `${program} · ${phrases[0]}`)
      : `${program} · ${phrases.length <= 2 ? phrases.join(" and ") : `${phrases.length} changes`}`;
  const steps = changes.length === 1 ? changes[0].rows : changes.flatMap((c) => [c.head, ...c.rows]);

  // The logged history stays with the exercise, and a swapped-in exercise starts from nothing.
  const history = [...swapped, ...removed.map(name)];
  const warning = history.length
    ? {
        label: "History",
        text: [
          `stays for ${list(history)}.`,
          kept.length && `${list(kept)} ${kept.length === 1 ? "starts its" : "start their"} own progression.`,
          kept.length && opts.swapClearsStack && "Undo does not bring the learned weight stack back.",
        ]
          .filter(Boolean)
          .join(" "),
      }
    : null;

  const lines: ChatCardLines = { scope: scopeLine(program, opts.coming ?? null), steps, ...(warning && { warning }) };
  return { title, lines };
}
