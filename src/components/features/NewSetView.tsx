"use client";

import { BottomSheet } from "@/components/ui/BottomSheet";
import { useReturnTo } from "@/components/ui/BackLink";
import { useSubmitLock } from "@/components/features/use-submit-lock";
import { useToast } from "@/contexts/toast-context";
import { callAction } from "@/lib/utils/stale-bundle";
import { addProgramSet } from "@/lib/actions/programs";
import { distancePresetLabel, formatEndurancePace, formatTime, sanitizeDecimalInput } from "@/lib/utils/format";
import { useUnits } from "@/contexts/user-settings-context";
import { fieldToMeters, fieldUnit, metersToField } from "@/lib/utils/units";
import { type Equipment, isCustomWeight, weightOptionsFor, withCustomOption } from "@/lib/utils/picker-options";
import { logCustomWeight } from "@/lib/actions/custom-weights";
import { disciplineConfig, type Discipline } from "@/lib/utils/discipline";
import type { SetType } from "@/lib/validators/workout";
import type { ProgramSet } from "@/types/workout";
import { Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

// Interpolates orange → yellow → green across the range
function gradientColor(index: number, total: number): string {
  const ratio = index / Math.max(total - 1, 1);
  if (ratio < 0.5) {
    const t = ratio / 0.5;
    return `rgb(${Math.round(249 + (234 - 249) * t)},${Math.round(115 + (179 - 115) * t)},${Math.round(22 + (8 - 22) * t)})`;
  }
  const t = (ratio - 0.5) / 0.5;
  return `rgb(${Math.round(234 + (34 - 234) * t)},${Math.round(179 + (197 - 179) * t)},${Math.round(8 + (94 - 8) * t)})`;
}

const DURATION_OPTIONS = [15, 30, 45, 60, 90, 120, 180, 300, 600];
const RUNNING_DURATION_PRESETS_S = [600, 1200, 1800, 2400, 3000, 3600, 4500, 5400, 7200]; // 10–120 min
const INCLINE_PRESETS = [0, 1, 2, 3, 5, 8, 10, 12, 15];
const HR_ZONES = [
  { zone: 1, label: "Z1", desc: "Recovery" },
  { zone: 2, label: "Z2", desc: "Aerobic" },
  { zone: 3, label: "Z3", desc: "Tempo" },
  { zone: 4, label: "Z4", desc: "Threshold" },
  { zone: 5, label: "Z5", desc: "VO₂Max" },
];

type Props = {
  programId: number;
  programExerciseId: number;
  /** Exercise id — tags custom-weight telemetry. */
  exerciseId: number;
  nextSetNumber: number;
  lastSet?: ProgramSet;
  isTimed?: boolean;
  isWorkout?: boolean;
  isRunning?: boolean;
  /** Triathlon discipline of the exercise. Null → generic run-mode behavior. */
  discipline?: Discipline | null;
  /** Exercise's equipment — picks the weight presets (see weightOptionsFor). */
  equipment?: Equipment | null;
  /** Learned stack pattern, when there is one; replaces the equipment presets. */
  weightStack?: string | null;
};

export function NewSetView({
  programId,
  programExerciseId,
  exerciseId,
  nextSetNumber,
  lastSet,
  isTimed = false,
  isWorkout = false,
  isRunning = false,
  discipline = null,
  equipment = null,
  weightStack = null,
}: Props) {
  const returnTo = useReturnTo();
  const cfg = disciplineConfig(discipline);
  const units = useUnits();
  const unit = fieldUnit(cfg.inputUnit, units);
  const metersToInput = (m: number) => String(metersToField(m, unit));
  const inputToMeters = (val: string): number | null => {
    const n = parseFloat(val);
    if (isNaN(n) || n < 0) return null;
    return fieldToMeters(n, unit, lastSet?.distanceMeters);
  };
  const [showRepsPicker, setShowRepsPicker] = useState(false);
  const [showWeightPicker, setShowWeightPicker] = useState(false);
  const [showDurationPicker, setShowDurationPicker] = useState(false);
  const [showRepsKeypad, setShowRepsKeypad] = useState(false);
  const [showWeightKeypad, setShowWeightKeypad] = useState(false);
  const { busy: saving, lock, unlock } = useSubmitLock();
  const { showToast } = useToast();
  const repsInputRef = useRef<HTMLInputElement>(null);
  const weightInputRef = useRef<HTMLInputElement>(null);

  const [runMode, setRunMode] = useState<"distance" | "time">(
    lastSet?.distanceMeters != null ? "distance"
    : lastSet?.durationSeconds != null ? "time"
    // A ride or a run has no default distance, so it starts on time.
    : cfg.defaultDistanceM != null ? "distance" : "time"
  );
  const [reps, setReps] = useState(lastSet?.targetReps ?? 10);
  const [weight, setWeight] = useState(Number(lastSet?.weightKg ?? 0));
  const [setType, setSetType] = useState<SetType>(
    (lastSet?.setType as SetType | undefined) ?? "working",
  );
  const initialDuration = isRunning
    ? Number(lastSet?.durationSeconds ?? 0)
    : Number(lastSet?.durationSeconds ?? 60);
  const [duration, setDuration] = useState(initialDuration);
  const startDistance = lastSet?.distanceMeters ?? cfg.defaultDistanceM;
  const [distanceMeters, setDistanceMeters] = useState(startDistance ?? 0);
  const [distanceStr, setDistanceStr] = useState(startDistance != null ? metersToInput(startDistance) : "");
  // The units arrive after first render on a cold load; show the field in them.
  const [unitShown, setUnitShown] = useState(unit);
  if (unitShown !== unit) {
    setUnitShown(unit);
    setDistanceStr(distanceMeters > 0 ? metersToInput(distanceMeters) : "");
  }
  const [inclinePercent, setInclinePercent] = useState<number | null>(lastSet?.inclinePercent ?? null);
  const [inclineStr, setInclineStr] = useState(lastSet?.inclinePercent != null ? String(lastSet.inclinePercent) : "");
  const [targetHeartRateZone, setTargetHeartRateZone] = useState<number | null>(lastSet?.targetHeartRateZone ?? null);
  const [repsStr, setRepsStr] = useState(String(lastSet?.targetReps ?? 10));
  const [weightStr, setWeightStr] = useState(String(Number(lastSet?.weightKg ?? 0)));
  const [durationMinStr, setDurationMinStr] = useState(String(Math.floor(initialDuration / 60)));
  const [durationSecStr, setDurationSecStr] = useState(String(initialDuration % 60).padStart(2, "0"));
  const weightScrollRef = useRef<HTMLDivElement>(null);
  const repsScrollRef = useRef<HTMLDivElement>(null);

  const WEIGHT_OPTIONS = weightOptionsFor(equipment, weightStack);
  // A typed-in weight gets its own circle rather than lighting up the nearest
  // preset — see withCustomOption.
  const weightOptions = withCustomOption(WEIGHT_OPTIONS, weight);

  const BASE_REPS = Array.from({ length: 30 }, (_, i) => i + 1);
  const repOptions = reps > 30 ? [...BASE_REPS, reps] : BASE_REPS;

  useEffect(() => {
    if (!showRepsPicker) return;
    requestAnimationFrame(() => {
      const el = repsScrollRef.current;
      if (!el) return;
      const index = repOptions.indexOf(reps);
      const itemWidth = 52; // w-11 (44px) + gap-2 (8px)
      el.scrollLeft = Math.max(0, index * itemWidth - el.clientWidth / 2 + 22);
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showRepsPicker, reps]);

  // Bring a weight's circle to the middle of the row: when the sheet opens, and
  // when a typed value is committed on blur (as in SetEditView), so the circle
  // a typed weight lands on is on screen.
  const centerWeight = (value: number) =>
    requestAnimationFrame(() => {
      const el = weightScrollRef.current;
      if (!el) return;
      const index = withCustomOption(WEIGHT_OPTIONS, value).indexOf(value);
      const itemWidth = 52; // w-11 (44px) + gap-2 (8px)
      // The row's px-5 (20px) comes before the first circle.
      el.scrollLeft = Math.max(0, 20 + index * itemWidth - el.clientWidth / 2 + 22);
    });

  useEffect(() => {
    if (!showWeightPicker) return;
    centerWeight(weight);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showWeightPicker]);

  const handleSave = async () => {
    if (!lock()) return;
    // Telemetry for tuning the weight presets: record the weights people have
    // to type in because no circle offers them. Fire-and-forget.
    if (!isRunning && !isTimed && isCustomWeight(weight, weightStack, equipment) && weight > 0) {
      void callAction(logCustomWeight({ exerciseId, weightKg: weight }));
    }
    const base = { programExerciseId, setNumber: nextSetNumber, restTimeSeconds: 0, setType };
    const input = isRunning
      ? runMode === "distance"
        ? {
            ...base,
            distanceMeters,
            durationSeconds: duration > 0 ? duration : undefined,
            inclinePercent: inclinePercent ?? undefined,
            targetHeartRateZone: targetHeartRateZone ?? undefined,
          }
        : {
            ...base,
            durationSeconds: duration,
            inclinePercent: inclinePercent ?? undefined,
            targetHeartRateZone: targetHeartRateZone ?? undefined,
          }
      : isTimed
        ? { ...base, durationSeconds: duration }
        : { ...base, targetReps: reps, weightKg: weight };
    // Leaving as if the set had been added, when it hadn't, dropped it without
    // a word; offline the rejection left Save spinning. Stay, with the values.
    const r = await callAction(addProgramSet(input));
    if (!r.success) {
      unlock();
      showToast({ variant: "error", message: "Couldn't add the set — try again" });
      return;
    }
    // Back to the sets it came from (a pop), not a push of them: a push left
    // this form in history behind the list.
    returnTo(
      isWorkout
        ? `/programs/${programId}/workout/exercises/${programExerciseId}?edit=true`
        : `/programs/${programId}/exercises/${programExerciseId}?edit=true`
    );
  };

  return (
    <>
      {/* min-h-0 is load-bearing — see the same wrapper in SetEditView. Without
          it this flex child won't shrink below its content, so the Save button
          below is clipped off-screen on short phones with no way to reach it. */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 animate-in fade-in duration-150">
        {/* Set-type toggle: warmup sets are excluded from auto-progression. */}
        <div className="flex rounded-xl overflow-hidden border border-border mb-4 mt-2">
          <button
            type="button"
            onClick={() => setSetType("working")}
            className={`flex-1 py-2 text-sm font-semibold transition-colors ${setType === "working" ? "bg-primary text-primary-foreground" : "bg-muted text-foreground"}`}
          >
            Working set
          </button>
          <button
            type="button"
            onClick={() => setSetType("warmup")}
            className={`flex-1 py-2 text-sm font-semibold transition-colors ${setType === "warmup" ? "bg-primary text-primary-foreground" : "bg-muted text-foreground"}`}
          >
            Warm-up
          </button>
        </div>
        {isRunning ? (
          /* Running mode: distance or time toggle */
          <>
            {/* Mode toggle */}
            <div className="flex rounded-xl overflow-hidden border border-border mb-4 mt-2">
              <button
                onClick={() => setRunMode("distance")}
                className={`flex-1 py-2.5 text-sm font-semibold transition-colors ${runMode === "distance" ? "bg-primary text-primary-foreground" : "bg-muted text-foreground"}`}
              >
                Distance
              </button>
              <button
                onClick={() => setRunMode("time")}
                className={`flex-1 py-2.5 text-sm font-semibold transition-colors ${runMode === "time" ? "bg-primary text-primary-foreground" : "bg-muted text-foreground"}`}
              >
                Time
              </button>
            </div>

            {runMode === "distance" && (
              <>
                {/* Distance presets */}
                <div className="py-4 border-b border-border">
                  <p className="text-xs text-muted-foreground uppercase tracking-wider mb-3">Distance</p>
                  <div className="flex gap-2 overflow-x-auto pb-2 no-scrollbar">
                    {cfg.distancePresetsM.map((m, i) => (
                      <button
                        key={m}
                        onClick={() => {
                          if (m !== distanceMeters) {
                            setDistanceMeters(m);
                            setDistanceStr(metersToInput(m));
                            setDuration(0);
                            setDurationMinStr("0");
                            setDurationSecStr("00");
                          }
                        }}
                        className={`flex-shrink-0 px-4 h-11 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                          distanceMeters === m
                            ? "bg-primary text-primary-foreground"
                            : "bg-muted text-foreground"
                        }`}
                      >
                        {distancePresetLabel(cfg, i, units)}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-2 mt-3">
                    <input
                      type="text"
                      inputMode="decimal"
                      value={distanceStr}
                      onChange={(e) => {
                        const val = sanitizeDecimalInput(e.target.value);
                        setDistanceStr(val);
                        const m = inputToMeters(val);
                        if (m != null) setDistanceMeters(m);
                      }}
                      onBlur={() => {
                        const m = inputToMeters(distanceStr);
                        if (m != null) {
                          setDistanceMeters(m);
                          setDistanceStr(metersToInput(m));
                        }
                      }}
                      className="flex-1 rounded-xl bg-background border border-border px-4 py-2.5 text-center text-xl font-bold outline-none focus:ring-2 ring-primary"
                    />
                    <span className="text-sm font-medium text-muted-foreground">{unit}</span>
                  </div>
                </div>

                {/* Optional duration target */}
                <button
                  onClick={() => setShowDurationPicker(true)}
                  className="w-full flex items-center justify-between py-4 border-b border-border transition-colors hover:bg-muted/50 active:bg-muted/70"
                >
                  <span className="text-base font-medium">Target duration <span className="text-xs text-muted-foreground">(optional)</span></span>
                  <span className="text-base text-muted-foreground">
                    {duration > 0 ? formatTime(duration) : "—"}
                  </span>
                </button>

                {/* Derived pace */}
                {distanceMeters > 0 && duration > 0 && (
                  <div className="py-3 flex items-center justify-center">
                    <span className="px-4 py-1.5 rounded-full bg-primary/10 text-primary text-sm font-semibold">
                      {formatEndurancePace(cfg.paceFormatter, duration, distanceMeters, units)}
                    </span>
                  </div>
                )}
              </>
            )}

            {runMode === "time" && (
              <div className="py-4 border-b border-border">
                <p className="text-xs text-muted-foreground uppercase tracking-wider mb-3">Duration</p>
                <div className="flex gap-2 overflow-x-auto pb-2 no-scrollbar">
                  {RUNNING_DURATION_PRESETS_S.map((secs) => (
                    <button
                      key={secs}
                      onClick={() => {
                        setDuration(secs);
                        setDurationMinStr(String(Math.floor(secs / 60)));
                        setDurationSecStr("00");
                      }}
                      className={`flex-shrink-0 px-4 h-11 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                        duration === secs ? "bg-primary text-primary-foreground" : "bg-muted text-foreground"
                      }`}
                    >
                      {secs % 3600 === 0 ? (secs / 3600) + "h" : (secs / 60) + "m"}
                    </button>
                  ))}
                </div>
                <button
                  onClick={() => setShowDurationPicker(true)}
                  className="w-full flex items-center justify-between mt-3 px-4 py-2.5 rounded-xl bg-muted/50 active:bg-muted/70 transition-colors"
                >
                  <span className="text-sm text-muted-foreground">Custom</span>
                  <span className={`text-sm font-semibold ${duration > 0 && !RUNNING_DURATION_PRESETS_S.includes(duration) ? "text-foreground" : "text-muted-foreground"}`}>
                    {duration > 0 && !RUNNING_DURATION_PRESETS_S.includes(duration) ? formatTime(duration) : "—"}
                  </span>
                </button>
              </div>
            )}

            {/* Incline — treadmill running only */}
            {cfg.showIncline && (
            <div className="py-4 border-b border-border">
              <p className="text-xs text-muted-foreground uppercase tracking-wider mb-3">
                Incline <span className="normal-case text-xs">(optional)</span>
              </p>
              <div className="flex gap-2 overflow-x-auto pb-2 no-scrollbar">
                {INCLINE_PRESETS.map((pct) => (
                  <button
                    key={pct}
                    onClick={() => {
                      const next = inclinePercent === pct ? null : pct;
                      setInclinePercent(next);
                      setInclineStr(next != null ? String(next) : "");
                    }}
                    className={`flex-shrink-0 px-3 h-10 rounded-full text-sm font-semibold transition-all active:scale-95 ${
                      inclinePercent === pct
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-foreground"
                    }`}
                  >
                    {pct}%
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2 mt-3">
                <input
                  type="text"
                  inputMode="numeric"
                  placeholder="0"
                  value={inclineStr}
                  onChange={(e) => {
                    const val = e.target.value.replace(/\D/g, "");
                    setInclineStr(val);
                    const n = parseInt(val);
                    setInclinePercent(!isNaN(n) && val !== "" ? Math.min(30, n) : null);
                  }}
                  onBlur={() => {
                    if (inclinePercent != null) setInclineStr(String(inclinePercent));
                    else setInclineStr("");
                  }}
                  className="flex-1 rounded-xl bg-background border border-border px-4 py-2.5 text-center text-xl font-bold outline-none focus:ring-2 ring-primary"
                />
                <span className="text-sm font-medium text-muted-foreground">%</span>
              </div>
            </div>
            )}
            {/* Target HR Zone */}
            <div className="py-4 border-b border-border">
              <p className="text-xs text-muted-foreground uppercase tracking-wider mb-3">
                Target HR Zone <span className="normal-case text-xs">(optional)</span>
              </p>
              <div className="flex gap-2">
                {HR_ZONES.map(({ zone, label, desc }) => (
                  <button
                    key={zone}
                    onClick={() => setTargetHeartRateZone(targetHeartRateZone === zone ? null : zone)}
                    className={`flex-1 flex flex-col items-center py-2.5 rounded-xl text-sm font-semibold transition-all active:scale-95 ${
                      targetHeartRateZone === zone
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-foreground"
                    }`}
                  >
                    <span>{label}</span>
                    <span className="text-[10px] opacity-70 font-normal">{desc}</span>
                  </button>
                ))}
              </div>
            </div>
          </>
        ) : isTimed ? (
          /* Duration row for timed exercises */
          <button
            onClick={() => setShowDurationPicker(true)}
            className="w-full flex items-center justify-between py-4 border-b border-border transition-colors hover:bg-muted/50 active:bg-muted/70"
          >
            <span className="text-base font-medium">Duration</span>
            <span className="text-base text-muted-foreground">
              {formatTime(duration)}
            </span>
          </button>
        ) : (
          <>
            {/* Reps */}
            <button
              onClick={() => setShowRepsPicker(true)}
              className="w-full flex items-center justify-between py-4 border-b border-border transition-colors hover:bg-muted/50 active:bg-muted/70"
            >
              <span className="text-base font-medium">Reps</span>
              <span className="text-base text-muted-foreground">{reps}</span>
            </button>

            {/* Weight */}
            <button
              onClick={() => setShowWeightPicker(true)}
              className="w-full flex items-center justify-between py-4 border-b border-border transition-colors hover:bg-muted/50 active:bg-muted/70"
            >
              <span className="text-base font-medium">Weight (kg)</span>
              <span className="text-base text-muted-foreground">{weight}</span>
            </button>
          </>
        )}
      </div>

      {/* Save button */}
      <div className="p-4">
        <button
          onClick={handleSave}
          disabled={saving || (isRunning && runMode === "distance" && distanceMeters <= 0) || (isRunning && runMode === "time" && duration <= 0)}
          className="w-full rounded-xl bg-primary py-4 text-base font-semibold text-primary-foreground disabled:opacity-50 disabled:cursor-not-allowed transition-all active:scale-95"
        >
          {saving ? (
            <span className="flex items-center justify-center gap-2">
              <Loader2 className="h-5 w-5 animate-spin" />
              Saving...
            </span>
          ) : (
            "Save"
          )}
        </button>
      </div>

      {/* Duration Picker Modal */}
      <BottomSheet open={showDurationPicker} onClose={() => setShowDurationPicker(false)} blur>
        <div className="w-full bg-card rounded-t-3xl pb-10">
          <div className="flex items-center justify-between px-5 pt-6 pb-5">
            <span className="text-sm text-muted-foreground uppercase tracking-wider">
              Select Duration
            </span>
            <button
              onClick={() => setShowDurationPicker(false)}
              className="text-primary text-sm font-medium"
            >
              Done
            </button>
          </div>
          <div className="flex gap-2 overflow-x-auto px-5 pb-3 no-scrollbar">
            {(isRunning && runMode === "time" ? RUNNING_DURATION_PRESETS_S : DURATION_OPTIONS).map((seconds) => (
              <button
                key={seconds}
                onClick={() => { setDuration(seconds); setDurationMinStr(String(Math.floor(seconds / 60))); setDurationSecStr(String(seconds % 60).padStart(2, "0")); setShowDurationPicker(false); }}
                className={`flex-shrink-0 w-20 h-20 rounded-full flex flex-col items-center justify-center font-bold transition-all active:scale-95 ${
                  duration === seconds ? "bg-primary text-primary-foreground" : "bg-muted text-foreground"
                }`}
              >
                {seconds < 60 ? (
                  <><span className="text-lg">{seconds}</span><span className="text-xs opacity-70">s</span></>
                ) : seconds % 60 === 0 ? (
                  <><span className="text-lg">{seconds / 60}</span><span className="text-xs opacity-70">m</span></>
                ) : (
                  <><span className="text-lg">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span><span className="text-xs opacity-70">m</span></>
                )}
              </button>
            ))}
          </div>
          <div className="px-5 pt-2">
            <div className="flex items-end justify-center gap-2">
              <div className="flex flex-col items-center gap-1">
                <input
                  type="text"
                  inputMode="numeric"
                  value={durationMinStr}
                  onChange={(e) => {
                    const val = e.target.value.replace(/\D/g, "");
                    setDurationMinStr(val);
                    const mins = Math.max(0, Math.min(59, parseInt(val) || 0));
                    setDuration(mins * 60 + (duration % 60));
                  }}
                  onBlur={() => setDurationMinStr(String(Math.floor(duration / 60)))}
                  className="w-24 rounded-xl bg-background border border-border px-2 py-3 text-center text-3xl font-bold outline-none focus:ring-2 ring-primary"
                />
                <span className="text-xs text-muted-foreground">min</span>
              </div>
              <span className="text-3xl font-bold pb-6">:</span>
              <div className="flex flex-col items-center gap-1">
                <input
                  type="text"
                  inputMode="numeric"
                  value={durationSecStr}
                  onChange={(e) => {
                    const val = e.target.value.replace(/\D/g, "");
                    setDurationSecStr(val);
                    const secs = Math.max(0, Math.min(59, parseInt(val) || 0));
                    setDuration(Math.floor(duration / 60) * 60 + secs);
                  }}
                  onBlur={() => setDurationSecStr(String(duration % 60).padStart(2, "0"))}
                  className="w-24 rounded-xl bg-background border border-border px-2 py-3 text-center text-3xl font-bold outline-none focus:ring-2 ring-primary"
                />
                <span className="text-xs text-muted-foreground">sec</span>
              </div>
            </div>
          </div>
        </div>
      </BottomSheet>

      {/* Reps Picker Modal */}
      <BottomSheet open={showRepsPicker} onClose={() => setShowRepsPicker(false)} blur>
          <div className="w-full bg-card rounded-t-3xl pb-10">
            {/* Header */}
            <div className="flex items-center justify-between px-5 pt-6 pb-5">
              <span className="text-sm text-muted-foreground uppercase tracking-wider">
                Select Reps
              </span>
              <button
                onClick={() => {
                  if (!showRepsKeypad) setRepsStr(String(reps));
                  setShowRepsKeypad((v) => !v);
                  setTimeout(() => repsInputRef.current?.focus(), 50);
                }}
                className="text-primary text-sm font-medium"
              >
                Keypad
              </button>
            </div>

            {/* Scroll wheel */}
            <div ref={repsScrollRef} className="flex gap-2 overflow-x-auto px-5 pb-3 no-scrollbar cursor-grab active:cursor-grabbing">
              {repOptions.map((num, idx) => {
                const color = gradientColor(Math.min(idx, 29), 30);
                const selected = reps === num;
                return (
                  <button
                    key={num}
                    onClick={() => setReps(num)}
                    style={
                      selected
                        ? { backgroundColor: color, borderColor: color }
                        : { borderColor: color, color }
                    }
                    className={`flex-shrink-0 w-11 h-11 rounded-full border-2 flex items-center justify-center text-sm font-semibold transition-all ${
                      selected ? "text-black scale-110" : "bg-transparent"
                    }`}
                  >
                    {num}
                  </button>
                );
              })}
            </div>

            {/* Manual input */}
            {showRepsKeypad && (
              <div className="px-5 pt-2 pb-1">
                <input
                  ref={repsInputRef}
                  type="text"
                  inputMode="numeric"
                  value={repsStr}
                  onChange={(e) => {
                    const val = e.target.value.replace(/\D/g, "");
                    setRepsStr(val);
                    setReps(Math.max(1, parseInt(val) || 1));
                  }}
                  onBlur={() => { const n = Math.max(1, parseInt(repsStr) || 1); setReps(n); setRepsStr(String(n)); }}
                  className="w-full rounded-xl bg-background border border-border px-4 py-3 text-center text-2xl font-bold outline-none focus:ring-2 ring-primary"
                />
              </div>
            )}
          </div>
      </BottomSheet>

      {/* Weight Picker Modal */}
      <BottomSheet open={showWeightPicker} onClose={() => setShowWeightPicker(false)} blur>
          <div className="w-full bg-card rounded-t-3xl pb-10">
            {/* Header */}
            <div className="flex items-center justify-between px-5 pt-6 pb-5">
              <span className="text-sm text-muted-foreground uppercase tracking-wider">
                Select Weight
              </span>
              <button
                onClick={() => {
                  if (!showWeightKeypad) setWeightStr(String(weight));
                  setShowWeightKeypad((v) => !v);
                  setTimeout(() => weightInputRef.current?.focus(), 50);
                }}
                className="text-primary text-sm font-medium"
              >
                Keypad
              </button>
            </div>

            {/* Scroll wheel */}
            <div ref={weightScrollRef} className="flex gap-2 overflow-x-auto px-5 pb-3 no-scrollbar cursor-grab active:cursor-grabbing">
              {weightOptions.map((num, idx) => {
                  const color = gradientColor(idx, weightOptions.length);
                  const selected = num === weight;
                  // Typed-in value: dashed ring marks it as off-ladder.
                  const isCustom = isCustomWeight(num, weightStack, equipment);
                  return (
                    <button
                      key={num}
                      aria-pressed={selected}
                      onClick={() => { setWeight(num); setWeightStr(String(num)); }}
                      style={
                        selected
                          ? { backgroundColor: color, borderColor: color }
                          : { borderColor: color, color }
                      }
                      className={`flex-shrink-0 w-11 h-11 rounded-full border-2 flex items-center justify-center text-xs font-semibold transition-all ${
                        selected ? "text-black scale-110" : "bg-transparent"
                      } ${isCustom ? "border-dashed" : ""}`}
                    >
                      {num % 1 === 0 ? num : num.toFixed(1)}
                    </button>
                  );
              })}
            </div>

            {/* Manual input */}
            {showWeightKeypad && (
              <div className="px-5 pt-2 pb-1">
                <input
                  ref={weightInputRef}
                  type="text"
                  inputMode="decimal"
                  value={weightStr}
                  onChange={(e) => {
                    const val = sanitizeDecimalInput(e.target.value);
                    setWeightStr(val);
                    const n = parseFloat(val);
                    if (!isNaN(n)) setWeight(Math.max(0, n));
                  }}
                  onBlur={() => { const n = parseFloat(weightStr) || 0; setWeight(n); setWeightStr(String(n)); centerWeight(n); }}
                  className="w-full rounded-xl bg-background border border-border px-4 py-3 text-center text-2xl font-bold outline-none focus:ring-2 ring-primary"
                />
              </div>
            )}
          </div>
      </BottomSheet>
    </>
  );
}
