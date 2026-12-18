"use client";

import type { StepLabel } from "@/lib/program-steps-view";
import { WorkoutSetsList } from "@/components/features/WorkoutSetsList";
import { IdlePrefetch } from "@/components/features/IdlePrefetch";
import {
  addWarmupSets,
  applyProgressionToPlan,
  clearWeightStack,
  deleteProgramSet,
  setProgramExerciseApplyToPlan,
  setProgramExerciseProgression,
  setProgramExerciseSetDefaults,
  setProgramExerciseSuppressEffortPrompt,
  setProgramExerciseType,
  updateProgramExerciseIncrement,
  updateProgramExerciseIncrementReps,
  updateProgramExerciseNotes,
} from "@/lib/actions/programs";
import { useRenderedOverrides, useWorkoutSession } from "@/contexts/workout-session-context";
import {
  EXERCISE_TYPES,
  EXERCISE_TYPE_LABELS,
  resolveExerciseType,
  type ExerciseType,
} from "@/lib/utils/exercise-type";
import { useToast } from "@/contexts/toast-context";
import { callAction } from "@/lib/utils/stale-bundle";
import { sanitizeDecimalInput } from "@/lib/utils/format";
import type { Equipment } from "@/lib/utils/picker-options";
import { warmupRamp } from "@/lib/utils/plates";
import { sharedSuggestionSets } from "@/lib/utils/suggestion-chip";
import { backToWorkoutList, nextSetsToLog } from "@/lib/utils/next-exercises";
import { stackLabel, usableStack } from "@/lib/utils/weight-stacks";
import {
  DELOAD_PCT,
  DELOAD_THRESHOLD,
  MAX_REQUIRED_HITS,
  REQUIRED_HITS,
  describeProgressionRule,
  effectiveAdvance,
  effectiveRegress,
  pendingProgressions,
  type PendingProgression,
  type ProgressionAdvance,
  type ProgressionReadiness,
  type ProgressionRegress,
  toAdvance,
  toReadiness,
  toRegress,
  toScope,
  type ProgressionScope,
  uniformTargetReps,
} from "@/lib/utils/progression";
import {
  PROGRESSION_PRESETS,
  REP_RANGE_PRESETS,
  matchPreset,
  presetLabel,
  presetSetDefaults,
  type ProgressionPreset,
} from "@/lib/utils/progression-presets";
import type { Discipline } from "@/lib/utils/discipline";
import type { ProgramSet } from "@/types/workout";
import {
  AlignEndVerticalIcon,
  CheckCheckIcon,
  ChevronRightIcon,
  ChevronsUpIcon,
  CircleSlashIcon,
  DumbbellIcon,
  GaugeIcon,
  HandIcon,
  MoonIcon,
  Plus,
  Repeat2Icon,
  RulerIcon,
  TimerIcon,
  TrendingDownIcon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

// SetSuggestionDisplay is the canonical SetSuggestion type from types/workout.ts
export type { SetSuggestion as SetSuggestionDisplay } from "@/types/workout";
import type { SetSuggestion } from "@/types/workout";
import { BackLink, useBack } from "@/components/ui/BackLink";

const KG_INCREMENT_PRESETS = [0.5, 1, 2.5, 5, 10] as const;
/** Sessions-at-target presets. Beyond 3 the gate is slower than most cycles. */
const REQUIRED_HITS_PRESETS = [1, 2, 3] as const;
/** Stable identity so the pending-suggestion memo doesn't rerun every render. */
const EMPTY_SET_IDS: ReadonlySet<number> = new Set<number>();
const REP_INCREMENT_PRESETS = [1, 2, 3] as const;
const DISTANCE_INCREMENT_PRESETS_M = [500, 1000, 2000] as const;
const BACKOFF_PCT_PRESETS = [5, 10, 15, 20] as const;

const EFFORT_CAP_PRESETS = [0, 1, 2, 3, 4] as const;

/**
 * Fixed rep targets, the shoulders of REP_RANGE_PRESETS. Unlike the rep range
 * this row carries a Custom… escape: during a workout the sheet is the only
 * surface that writes a prescription, so "anything else goes in through set
 * editing" has nowhere to send a lifter who works in 9s (SI-9a).
 */
const TARGET_REPS_PRESETS = [5, 6, 8, 10, 12, 15] as const;

/** "8", "8 and 6", "8, 6 and 6" — the spread, read out in set order. */
function formatTargetList(values: (number | null | undefined)[]): string {
  const labels = values.map((v) => (v == null ? "any" : String(v)));
  if (labels.length === 0) return "";
  if (labels.length === 1) return labels[0];
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/**
 * The glyph on a preset row says what *moves*, so it maps to the advance axis
 * rather than to the preset. Five glyphs cover eight schemes, which is the
 * point: three rows share the dumbbell because all three add weight, and the
 * list sorts itself into weight schemes, range schemes and no-suggestion
 * schemes before the labels are read. Keying it to the preset instead would
 * need a new entry per scheme and would group nothing.
 */
const ADVANCE_ICON: Record<ProgressionAdvance, typeof DumbbellIcon> = {
  load: DumbbellIcon,
  double: Repeat2Icon,
  reps: ChevronsUpIcon,
  duration: TimerIcon,
  distance: RulerIcon,
  manual: HandIcon,
  none: CircleSlashIcon,
};

/** Every axis the sheet writes, held together so the sentence can quote them all. */
type Axes = {
  advance: ProgressionAdvance;
  scope: ProgressionScope;
  requiredHits: number | null;
  regress: ProgressionRegress;
  backoffPct: number;
  backoffAfter: number;
  readiness: ProgressionReadiness;
};

const SCOPE_OPTIONS: { value: ProgressionScope; label: string }[] = [
  { value: "all", label: "Every set" },
  { value: "first", label: "First set" },
  { value: "last", label: "Last set" },
  { value: "set", label: "Each set alone" },
];

const READINESS_OPTIONS: { value: ProgressionReadiness; label: string }[] = [
  { value: "ignore", label: "Ignore" },
  { value: "hold", label: "Hold" },
  { value: "reduce", label: "Back off" },
];

type Props = {
  programId: number;
  programExerciseId: number;
  exerciseName: string;
  exerciseId?: number;
  sets: ProgramSet[];
  isWorkout?: boolean;
  exerciseCategory?: string;
  exerciseIsTimed?: boolean;
  exerciseDiscipline?: Discipline | null;
  suggestions?: Record<number, SetSuggestion>;
  overloadIncrementKg?: number | null;
  overloadIncrementReps?: number;
  /** Axis 6 — what moves when the gate is met. */
  progressionAdvance?: string | null;
  /** Sessions at target before a bump. Null = the shared REQUIRED_HITS default. */
  progressionRequiredHits?: number | null;
  /** Axis 4 — which sets have to clear for a session to count. */
  progressionScope?: string | null;
  /** Axis 7 and its two numbers. */
  progressionRegress?: string | null;
  progressionBackoffPct?: number | null;
  progressionBackoffAfter?: number | null;
  /** Axis 8 — what a low readiness score does. */
  progressionReadiness?: string | null;
  /** Opt-in: accepting a bump also rewrites the planned sets. */
  progressionApplyToPlan?: boolean;
  /** Opt-out: never show the post-set effort prompt for this exercise. */
  progressionSuppressEffortPrompt?: boolean;
  /** Exercise's intrinsic type (the default shown when there's no override). */
  exerciseTypeDefault?: string | null;
  /** Per-program override of the exercise type; null = inherit the default. */
  exerciseTypeOverride?: string | null;
  /** Setup cues for this exercise in this program (seat height, grip). */
  notes?: string | null;
  /** Barbell exercises get the plate line and the warm-up generator. */
  equipment?: Equipment | null;
  /** Stack pattern learned from logged custom weights, shown in the sheet. */
  weightStack?: string | null;
  initialEditing?: boolean;
  /** Endurance step rows: kind, round and target per set id (docs/plans/one-program-model.md, 3). */
  stepLabels?: Record<number, StepLabel> | null;
  /** Shown under the set list (the program editor's "Edit as steps" link). */
  footer?: React.ReactNode;
};

export function WorkoutSetsClient({
  programId,
  programExerciseId,
  exerciseName,
  exerciseId,
  sets: initial,
  isWorkout = false,
  exerciseCategory,
  exerciseIsTimed = false,
  exerciseDiscipline = null,
  suggestions,
  overloadIncrementKg: initialIncrement = null,
  overloadIncrementReps: initialIncrementReps = 0,
  progressionAdvance: initialAdvance = "manual",
  progressionRequiredHits: initialRequiredHits = null,
  progressionScope: initialScope = null,
  progressionRegress: initialRegress = null,
  progressionBackoffPct: initialBackoffPct = null,
  progressionBackoffAfter: initialBackoffAfter = null,
  progressionReadiness: initialReadiness = null,
  progressionApplyToPlan: initialApplyToPlan = false,
  progressionSuppressEffortPrompt: initialSuppressEffortPrompt = false,
  exerciseTypeDefault = null,
  exerciseTypeOverride: initialTypeOverride = null,
  notes: initialNotes = null,
  equipment = null,
  weightStack: initialWeightStack = null,
  initialEditing = false,
  stepLabels = null,
  footer,
}: Props) {
  const router = useRouter();
  const [isEditing, setIsEditing] = useState(initialEditing);
  const [showProgressionPicker, setShowProgressionPicker] = useState(false);
  const [customKgInput, setCustomKgInput] = useState("");
  const [customRepInput, setCustomRepInput] = useState("");
  const [sets, setSets] = useState(initial);
  const [increment, setIncrement] = useState(initialIncrement);
  const [weightStack, setWeightStack] = useState(initialWeightStack);
  const learnedStackLabel = stackLabel(usableStack(weightStack, equipment));
  const [incrementReps, setIncrementReps] = useState(initialIncrementReps);
  const [typeOverride, setTypeOverride] = useState<string | null>(initialTypeOverride);
  const [savedNotes, setSavedNotes] = useState(initialNotes ?? "");
  const [applyToPlan, setApplyToPlan] = useState(initialApplyToPlan);
  const [suppressEffortPrompt, setSuppressEffortPrompt] = useState(
    initialSuppressEffortPrompt,
  );
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [addingWarmups, setAddingWarmups] = useState(false);
  const { showToast } = useToast();
  // Every sheet write reverts on failure; this says so instead of leaving the
  // lifter to notice the chip they tapped is no longer lit.
  const saveFailed = () =>
    showToast({ variant: "error", message: "Couldn't save the setting — try again" });
  const [showCustomKg, setShowCustomKg] = useState(false);
  const [showCustomReps, setShowCustomReps] = useState(false);
  const [customTargetRepsInput, setCustomTargetRepsInput] = useState("");
  const [showCustomTargetReps, setShowCustomTargetReps] = useState(false);
  const [axes, setAxes] = useState<Axes>(() => {
    // Snap a stale advance onto something the exercise can actually do. A
    // strength scheme on a plank has no measure to move. The engine reads
    // through the same function, so the sheet shows what actually runs.
    const advance = effectiveAdvance(toAdvance(initialAdvance), {
      isTimed: !!exerciseIsTimed,
      isRunning: exerciseCategory === "cardio" && !exerciseIsTimed,
    });
    return {
      advance,
      scope: toScope(initialScope),
      requiredHits: initialRequiredHits,
      // Same snap for the regress: a timed or distance scheme cannot back off.
      regress: effectiveRegress(toRegress(initialRegress), advance),
      backoffPct: initialBackoffPct ?? DELOAD_PCT,
      backoffAfter: initialBackoffAfter ?? DELOAD_THRESHOLD,
      readiness: toReadiness(initialReadiness),
    };
  });
  const workoutSession = useWorkoutSession();
  // Rendered output only — applySuggestion et al. still write through
  // workoutSession.setOverride.
  const renderedOverrides = useRenderedOverrides();

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- server refresh replaces the local sets; render-time sync would change when the set list updates during a workout
    setSets(initial);
  }, [initial]);

  // Compute the best estimated 1RM across all sets for this exercise
  const bestEstimated1RM = useMemo(() => {
    if (!suggestions) return null;
    let best: number | null = null;
    for (const set of sets) {
      const sug = suggestions[set.id];
      if (sug?.estimated1RM != null) {
        if (best === null || sug.estimated1RM > best) best = sug.estimated1RM;
      }
    }
    return best;
  }, [suggestions, sets]);

  const displaySets = sets.map((s) => {
    const ov = renderedOverrides[s.id];
    if (!ov) return s;
    return {
      ...s,
      targetReps: ov.targetReps,
      weightKg: String(ov.weightKg) as typeof s.weightKg,
    };
  });

  const isRunning = (exerciseCategory === "cardio" && !exerciseIsTimed) || exerciseDiscipline != null;
  const isBarbell = equipment === "barbell" && !isRunning && !exerciseIsTimed;
  // Ramps to the weight the first row shows, today's override included. Not
  // offered once every set is logged: warm-ups after the work are no use.
  const firstSetKg = Number(displaySets[0]?.weightKg ?? 0);
  const canAddWarmups =
    isBarbell &&
    !isEditing &&
    sets.length > 0 &&
    !sets.some((s) => s.setType === "warmup") &&
    !sets.every((s) => workoutSession?.completedSetIds.has(s.id)) &&
    warmupRamp(firstSetKg).length > 0;

  // Seeds a preset's default rep range, which has to contain the prescription
  // it is given. The *lowest* working target, so the range the preset picks can
  // only ever clamp a set down — seeding off the first set's 12 against a 6-rep
  // back-off had the server clamp that set up to 8.
  const workingSets = sets.filter((s) => (s.setType ?? "working") === "working");
  const lowestWorkingTargetReps = workingSets.reduce<number | null>(
    (low, s) =>
      s.targetReps == null ? low : low == null ? s.targetReps : Math.min(low, s.targetReps),
    null,
  );

  // The rule sentence quotes a rep target, and it may only quote one every
  // working set actually asks for (SI-9a). Null when they disagree, which
  // describeProgressionRule renders as "the target reps".
  const targetReps = uniformTargetReps(sets);
  const workingTargets = workingSets.map((s) => s.targetReps);
  // The range the sheet edits and the sentence quotes. Read off the first
  // working set that carries one — the sheet writes them all together, so they
  // agree unless somebody edited one set by hand.
  const repRange =
    workingSets.find((s) => s.repRangeMin != null && s.repRangeMax != null) ?? null;
  // D-8: the cap that decides clearing is the one on the set the scope names,
  // and the server resolves it exactly this way. The sheet has to agree, or the
  // preset name and the sentence describe a cap the engine is not reading.
  const capSet =
    axes.scope === "first" ? workingSets[0] : workingSets[workingSets.length - 1];
  const effortCap = capSet?.targetRir ?? null;
  // The cycle owns an anchored set's target, so the sentence has to say so
  // rather than promising an advance the engine will refuse (SI-30a).
  const anchored = workingSets.some(
    (s) => s.peakDurationSeconds != null || s.peakDistanceMeters != null,
  );

  // Layer 1's list, filtered to the schemes this exercise's measure can run. A
  // plank has no reps to double-progress and a run has no weight to add.
  const measure = isRunning ? "distance" : exerciseIsTimed ? "duration" : "reps";
  const availablePresets = PROGRESSION_PRESETS.filter((p) =>
    p.measures.includes(measure),
  );
  const matchedAxes = {
    ...axes,
    requiredHits: axes.requiredHits ?? REQUIRED_HITS,
    hasRange: repRange != null,
    hasEffortCap: effortCap != null,
  };
  const matchedPreset = matchPreset(matchedAxes);
  const currentPresetId = matchedPreset?.id ?? null;
  /** The header quotes this, so it has to be the object and not just the id. */
  const selectedPreset = matchedPreset ?? null;

  /**
   * The per-set parameters a scheme cannot work without, surfaced beside the
   * scheme instead of under Advanced. They share one grid cell for the same
   * reason the increment sections do: only one can ever apply, and stacking
   * them keeps this area a constant height whichever is showing.
   *
   * Both are reps-only, so a timed or running exercise renders neither and the
   * slot collapses to nothing.
   */
  const isRepsMeasure = measure === "reps";
  const showRepRange = isRepsMeasure && axes.advance === "double";
  // Every reps scheme that isn't double progression prescribes a fixed number,
  // Autoregulated included — it gates on effort *on top of* a fixed target.
  const showTargetReps = isRepsMeasure && !showRepRange;
  const showEffortCap = selectedPreset?.requiresEffortCap === true || effortCap != null;
  const hasConditionalSlot = isRepsMeasure || showEffortCap;

  // A timed exercise carrying a load is a weighted hold: it adds weight at a
  // fixed time (see the duration advance in buildSuggestion).
  const isBodyweight =
    workingSets.length > 0 && workingSets.every((s) => Number(s.weightKg ?? 0) === 0);
  const weightedHold = !!exerciseIsTimed && !isRunning && !isBodyweight && workingSets.length > 0;

  // Layer 2. Built from the live axis values every render, so it describes what
  // the engine will do rather than what the sheet last wrote.
  const ruleSentence = describeProgressionRule({
    advance: axes.advance,
    incrementKg: increment,
    incrementReps,
    targetReps,
    // Same set, same reasoning: the range the sentence quotes is the one on the
    // set the lifter thinks of as the target.
    repRangeMin: repRange?.repRangeMin,
    repRangeMax: repRange?.repRangeMax,
    requiredHits: axes.requiredHits ?? REQUIRED_HITS,
    scope: axes.scope,
    effortCap,
    regress: axes.regress,
    backoffPct: axes.backoffPct,
    backoffAfter: axes.backoffAfter,
    readiness: axes.readiness,
    weighted: weightedHold,
    anchored,
  });

  // Increment sections this exercise can ever reach, mirroring the mode filter
  // in the progression sheet. They all render into a single grid cell, so that
  // area is permanently as tall as the tallest one it could show and picking a
  // mode only swaps which is visible.
  //
  // The sheet is bottom-anchored (`items-end`), so anything that changes its
  // height moves every row upward — including the one the user just tapped.
  // Measured at 141px before this: tapping "Weight" mounted the increment
  // block and threw that row up under the user's finger onto the row below.
  // Reserving per-exercise rather than fixing the sheet to 80vh keeps the
  // timed/running sheets (one reachable section) from becoming a mostly-empty
  // full-height card.
  // A weighted hold's one section is the weight step rather than the time one.
  const incrementSections: ("weight" | "reps" | "time" | "distance")[] = isRunning
    ? ["distance"]
    : exerciseIsTimed
      ? [weightedHold ? "weight" : "time"]
      : ["weight", "reps"];
  // Which increments the engine actually reads for this scheme. Load on a
  // bodyweight exercise has no weight to add, so it climbs reps; double
  // progression uses both, the rep step inside the range and the load at the top.
  const showWeightIncrement =
    axes.advance === "double" ||
    (axes.advance === "load" && !isBodyweight) ||
    (axes.advance === "duration" && weightedHold);
  const showRepIncrement =
    axes.advance === "reps" ||
    axes.advance === "double" ||
    (axes.advance === "load" && isBodyweight);

  // Today's values with the blueprint carried alongside. The first decides
  // whether a suggestion has been taken yet, the second whether writing it
  // would lower the plan — see PendingSetInput.planned.
  //
  // Built once and shared: applySuggestion filters this same array down to one
  // set rather than assembling its own input. The per-set and apply-all paths
  // having separately-built inputs is what let them drift apart before.
  const pendingInputs = displaySets.map((s) => ({
    ...s,
    planned: sets.find((p) => p.id === s.id),
  }));
  const completedSetIds = workoutSession?.completedSetIds ?? EMPTY_SET_IDS;

  // In a workout, the screens most likely opened next from here: the workout
  // list, by Back, and the editors of the next two sets to log. Two editors:
  // a lifter can log a set and tap the next one within a second, before a load
  // started after the log comes in. A plain logged set keeps what is loaded
  // (keepsPrefetches in src/lib/actions/workout-sets.ts). Loaded in full, and
  // again after a save that drops them (IdlePrefetch). The list only when Back
  // goes to it, with its own query (?planned=<id>).
  const workoutPath = `/programs/${programId}/workout`;
  const backTo = useBack({ href: workoutPath, label: "Workout" }).to;
  const earlyLoads = isWorkout
    ? [
        ...backToWorkoutList(backTo, workoutPath),
        ...nextSetsToLog(sets, completedSetIds).map((s) => `${workoutPath}/exercises/${programExerciseId}/sets/${s.id}`),
      ]
    : [];

  // No suggestion on any working set of a scheme that would make one: the
  // engine has no completed session to read yet (SI-15).
  const hasNoHistory =
    axes.advance !== "none" &&
    axes.advance !== "manual" &&
    workingSets.length > 0 &&
    workingSets.every((s) => !suggestions?.[s.id]);

  // Suggestions the lifter hasn't taken yet, in the values applying them would
  // write. Reads the override-folded sets so a set drops out the moment it is
  // already at the suggested numbers.
  const pending = isWorkout
    ? pendingProgressions(pendingInputs, suggestions, completedSetIds)
    : [];

  // Only label the chip with a weight when every pending set lands on the same
  // one — sets progress independently, so they can legitimately disagree.
  // The set list folds a suggestion every set shares into one chip; this is
  // the same test, so the header does not offer the same tap a second time.
  const sharedInList =
    sharedSuggestionSets(
      sets.map((s) => s.id),
      suggestions,
    ) != null;
  const pendingWeights = pending.map((p) => p.weightKg);
  const pendingWeight =
    pendingWeights.length > 0 &&
    !pendingWeights.some((w) => w === undefined) &&
    new Set(pendingWeights).size === 1
      ? (pendingWeights[0] as number)
      : null;
  // The arrow is derived from the comparison, never from the reason — the same
  // rule the per-set chip follows. A back-off and a re-approach both propose a
  // *lower* number, and this chip used to claim "↑" over either of them.
  const pendingHeaviest = Math.max(
    0,
    ...pending
      .filter((p) => p.weightKg !== undefined)
      .map((p) => Number(sets.find((s) => s.id === p.setId)?.weightKg ?? 0)),
  );
  const pendingArrow =
    pendingWeight != null && pendingWeight < pendingHeaviest ? "↓" : "↑";

  /**
   * Write accepted values into the plan, when this exercise has opted in.
   *
   * Best-effort by design: the session override has already landed, so the
   * lifter's current set is unaffected if this never reaches the server. A lost
   * write costs nothing permanent either — the next suggestion is recomputed
   * from logged history, so it comes back on its own.
   */
  function persistToPlan(updates: PendingProgression[]) {
    if (!applyToPlan || updates.length === 0) return;
    void callAction(applyProgressionToPlan({
      programExerciseId,
      updates: updates.map((u) => ({
        programSetId: u.setId,
        ...(u.weightKg !== undefined ? { weightKg: u.weightKg } : {}),
        ...(u.targetReps !== undefined ? { targetReps: u.targetReps } : {}),
        ...(u.durationSeconds !== undefined
          ? { durationSeconds: u.durationSeconds }
          : {}),
        ...(u.distanceMeters !== undefined
          ? { distanceMeters: u.distanceMeters }
          : {}),
      })),
    })).catch(() => {
      // Offline or a dropped request. Swallowed on purpose — surfacing an error
      // mid-set would interrupt a lift over a plan edit that self-heals.
    });
  }

  function applySuggestion(setId: number, suggestedWeightKg: number, adjustedReps?: number, durationSeconds?: number, distanceMeters?: number) {
    if (!workoutSession) return;
    const set = sets.find((s) => s.id === setId);
    workoutSession.setOverride(setId, {
      weightKg: suggestedWeightKg,
      targetReps: adjustedReps ?? workoutSession.overrides[setId]?.targetReps ?? set?.targetReps ?? 0,
      ...(durationSeconds != null ? { durationSeconds } : {}),
      ...(distanceMeters != null ? { distanceMeters } : {}),
    });
    // Derive the plan write from pendingProgressions over this one set, using
    // the same inputs the apply-all chip uses. This used to hand-build its own
    // payload, which drifted from the engine in two ways: it wrote the
    // carried-along weight for a rep retry, and it had no floor, so a
    // suggestion sitting below the plan rewrote the plan downward behind an
    // "↑" chip. One rule, one implementation, one input.
    const input = pendingInputs.find((s) => s.id === setId);
    persistToPlan(
      input ? pendingProgressions([input], suggestions, completedSetIds) : [],
    );
  }

  function applyRepSuggestion(setId: number, suggestedReps: number) {
    if (!workoutSession) return;
    const set = sets.find((s) => s.id === setId);
    const currentReps = workoutSession.overrides[setId]?.targetReps ?? set?.targetReps ?? 0;
    const targetReps = Math.max(suggestedReps, currentReps);
    workoutSession.setOverride(setId, {
      weightKg: workoutSession.overrides[setId]?.weightKg ?? Number(set?.weightKg ?? 0),
      targetReps,
    });
    persistToPlan([{ setId, targetReps }]);
  }

  /** Take every outstanding suggestion for this exercise in one tap. */
  function applyAllPending() {
    if (!workoutSession || pending.length === 0) return;
    for (const entry of pending) {
      const set = sets.find((s) => s.id === entry.setId);
      const current = workoutSession.overrides[entry.setId];
      workoutSession.setOverride(entry.setId, {
        weightKg: entry.weightKg ?? current?.weightKg ?? Number(set?.weightKg ?? 0),
        targetReps: entry.targetReps ?? current?.targetReps ?? set?.targetReps ?? 0,
        ...(entry.durationSeconds != null
          ? { durationSeconds: entry.durationSeconds }
          : {}),
        ...(entry.distanceMeters != null
          ? { distanceMeters: entry.distanceMeters }
          : {}),
      });
    }
    persistToPlan(pending);
  }

  /**
   * Write one or more axes, optimistically.
   *
   * Reverted on failure rather than left showing a setting the server does not
   * hold: the sentence underneath is the contract with the lifter, and a
   * sentence describing a rule that was never saved is worse than no sentence.
   */
  async function updateAxes(next: Partial<Axes>): Promise<boolean> {
    const previous = axes;
    const merged = { ...axes, ...next };
    setAxes(merged);
    const result = await callAction(setProgramExerciseProgression({ programExerciseId, ...next }));
    if (!result.success) {
      setAxes(previous);
      saveFailed();
      return false;
    }
    router.refresh();
    return true;
  }

  /**
   * Layer 1: pick a named scheme and every axis moves together.
   *
   * Autoregulated is the one preset that needs something outside the axes —
   * a cap on the sets — so picking it supplies a default rather than landing
   * on a scheme whose defining feature is unset. Everything else is exactly
   * the axis values in the preset table.
   */
  async function handlePresetChange(preset: ProgressionPreset) {
    // Both per-set defaults go in one write. It follows the axes write, and
    // only once that has landed: defaults for a scheme that was never saved
    // would leave the exercise in a state no preset matches.
    const defaults = presetSetDefaults(preset, {
      hasRange: repRange != null,
      effortCap,
      anySetCapped: workingSets.some((s) => s.targetRir != null),
      targetReps: lowestWorkingTargetReps,
    });
    if (!(await updateAxes(preset.axes))) return;
    if (Object.keys(defaults).length > 0) await handleSetDefaults(defaults);
  }

  /**
   * Rep target, rep range and effort cap, written across every working set of
   * the slot.
   */
  async function handleSetDefaults(next: {
    repRangeMin?: number | null;
    repRangeMax?: number | null;
    targetRir?: number | null;
    targetReps?: number;
  }) {
    const result = await callAction(setProgramExerciseSetDefaults({ programExerciseId, ...next }));
    if (result.success) router.refresh();
    else saveFailed();
  }

  async function handleTargetRepsChange(next: number) {
    setShowCustomTargetReps(false);
    setCustomTargetRepsInput("");
    await handleSetDefaults({ targetReps: next });
  }

  // null clears the override so the exercise's intrinsic type is inherited.
  async function handleTypeOverrideChange(next: ExerciseType | null) {
    const previous = typeOverride;
    setTypeOverride(next);
    const result = await callAction(setProgramExerciseType({ programExerciseId, exerciseType: next }));
    if (!result.success) {
      setTypeOverride(previous);
      saveFailed();
      return;
    }
    router.refresh();
  }

  // Uncontrolled on purpose: the text lives in the DOM and is read on blur.
  // Controlled, a re-render that landed while the lifter was typing (the nav's
  // prefetches and badge fetch arrive just after hydration) could put React's
  // stale value back over what they had typed, and the blur then saved nothing.
  async function handleNotesBlur(e: React.FocusEvent<HTMLTextAreaElement>) {
    const el = e.currentTarget;
    const next = el.value.trim();
    if (next === savedNotes) return;
    const result = await callAction(updateProgramExerciseNotes({ programExerciseId, notes: next }));
    if (!result.success) {
      el.value = savedNotes;
      saveFailed();
      return;
    }
    el.value = next;
    setSavedNotes(next);
  }

  // null hands the step back to the automatic ladder (load zone, experience,
  // equipment), which is where every exercise starts.
  async function handleIncrementChange(newIncrement: number | null) {
    const previous = increment;
    setIncrement(newIncrement);
    setCustomKgInput("");
    const result = await callAction(updateProgramExerciseIncrement(programExerciseId, newIncrement));
    if (!result.success) {
      setIncrement(previous);
      saveFailed();
      return;
    }
    router.refresh();
  }

  async function handleForgetStack() {
    const previous = weightStack;
    setWeightStack(null);
    const result = await callAction(clearWeightStack({ programExerciseId }));
    if (!result.success) {
      setWeightStack(previous);
      saveFailed();
      return;
    }
    router.refresh();
  }

  async function handleApplyToPlanChange(next: boolean) {
    setApplyToPlan(next);
    const result = await callAction(setProgramExerciseApplyToPlan({
      programExerciseId,
      applyToPlan: next,
    }));
    if (!result.success) {
      setApplyToPlan(!next);
      saveFailed();
      return;
    }
    router.refresh();
  }

  async function handleSuppressEffortPromptChange(next: boolean) {
    setSuppressEffortPrompt(next);
    const result = await callAction(setProgramExerciseSuppressEffortPrompt({
      programExerciseId,
      suppressEffortPrompt: next,
    }));
    if (!result.success) {
      setSuppressEffortPrompt(!next);
      saveFailed();
      return;
    }
    router.refresh();
  }

  async function handleIncrementRepsChange(newIncrement: number) {
    const previous = incrementReps;
    setIncrementReps(newIncrement);
    setCustomRepInput("");
    const result = await callAction(updateProgramExerciseIncrementReps(programExerciseId, newIncrement));
    if (!result.success) {
      setIncrementReps(previous);
      saveFailed();
      return;
    }
    router.refresh();
  }

  async function handleAddWarmups() {
    setAddingWarmups(true);
    const result = await callAction(addWarmupSets({ programExerciseId, workingKg: firstSetKg }));
    setAddingWarmups(false);
    if (!result.success) {
      showToast({ variant: "error", message: result.error });
      return;
    }
    const added = result.data;
    setSets((prev) => [
      ...added,
      ...prev.map((s) => ({ ...s, setNumber: s.setNumber + added.length })),
    ]);
    router.refresh();
  }

  async function handleDeleteSet(setId: number) {
    const previous = sets;
    setSets((prev) => prev.filter((s) => s.id !== setId));
    const result = await callAction(deleteProgramSet(setId, programId, programExerciseId));
    if (!result.success) {
      setSets(previous);
      return;
    }
    // The finish would otherwise flush this override to a set that is gone.
    workoutSession?.removeOverride(setId);
    // No refresh: the delete revalidates, so its response already re-renders
    // this page.
  }

  /**
   * The badge on the exercise header: the preset's name, or Custom.
   *
   * Derived from the live axis values every render rather than stored. A stored
   * label is a second copy of state the engine does not read, free to drift out
   * of step with the settings it claims to describe.
   */
  function progressionBadgeLabel(): string {
    return presetLabel(matchedAxes);
  }

  return (
    <div className="h-[100dvh] pb-nav-safe bg-background flex flex-col overflow-hidden">
      <IdlePrefetch paths={earlyLoads} full={earlyLoads} />
      {/* Header */}
      <div className="flex items-center px-4 pt-6 pb-4 shrink-0">
        {/* Left — fixed width so layout never shifts */}
        <div className="w-20 shrink-0 flex items-center">
          {isEditing ? (
            <button
              onClick={() => setIsEditing(false)}
              className="text-primary text-sm font-medium"
            >
              Done
            </button>
          ) : (
            <BackLink
              fallback={isWorkout ? { href: `/programs/${programId}/workout`, label: "Workout" } : { href: `/programs/${programId}`, label: "Program" }}
            />
          )}
        </div>
        <div className="flex-1" />
        {/* Right — fixed width so layout never shifts */}
        <div className="w-20 shrink-0 flex items-center justify-end">
          {isEditing ? (
            <Link
              href={
                isWorkout
                  ? `/programs/${programId}/workout/exercises/${programExerciseId}/sets/new`
                  // The "+" only shows in edit mode; carry the flag so the flow stays in edit mode.
                  : `/programs/${programId}/exercises/${programExerciseId}/sets/new?edit=true`
              }
              className="w-7 h-7 rounded-full border-2 border-primary flex items-center justify-center"
            >
              <Plus className="w-4 h-4 text-primary" />
            </Link>
          ) : stepLabels ? (
            // Steps are edited as a whole in the step editor: one set of a
            // repeat block cannot be deleted or moved alone
            // (docs/plans/one-program-model.md, step 4).
            <Link href={`/programs/${programId}/exercises/${programExerciseId}`} className="text-primary text-sm font-medium min-h-11 inline-flex items-center" data-testid="edit-steps">
              Edit
            </Link>
          ) : (
            <button
              onClick={() => setIsEditing(true)}
              className="text-primary text-sm font-medium"
            >
              Edit
            </button>
          )}
        </div>
      </div>

      {/* Exercise title */}
      <div className="px-4 pb-4 shrink-0">
        <h1 className="text-3xl font-bold tracking-tight">
          {exerciseId ? (
            <Link href={`/exercises/${exerciseId}`} className="active:opacity-70">
              {exerciseName}
              <ChevronRightIcon aria-hidden className="inline h-6 w-6 ml-1 align-middle text-muted-foreground/50" />
            </Link>
          ) : (
            exerciseName
          )}
        </h1>
        {isWorkout ? (
          savedNotes && (
            <p className="mt-1 text-sm text-muted-foreground whitespace-pre-line">{savedNotes}</p>
          )
        ) : (
          <textarea
            aria-label="Setup notes"
            defaultValue={savedNotes}
            maxLength={500}
            onBlur={handleNotesBlur}
            placeholder="Seat height, grip, cues"
            rows={2}
            className="mt-2 w-full rounded-xl bg-muted px-3 py-2 text-base placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
        )}
      </div>

      {/* Progression badge + 1RM badge + apply-to-all.
          min-h is load-bearing: the apply-all chip is a 44px touch target that
          comes and goes with the pending count, and without a floor under the
          row its arrival and departure would shove the set list up and down
          mid-workout. */}
      <div className="px-4 pb-4 shrink-0 flex items-center gap-2 min-h-[44px]">
        <button
          aria-label="Progression settings"
          onClick={() => setShowProgressionPicker(true)}
          className={`flex items-center gap-1 px-3 py-1.5 rounded-full bg-muted text-xs font-semibold active:scale-95 transition-all ${axes.advance === "none" ? "text-muted-foreground/40" : "text-muted-foreground"}`}
        >
          {axes.advance !== "none" && axes.advance !== "manual" && "↑ "}{progressionBadgeLabel()}
        </button>
        {isWorkout && bestEstimated1RM != null && (
          <span className="px-3 py-1.5 rounded-full bg-primary/10 text-xs font-semibold text-primary">
            1RM ~{Math.round(bestEstimated1RM)}kg
          </span>
        )}
        {/* Without history there is nothing to suggest, and a set row with no
            suggestion line at all reads as the feature being off. */}
        {isWorkout && hasNoHistory && (
          <span className="text-xs text-muted-foreground">
            Suggestions start after your first session
          </span>
        )}
        {/* One tap instead of one per set. Only worth showing when there is
            more than one set to take, otherwise the set's own chip is closer,
            and not when the sets share one suggestion: the list already shows
            that as a single chip for all of them (SI-48). */}
        {pending.length > 1 && !sharedInList && (
          <button
            onClick={applyAllPending}
            className="ml-auto min-h-[44px] px-3.5 rounded-full bg-primary text-primary-foreground text-xs font-semibold active:scale-95 transition-all"
          >
            {pendingArrow}{" "}
            {pendingWeight != null
              ? `${pendingWeight}kg · ${pending.length} sets`
              : `Apply ${pending.length} sets`}
          </button>
        )}
      </div>

      {/* Sets list or empty state */}
      <div className="flex-1 px-4 overflow-y-auto">
        {sets.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full gap-3 pb-16">
            <svg
              width="80"
              height="80"
              viewBox="0 0 80 80"
              fill="currentColor"
              className="text-primary opacity-40"
            >
              <rect x="30" y="36" width="20" height="8" rx="2" />
              <rect x="16" y="28" width="14" height="24" rx="4" />
              <rect x="50" y="28" width="14" height="24" rx="4" />
              <rect x="8" y="32" width="10" height="16" rx="3" />
              <rect x="62" y="32" width="10" height="16" rx="3" />
            </svg>
            <h2 className="text-primary text-lg font-semibold">
              Add Sets &amp; Rests
            </h2>
            <p className="text-muted-foreground text-sm text-center px-8">
              Tap the add button (+) at the top of the screen to add sets and rests
            </p>
          </div>
        ) : (
          <WorkoutSetsList
            sets={displaySets}
            programId={programId}
            programExerciseId={programExerciseId}
            isEditing={isEditing}
            isWorkout={isWorkout}
            isTimed={exerciseIsTimed && !isRunning}
            isRunning={isRunning}
            discipline={exerciseDiscipline}
            stepLabels={stepLabels}
            exerciseId={exerciseId}
            sessionId={workoutSession?.sessionId ?? undefined}
            onDeleteSet={handleDeleteSet}
            suggestions={suggestions}
            onApplySuggestion={isWorkout ? applySuggestion : undefined}
            onApplyRepSuggestion={isWorkout ? applyRepSuggestion : undefined}
            hideEffortPrompt={suppressEffortPrompt || axes.advance === "none"}
            progressionScope={axes.scope}
            isBarbell={isBarbell}
            exerciseName={exerciseName}
          />
        )}
        {canAddWarmups && (
          <button
            onClick={handleAddWarmups}
            disabled={addingWarmups}
            className="w-full min-h-[44px] mt-2 mb-4 rounded-xl bg-muted text-sm font-semibold text-primary active:opacity-70 disabled:opacity-50"
          >
            Generate warm-ups
          </button>
        )}
        {footer}
      </div>


      {/* Progression sheet — three layers.
          1. The preset: a named scheme, and where most people stop.
          2. The sentence: what the live axis values actually do, always visible.
          3. Advanced: every axis, collapsed.
          The sentence is the contract with the lifter, so it sits between the
          choice and the detail rather than at the bottom of either. */}
      {showProgressionPicker && (
        <div
          className="fixed inset-0 bg-black/50 z-50 flex items-end"
          onClick={() => { setShowProgressionPicker(false); setCustomKgInput(""); setCustomRepInput(""); setCustomTargetRepsInput(""); setShowCustomKg(false); setShowCustomReps(false); setShowCustomTargetReps(false); }}
        >
          <div
            className="w-full px-4 pb-8 space-y-2"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bg-card rounded-2xl overflow-hidden max-h-[80vh] flex flex-col">
              <p className="text-center text-sm font-semibold text-muted-foreground pt-4 pb-2 shrink-0">
                Progression
              </p>
              {/* Layer 2, pinned. The sentence is the contract with the lifter,
                  so it sits above the scroll rather than inside it — eight
                  preset rows are taller than the sheet, and in the list it was
                  never on screen without a scroll. Both lines reserve their
                  height: a header that grows moves the frame it exists to hold
                  still. */}
              <div className="px-4 pb-3 border-b border-border shrink-0">
                <p className="text-[10px] uppercase tracking-wider text-muted-foreground pb-1">
                  What this does
                </p>
                <p className="text-sm font-medium min-h-[40px]">
                  {selectedPreset?.description ?? "These settings don't match a named scheme."}
                </p>
                {/* A fixed box, not a minimum. The sentence runs three to
                    five lines depending on the axes, and the header is
                    `shrink-0` inside a capped sheet — so a header that grows
                    shrinks the scroller and slides every row down, which is
                    the shift this pinning exists to remove. Measured at 20px
                    before this. An unusually long rule scrolls inside the box
                    rather than resizing it; nothing is truncated. */}
                <p
                  data-testid="progression-rule"
                  className="text-xs text-muted-foreground h-[68px] overflow-y-auto pt-1"
                >
                  {ruleSentence ?? "No suggestions for this exercise."}
                </p>
              </div>
              <div className="overflow-y-auto">
                {/* ── Layer 1: the preset ─────────────────────────────────── */}
                {availablePresets.map((preset) => {
                  const selected = preset.id === currentPresetId;
                  // E-4: double progression at the top of its range needs load
                  // to add. Offering it with the increment explicitly zeroed
                  // configures an exercise that can only ever hold. A null
                  // increment is fine — that means the adaptive ladder, which
                  // always resolves to something positive.
                  const blocked =
                    preset.axes.advance === "double" && increment === 0;
                  const Glyph = ADVANCE_ICON[preset.axes.advance];
                  return (
                    <button
                      key={preset.id}
                      disabled={blocked}
                      title={blocked ? "Set a weight increment below to use this" : preset.description}
                      onClick={() => handlePresetChange(preset)}
                      className={`w-full flex items-center justify-between gap-3 px-4 h-12 border-b border-border active:bg-muted/50 transition-colors ${
                        selected ? "text-primary" : ""
                      } ${blocked ? "opacity-40" : ""}`}
                    >
                      {/* A fixed row height, and no description on the row: the
                          description lives in the pinned header, so choosing a
                          scheme cannot change any row's height and throw the
                          list up under the thumb. */}
                      <span className="flex items-center gap-3 min-w-0">
                        <Glyph className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
                        <span className={`text-base truncate ${selected ? "font-semibold" : "font-medium"}`}>
                          {preset.label}
                        </span>
                      </span>
                      {selected && <span className="text-primary text-lg leading-none">✓</span>}
                    </button>
                  );
                })}
                {currentPresetId === null && (
                  <div className="flex items-center px-4 h-12 border-b border-border">
                    <p className="text-base font-semibold text-primary">Custom</p>
                  </div>
                )}

                {/* ── The scheme's own parameters ──────────────────────────
                    Row 1 is what the scheme prescribes — a rep range for double
                    progression, a fixed target for every other reps scheme. The
                    two are mutually exclusive on the advance, so they stack in
                    one grid cell and this area's height never changes when the
                    scheme does, the same reservation the increment sections use
                    below. Row 2 is reps in reserve, which belongs beside the
                    scheme rather than under Advanced — it is the whole of what
                    "Autoregulated" means, and picking that preset writes a cap
                    of 2 the lifter could not otherwise see. It gets its own row
                    because Autoregulated needs a fixed target *and* a cap, and
                    sharing the cell left one of them unreachable.

                    Row 1 is reserved for the whole of a reps exercise and row 2
                    whenever a cap is in play, so tapping between presets never
                    materialises a block under the thumb. Neither applies to a
                    plank or a run (E-5), so the slot collapses there. */}
                {hasConditionalSlot && (
                  <div className="grid border-t border-border">
                    {isRepsMeasure && (
                      <>
                      <div className={`col-start-1 row-start-1 ${showRepRange ? "" : "opacity-0 pointer-events-none"}`}>
                        <p className="text-xs text-muted-foreground uppercase tracking-wider px-4 pt-3 pb-1 flex items-center gap-1.5">
                          <Repeat2Icon className="h-3.5 w-3.5" aria-hidden="true" />
                          Rep range
                        </p>
                        <div className="flex flex-wrap gap-2 px-4 pb-3">
                          {REP_RANGE_PRESETS.map(([min, max]) => (
                            <button
                              key={`${min}-${max}`}
                              onClick={() =>
                                handleSetDefaults({ repRangeMin: min, repRangeMax: max })
                              }
                              className={`px-3 py-1.5 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                                repRange?.repRangeMin === min && repRange?.repRangeMax === max
                                  ? "bg-primary text-primary-foreground"
                                  : "bg-muted text-muted-foreground"
                              }`}
                            >
                              {min}–{max}
                            </button>
                          ))}
                        </div>
                        {repRange == null && showRepRange && (
                          <p className="text-xs text-amber-600 dark:text-amber-500 px-4 pb-3">
                            Without a range this behaves as plain weight progression.
                          </p>
                        )}
                      </div>

                      {/* The fixed prescription, and the only place a workout can
                          write one: SetEditView's reps field records what was
                          *achieved* there, so an exercise whose sets drifted apart
                          had nowhere to be levelled (SI-9a). Tapping a number is
                          the level action — it writes every working set — so there
                          is no separate "level them" button. */}
                      <div className={`col-start-1 row-start-1 ${showTargetReps ? "" : "opacity-0 pointer-events-none"}`}>
                        <p className="text-xs text-muted-foreground uppercase tracking-wider px-4 pt-3 pb-1 flex items-center gap-1.5">
                          <ChevronsUpIcon className="h-3.5 w-3.5" aria-hidden="true" />
                          Target reps
                        </p>
                        <div
                          role="group"
                          aria-label="Target reps"
                          className="flex flex-wrap gap-2 px-4 pb-3"
                        >
                          {TARGET_REPS_PRESETS.map((preset) => (
                            <button
                              key={preset}
                              onClick={() => handleTargetRepsChange(preset)}
                              className={`px-3 py-1.5 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                                targetReps === preset
                                  ? "bg-primary text-primary-foreground"
                                  : "bg-muted text-muted-foreground"
                              }`}
                            >
                              {preset}
                            </button>
                          ))}
                          <button
                            onClick={() => setShowCustomTargetReps((v) => !v)}
                            className={`px-3 py-1.5 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                              targetReps != null &&
                              !TARGET_REPS_PRESETS.includes(targetReps as never)
                                ? "bg-primary text-primary-foreground"
                                : "bg-muted text-muted-foreground"
                            }`}
                          >
                            {targetReps != null &&
                            !TARGET_REPS_PRESETS.includes(targetReps as never)
                              ? String(targetReps)
                              : "Custom…"}
                          </button>
                        </div>
                        {showCustomTargetReps && (
                          <div className="flex items-center gap-3 px-4 py-3 border-t border-border">
                            <input
                              type="text"
                              inputMode="numeric"
                              autoFocus
                              placeholder="Custom reps"
                              value={customTargetRepsInput}
                              onChange={(e) => setCustomTargetRepsInput(e.target.value)}
                              className="flex-1 min-w-0 bg-transparent text-base font-medium outline-none placeholder:text-muted-foreground/50"
                            />
                            <button
                              onClick={() => {
                                const val = parseInt(customTargetRepsInput, 10);
                                if (!isNaN(val) && val > 0) handleTargetRepsChange(val);
                              }}
                              disabled={
                                !customTargetRepsInput ||
                                isNaN(parseInt(customTargetRepsInput, 10)) ||
                                parseInt(customTargetRepsInput, 10) <= 0
                              }
                              className="shrink-0 px-4 py-1.5 rounded-lg bg-primary text-primary-foreground text-sm font-semibold disabled:opacity-30 active:scale-95 transition-all"
                            >
                              Set
                            </button>
                          </div>
                        )}
                        {/* A fixed box, not a minimum: the message swaps when the
                            sets stop disagreeing, and a growing note would shove
                            the rows below it mid-tap. */}
                        <p
                          className={`text-xs px-4 pb-3 h-[2.75rem] overflow-hidden ${
                            targetReps == null
                              ? "text-amber-600 dark:text-amber-500"
                              : "text-muted-foreground"
                          }`}
                        >
                          {targetReps == null
                            ? `Your sets ask for ${formatTargetList(workingTargets)}. Tap a number to use it on every set.`
                            : "Raising this re-checks earlier sessions against the new number."}
                        </p>
                      </div>
                      </>
                    )}

                    {/* Axis 3. Opt-in by design: an exercise with no cap clears
                        on the target alone, and a cap nobody asked for would
                        block progression on effort that was never logged.
                        Written to every working set; the scope decides which one
                        the engine reads (D-8). Its own row: it stacks *under*
                        the scheme's parameter rather than replacing it, because
                        Autoregulated prescribes a fixed target *and* a cap, and
                        sharing one cell left whichever lost unreachable.

                        Mounted only when it applies, unlike row 1. Reserving it
                        permanently put ~130px of dead space under every ordinary
                        reps exercise to spare the one preset tap that grows the
                        sheet — and that tap grows it *below* the preset list, so
                        nothing moves under the thumb. */}
                    {showEffortCap && (
                      <div className="col-start-1 row-start-2">
                        <p className="text-xs text-muted-foreground uppercase tracking-wider px-4 pt-3 pb-1 flex items-center gap-1.5">
                          <GaugeIcon className="h-3.5 w-3.5" aria-hidden="true" />
                          Reps in reserve
                        </p>
                        <div
                          role="group"
                          aria-label="Reps in reserve"
                          className="flex flex-wrap gap-2 px-4 pb-1"
                        >
                          <button
                            onClick={() => handleSetDefaults({ targetRir: null })}
                            className={`px-3 py-1.5 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                              effortCap == null
                                ? "bg-primary text-primary-foreground"
                                : "bg-muted text-muted-foreground"
                            }`}
                          >
                            None
                          </button>
                          {EFFORT_CAP_PRESETS.map((preset) => (
                            <button
                              key={preset}
                              onClick={() => handleSetDefaults({ targetRir: preset })}
                              className={`px-3 py-1.5 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                                effortCap === preset
                                  ? "bg-primary text-primary-foreground"
                                  : "bg-muted text-muted-foreground"
                              }`}
                            >
                              {preset}
                            </button>
                          ))}
                        </div>
                        <p className="text-xs text-muted-foreground px-4 pb-3">
                          {effortCap == null
                            ? "Hitting the target reps is the whole test."
                            : "Sessions where you don't log effort won't count either way."}
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {/* Increment sections — stacked in one grid cell so this area's
                    height never changes when the scheme does. See incrementSections. */}
                <div className="grid">
                {/* Kg increment — shown for the load-bearing schemes */}
                {incrementSections.includes("weight") && (
                  <div className={`col-start-1 row-start-1 border-t border-border ${showWeightIncrement ? "" : "invisible pointer-events-none"}`}>
                    <p className="text-xs text-muted-foreground uppercase tracking-wider px-4 pt-3 pb-1">
                      Weight increment
                    </p>
                    <div className="flex flex-wrap gap-2 px-4 pb-3">
                      <button
                        onClick={() => handleIncrementChange(null)}
                        className={`px-3 py-1.5 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                          increment == null
                            ? "bg-primary text-primary-foreground"
                            : "bg-muted text-muted-foreground"
                        }`}
                      >
                        Auto
                      </button>
                      {KG_INCREMENT_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          onClick={() => handleIncrementChange(preset)}
                          className={`px-3 py-1.5 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                            increment === preset
                              ? "bg-primary text-primary-foreground"
                              : "bg-muted text-muted-foreground"
                          }`}
                        >
                          +{preset}kg
                        </button>
                      ))}
                      {/* A chip that reveals the input, rather than an input
                          mounted forever for the least-used value. */}
                      <button
                        onClick={() => setShowCustomKg((v) => !v)}
                        className={`px-3 py-1.5 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                          increment != null && !KG_INCREMENT_PRESETS.includes(increment as never)
                            ? "bg-primary text-primary-foreground"
                            : "bg-muted text-muted-foreground"
                        }`}
                      >
                        {increment != null && !KG_INCREMENT_PRESETS.includes(increment as never)
                          ? `+${increment}kg`
                          : "Custom…"}
                      </button>
                    </div>
                    {showCustomKg && (
                      <div className="flex items-center gap-3 px-4 py-3 border-t border-border">
                        <span className="text-base font-medium text-muted-foreground shrink-0">+</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          autoFocus
                          placeholder="Custom kg"
                          value={customKgInput}
                          onChange={(e) => setCustomKgInput(sanitizeDecimalInput(e.target.value))}
                          className="flex-1 min-w-0 bg-transparent text-base font-medium outline-none placeholder:text-muted-foreground/50"
                        />
                        <button
                          onClick={() => {
                            const val = parseFloat(customKgInput);
                            if (!isNaN(val) && val >= 0) handleIncrementChange(val);
                          }}
                          disabled={!customKgInput || isNaN(parseFloat(customKgInput))}
                          className="shrink-0 px-4 py-1.5 rounded-lg bg-primary text-primary-foreground text-sm font-semibold disabled:opacity-30 active:scale-95 transition-all"
                        >
                          Set
                        </button>
                      </div>
                    )}
                    {learnedStackLabel && (
                      <div className="flex items-center justify-between gap-3 px-4 py-1 border-t border-border">
                        <p className="text-sm text-muted-foreground">
                          Learned stack: {learnedStackLabel}
                        </p>
                        <button
                          onClick={handleForgetStack}
                          className="min-h-11 shrink-0 px-3 text-sm font-semibold text-primary active:scale-95 transition-all"
                        >
                          Forget
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Rep increment — the rep ladder's step, double progression's
                    step inside the range, and the climb on a bodyweight load
                    scheme. Below the weight row when both apply. */}
                {incrementSections.includes("reps") && (
                  <div className={`col-start-1 ${showWeightIncrement && showRepIncrement ? "row-start-2" : "row-start-1"} border-t border-border ${showRepIncrement ? "" : "invisible pointer-events-none"}`}>
                    <p className="text-xs text-muted-foreground uppercase tracking-wider px-4 pt-3 pb-1">
                      Rep increment
                    </p>
                    <div className="flex gap-2 px-4 pb-3">
                      {REP_INCREMENT_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          onClick={() => handleIncrementRepsChange(preset)}
                          className={`px-3 py-1.5 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                            incrementReps === preset
                              ? "bg-primary text-primary-foreground"
                              : "bg-muted text-muted-foreground"
                          }`}
                        >
                          +{preset}
                        </button>
                      ))}
                      <button
                        onClick={() => setShowCustomReps((v) => !v)}
                        className={`px-3 py-1.5 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                          !REP_INCREMENT_PRESETS.includes(incrementReps as never) && incrementReps > 0
                            ? "bg-primary text-primary-foreground"
                            : "bg-muted text-muted-foreground"
                        }`}
                      >
                        {!REP_INCREMENT_PRESETS.includes(incrementReps as never) && incrementReps > 0
                          ? `+${incrementReps}`
                          : "Custom…"}
                      </button>
                    </div>
                    {showCustomReps && (
                      <div className="flex items-center gap-3 px-4 py-3 border-t border-border">
                        <span className="text-base font-medium text-muted-foreground shrink-0">+</span>
                        <input
                          type="text"
                          inputMode="numeric"
                          autoFocus
                          placeholder="Custom reps"
                          value={customRepInput}
                          onChange={(e) => setCustomRepInput(e.target.value)}
                          className="flex-1 min-w-0 bg-transparent text-base font-medium outline-none placeholder:text-muted-foreground/50"
                        />
                        <button
                          onClick={() => {
                            const val = parseInt(customRepInput, 10);
                            if (!isNaN(val) && val >= 0) handleIncrementRepsChange(val);
                          }}
                          disabled={!customRepInput || isNaN(parseInt(customRepInput, 10))}
                          className="shrink-0 px-4 py-1.5 rounded-lg bg-primary text-primary-foreground text-sm font-semibold disabled:opacity-30 active:scale-95 transition-all"
                        >
                          Set
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Duration increment */}
                {incrementSections.includes("time") && (
                  <div className={`col-start-1 row-start-1 border-t border-border ${axes.advance === "duration" ? "" : "invisible pointer-events-none"}`}>
                    <p className="text-xs text-muted-foreground uppercase tracking-wider px-4 pt-3 pb-1">
                      Duration increment
                    </p>
                    <div className="flex gap-2 px-4 pb-3">
                      {[5, 10, 15, 30, 60].map((preset) => (
                        <button
                          key={preset}
                          onClick={() => handleIncrementRepsChange(preset)}
                          className={`px-3 py-1.5 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                            incrementReps === preset
                              ? "bg-primary text-primary-foreground"
                              : "bg-muted text-muted-foreground"
                          }`}
                        >
                          +{preset}s
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Distance increment */}
                {incrementSections.includes("distance") && (
                  <div className={`col-start-1 row-start-1 border-t border-border ${axes.advance === "distance" ? "" : "invisible pointer-events-none"}`}>
                    <p className="text-xs text-muted-foreground uppercase tracking-wider px-4 pt-3 pb-1">
                      Distance increment
                    </p>
                    <div className="flex gap-2 px-4 pb-3">
                      {DISTANCE_INCREMENT_PRESETS_M.map((preset) => (
                        <button
                          key={preset}
                          onClick={() => handleIncrementRepsChange(preset)}
                          className={`px-3 py-1.5 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                            incrementReps === preset
                              ? "bg-primary text-primary-foreground"
                              : "bg-muted text-muted-foreground"
                          }`}
                        >
                          +{preset / 1000}km
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                </div>

                {/* The gate: how many sessions in a row at target before
                    anything moves. Out of Advanced because it is the setting
                    lifters reach for first, and it was three taps deep. */}
                {axes.advance !== "none" && axes.advance !== "manual" && (
                  <div className="border-t border-border">
                    <p className="text-xs text-muted-foreground uppercase tracking-wider px-4 pt-3 pb-1 flex items-center gap-1.5">
                      <CheckCheckIcon className="h-3.5 w-3.5" aria-hidden="true" />
                      Sessions at target
                    </p>
                    <div
                      role="group"
                      aria-label="Sessions at target"
                      className="flex gap-2 px-4 pb-2"
                    >
                      {REQUIRED_HITS_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          onClick={() => updateAxes({ requiredHits: preset })}
                          className={`px-3 py-1.5 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                            (axes.requiredHits ?? REQUIRED_HITS) === preset
                              ? "bg-primary text-primary-foreground"
                              : "bg-muted text-muted-foreground"
                          }`}
                        >
                          {preset} {preset === 1 ? "session" : "sessions"}
                        </button>
                      ))}
                    </div>
                    <p className="text-xs text-muted-foreground px-4 pb-3">
                      Sessions in a row that must hit the target before the
                      weight goes up. Changing it starts the count again from
                      your next workout.
                    </p>
                  </div>
                )}

                {/* Plan opt-in. Always mounted, and greyed rather than
                    unmounted for the two schemes that never suggest anything,
                    so switching schemes can't change the sheet's height and
                    slide the row under the user's finger. */}
                <div
                  className={`border-t border-border ${
                    axes.advance === "none" || axes.advance === "manual"
                      ? "opacity-40 pointer-events-none"
                      : ""
                  }`}
                >
                  <button
                    role="switch"
                    aria-checked={applyToPlan}
                    onClick={() => handleApplyToPlanChange(!applyToPlan)}
                    className="w-full flex items-center justify-between gap-3 px-4 py-3 min-h-[44px] text-left active:bg-muted/50 transition-colors"
                  >
                    <span className="flex-1 min-w-0">
                      <span className="block text-base font-medium">
                        Apply bumps to the plan
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        Taking a suggestion rewrites these planned sets, so next
                        session starts at the new numbers
                      </span>
                    </span>
                    <span
                      className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
                        applyToPlan ? "bg-primary" : "bg-border"
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform ${
                          applyToPlan ? "translate-x-[22px]" : "translate-x-0.5"
                        }`}
                      />
                    </span>
                  </button>
                </div>

                {/* Effort-prompt opt-out. Unlike the plan opt-in above, this
                    stays fully active regardless of scheme — it's meant to
                    cover exercises with no progression engagement at all. */}
                <div className="border-t border-border">
                  <button
                    role="switch"
                    aria-checked={suppressEffortPrompt}
                    onClick={() => handleSuppressEffortPromptChange(!suppressEffortPrompt)}
                    className="w-full flex items-center justify-between gap-3 px-4 py-3 min-h-[44px] text-left active:bg-muted/50 transition-colors"
                  >
                    <span className="flex-1 min-w-0">
                      <span className="block text-base font-medium">
                        Skip the effort prompt
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        Never ask how much was left, even if this exercise
                        has an effort cap
                      </span>
                      {suppressEffortPrompt && axes.advance !== "none" && (
                        <span className="block text-xs text-muted-foreground mt-1">
                          Progress on this exercise may stay pending — nothing
                          will supply the effort data it&apos;s waiting on
                        </span>
                      )}
                    </span>
                    <span
                      className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
                        suppressEffortPrompt ? "bg-primary" : "bg-border"
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform ${
                          suppressEffortPrompt ? "translate-x-[22px]" : "translate-x-0.5"
                        }`}
                      />
                    </span>
                  </button>
                </div>

                {/* ── Layer 3: Advanced ───────────────────────────────────── */}
                {/* Nothing is hidden and nothing is mandatory. Opening this and
                    changing anything relabels the exercise Custom, and the
                    sentence above updates to match. */}
                <div
                  className={`border-t border-border ${
                    axes.advance === "none" || axes.advance === "manual"
                      ? "opacity-40 pointer-events-none"
                      : ""
                  }`}
                >
                  <button
                    aria-expanded={showAdvanced}
                    onClick={() => setShowAdvanced((v) => !v)}
                    className="w-full flex items-center justify-between px-4 py-3 min-h-[44px] text-left active:bg-muted/50 transition-colors"
                  >
                    <span className="text-base font-medium">Advanced</span>
                    <span className="text-muted-foreground text-sm">
                      {showAdvanced ? "Hide" : "Show"}
                    </span>
                  </button>

                  {showAdvanced && (
                    <>
                      <p className="text-xs text-muted-foreground px-4 pb-2">
                        Changing which sets count starts the count again from
                        your next workout.
                      </p>

                      <p className="text-xs text-muted-foreground uppercase tracking-wider px-4 pt-2 pb-1 flex items-center gap-1.5">
                        <AlignEndVerticalIcon className="h-3.5 w-3.5" aria-hidden="true" />
                        Which sets have to clear
                      </p>
                      <div
                        role="group"
                        aria-label="Which sets have to clear"
                        className="flex flex-wrap gap-2 px-4 pb-3"
                      >
                        {SCOPE_OPTIONS.map((opt) => (
                          <button
                            key={opt.value}
                            onClick={() => updateAxes({ scope: opt.value })}
                            className={`px-3 py-1.5 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                              axes.scope === opt.value
                                ? "bg-primary text-primary-foreground"
                                : "bg-muted text-muted-foreground"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>


                      {/* A back-off cuts the load, which only a reps scheme
                          has to cut (effectiveRegress), so a timed or distance
                          exercise is not offered one. */}
                      {isRepsMeasure && (
                      <>
                      <p className="text-xs text-muted-foreground uppercase tracking-wider px-4 pt-2 pb-1 flex items-center gap-1.5">
                        <TrendingDownIcon className="h-3.5 w-3.5" aria-hidden="true" />
                        When you keep missing
                      </p>
                      <div
                        role="group"
                        aria-label="When you keep missing"
                        className="flex flex-wrap gap-2 px-4 pb-3"
                      >
                        <button
                          onClick={() => updateAxes({ regress: "hold" })}
                          className={`px-3 py-1.5 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                            axes.regress === "hold"
                              ? "bg-primary text-primary-foreground"
                              : "bg-muted text-muted-foreground"
                          }`}
                        >
                          Hold
                        </button>
                        {BACKOFF_PCT_PRESETS.map((preset) => (
                          <button
                            key={preset}
                            onClick={() =>
                              updateAxes({ regress: "backoff", backoffPct: preset })
                            }
                            className={`px-3 py-1.5 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                              axes.regress === "backoff" && axes.backoffPct === preset
                                ? "bg-primary text-primary-foreground"
                                : "bg-muted text-muted-foreground"
                            }`}
                          >
                            −{preset}%
                          </button>
                        ))}
                      </div>

                      {axes.regress === "backoff" && (
                        <>
                          <p className="text-xs text-muted-foreground uppercase tracking-wider px-4 pt-2 pb-1 flex items-center gap-1.5">
                            <TrendingDownIcon className="h-3.5 w-3.5" aria-hidden="true" />
                            After this many short workouts
                          </p>
                          <div
                            role="group"
                            aria-label="After this many short workouts"
                            className="flex gap-2 px-4 pb-3"
                          >
                            {Array.from({ length: MAX_REQUIRED_HITS }, (_, i) => i + 1).map(
                              (preset) => (
                                <button
                                  key={preset}
                                  onClick={() => updateAxes({ backoffAfter: preset })}
                                  className={`px-3 py-1.5 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                                    axes.backoffAfter === preset
                                      ? "bg-primary text-primary-foreground"
                                      : "bg-muted text-muted-foreground"
                                  }`}
                                >
                                  {preset} short
                                </button>
                              ),
                            )}
                          </div>
                        </>
                      )}

                      </>
                      )}

                      <p className="text-xs text-muted-foreground uppercase tracking-wider px-4 pt-2 pb-1 flex items-center gap-1.5">
                        <MoonIcon className="h-3.5 w-3.5" aria-hidden="true" />
                        On a low-readiness day
                      </p>
                      <div
                        role="group"
                        aria-label="On a low-readiness day"
                        className="flex flex-wrap gap-2 px-4 pb-3"
                      >
                        {READINESS_OPTIONS.map((opt) => (
                          <button
                            key={opt.value}
                            onClick={() => updateAxes({ readiness: opt.value })}
                            className={`px-3 py-1.5 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                              axes.readiness === opt.value
                                ? "bg-primary text-primary-foreground"
                                : "bg-muted text-muted-foreground"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>

                {/* Exercise-type override — strength only. Not a progression
                    setting: it is here because it decides how coarse an
                    increment the ladder may propose, so it sits directly under
                    the increments and says so. "Default" inherits the
                    exercise's intrinsic type. */}
                {!isRunning && !exerciseIsTimed && (
                  <div className="border-t border-border">
                    <p className="text-xs text-muted-foreground uppercase tracking-wider px-4 pt-3 pb-0.5">
                      Type{exerciseTypeDefault ? ` · default ${EXERCISE_TYPE_LABELS[exerciseTypeDefault as ExerciseType]}` : ""}
                    </p>
                    <p className="text-xs text-muted-foreground px-4 pb-2">
                      Sets how coarse an increment gets suggested.
                    </p>
                    <div className="flex flex-wrap gap-2 px-4 pb-3">
                      <button
                        onClick={() => handleTypeOverrideChange(null)}
                        className={`px-3 py-1.5 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                          typeOverride == null
                            ? "bg-primary text-primary-foreground"
                            : "bg-muted text-muted-foreground"
                        }`}
                      >
                        Default
                      </button>
                      {EXERCISE_TYPES.map((t) => (
                        <button
                          key={t}
                          onClick={() => handleTypeOverrideChange(t)}
                          className={`px-3 py-1.5 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                            typeOverride === t
                              ? "bg-primary text-primary-foreground"
                              : "bg-muted text-muted-foreground"
                          }`}
                        >
                          {EXERCISE_TYPE_LABELS[t]}
                        </button>
                      ))}
                    </div>
                    {resolveExerciseType(typeOverride as ExerciseType | null, exerciseTypeDefault as ExerciseType | null) && (
                      <p className="text-xs text-muted-foreground px-4 pb-3">
                        This program treats it as{" "}
                        <span className="font-semibold text-foreground">
                          {EXERCISE_TYPE_LABELS[resolveExerciseType(typeOverride as ExerciseType | null, exerciseTypeDefault as ExerciseType | null)!]}
                        </span>
                        .
                      </p>
                    )}
                  </div>
                )}

                {/* Scroll room so custom inputs stay above the keyboard */}
                <div aria-hidden="true" style={{ height: "var(--kb-height, 0px)" }} />
              </div>
            </div>
            <div className="bg-card rounded-2xl overflow-hidden">
              <button
                onClick={() => { setShowProgressionPicker(false); setCustomKgInput(""); setCustomRepInput(""); setCustomTargetRepsInput(""); setShowCustomKg(false); setShowCustomReps(false); setShowCustomTargetReps(false); }}
                className="w-full flex items-center justify-center py-4 text-base font-semibold text-primary active:bg-muted/50 transition-colors"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
