"use client";

import type { RideMode } from "@/db/schema/rides";
import { RUN_MODE_NAME } from "@/lib/utils/run-view";

/** Treadmill or Outdoor in one tap: on the run screen before the start, and on the paused screen of a run. */
export function ModeSwitch({ mode, onChange, disabled = false }: { mode: RideMode; onChange: (m: RideMode) => void; disabled?: boolean }) {
  return (
    <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1" role="group" aria-label="Where you run" data-testid="run-mode">
      {(["indoor", "outdoor"] as const).map((m) => (
        <button
          key={m}
          type="button"
          aria-pressed={mode === m}
          disabled={disabled}
          onClick={() => mode !== m && onChange(m)}
          className={`min-h-11 rounded-lg text-sm font-semibold active:opacity-70 disabled:opacity-50 ${mode === m ? "bg-background text-foreground" : "text-muted-foreground"}`}
        >
          {RUN_MODE_NAME[m]}
        </button>
      ))}
    </div>
  );
}
