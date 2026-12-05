"use client";

import { BottomSheet } from "@/components/ui/BottomSheet";
import { acceptCoachProposal, dismissCoachProposal } from "@/lib/actions/coach-proposals";
import type { ChangeOutcome, CoachCardView } from "@/lib/utils/coach";
import { callAction } from "@/lib/utils/stale-bundle";
import { Check, Sparkles } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";

/**
 * The adaptive coach's open proposal on Home (docs/plans/adaptive-coach.md,
 * section 3, steps 6 and 7). The card opens a sheet where every change is
 * ticked; the owner unticks what they do not want and taps Accept, or
 * Dismiss. Nothing changes before Accept. A change the server refuses (the
 * training limits, or the plan moved on) stays in the sheet with why.
 */

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const plural = (n: number) => `${n} ${n === 1 ? "change" : "changes"}`;

export function CoachProposalCard({ proposal }: { proposal: CoachCardView }) {
  const router = useRouter();
  // The push opens Home with ?coach=<id>: the sheet of that proposal starts open.
  const [open, setOpen] = useState(useSearchParams().get("coach") === String(proposal.id));
  const [hidden, setHidden] = useState(false);
  const [picks, setPicks] = useState<number[]>(() => proposal.changes.map((c) => c.index));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<ChangeOutcome[] | null>(null);

  const n = proposal.changes.length;

  function finish() {
    setOpen(false);
    setHidden(true);
    router.refresh();
  }

  async function accept() {
    setSaving(true);
    setError(null);
    const r = await callAction(acceptCoachProposal({ id: proposal.id, picks }));
    setSaving(false);
    if (!r.success) {
      setError(r.error);
      return;
    }
    if (r.data.outcomes.some((o) => o.status === "refused")) setOutcomes(r.data.outcomes);
    else finish();
  }

  async function dismiss() {
    setSaving(true);
    setError(null);
    const r = await callAction(dismissCoachProposal({ id: proposal.id }));
    setSaving(false);
    if (!r.success) {
      setError(r.error);
      return;
    }
    finish();
  }

  if (hidden) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="coach-card"
        className="w-full shrink-0 rounded-widget bg-widget p-3.5 text-left ring-1 ring-inset ring-hairline active:opacity-70"
      >
        <span className="mb-1 flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-semibold text-muted-foreground">
            <Sparkles className="h-[15px] w-[15px] shrink-0" aria-hidden />
            <span className="truncate">Coach · {lowerFirst(proposal.headline)}</span>
          </span>
          <span className="shrink-0 rounded-full bg-brand/15 px-2.5 py-0.5 text-xs font-semibold text-brand">{n ? plural(n) : "No changes"}</span>
        </span>
        <span className="block text-[15px] font-semibold leading-snug">{proposal.summary}</span>
      </button>

      {/* After Accept the proposal is closed: any way out of the sheet refreshes Home. */}
      <BottomSheet open={open} onClose={() => (outcomes ? finish() : !saving && setOpen(false))} blur>
        <div className="flex flex-col rounded-t-2xl bg-background" style={{ maxHeight: "85dvh" }} data-testid="coach-sheet">
          <div className="flex shrink-0 items-start justify-between gap-2 px-4 pb-2 pt-5">
            <div className="min-w-0">
              <h2 className="text-lg font-semibold">Proposal from your coach</h2>
              <p className="text-xs text-muted-foreground">
                {proposal.headline}
                {proposal.meta && ` · ${proposal.meta}`}
              </p>
            </div>
            {!outcomes && (
              <button
                type="button"
                onClick={() => setOpen(false)}
                disabled={saving}
                className="-mt-2.5 min-h-11 shrink-0 px-1 text-sm font-medium text-primary active:opacity-60"
              >
                Close
              </button>
            )}
          </div>
          <div className="flex flex-col gap-1 overflow-y-auto px-4 pb-3">
            <p className="pb-2 text-sm">{proposal.summary}</p>
            {proposal.changes.map((c) => {
              const on = picks.includes(c.index);
              const result = outcomes?.[c.index];
              return (
                <div key={c.index} className="flex gap-3 border-t border-hairline py-2.5">
                  {outcomes ? (
                    <span className="flex h-11 w-6 shrink-0 items-start pt-0.5" aria-hidden>
                      {result?.status === "applied" && <Check className="h-5 w-5 text-pos" />}
                    </span>
                  ) : (
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={on}
                      aria-label={c.title}
                      onClick={() => setPicks(on ? picks.filter((i) => i !== c.index) : [...picks, c.index].sort((a, b) => a - b))}
                      className="-my-2.5 -ml-2 flex min-h-11 min-w-11 shrink-0 items-start justify-center pt-2.5 active:opacity-60"
                    >
                      <span className={`flex h-6 w-6 items-center justify-center rounded-md ${on ? "bg-brand text-white" : "ring-1 ring-inset ring-hairline"}`}>
                        {on && <Check className="h-4 w-4" />}
                      </span>
                    </button>
                  )}
                  <div className="min-w-0">
                    <p className="text-[15px] font-semibold">{c.title}</p>
                    {c.detail && <p className="text-sm">{c.detail}</p>}
                    <p className="text-sm text-muted-foreground">{c.reason}</p>
                    {result?.status === "applied" && <p className="text-sm font-semibold text-pos">Done</p>}
                    {result?.status === "not_picked" && <p className="text-sm text-muted-foreground">Not applied</p>}
                    {result?.status === "refused" && (
                      <p role="alert" className="text-sm text-destructive">
                        Not applied. {result.why}
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
          <div className="flex shrink-0 gap-2 border-t border-hairline px-4 pb-8 pt-3">
            {outcomes ? (
              <button type="button" onClick={finish} className="min-h-11 flex-1 rounded-xl bg-primary text-sm font-semibold text-primary-foreground active:opacity-80">
                Close
              </button>
            ) : (
              <>
                {n > 0 && (
                  <button
                    type="button"
                    onClick={dismiss}
                    disabled={saving}
                    className="min-h-11 flex-1 rounded-xl bg-muted text-sm font-semibold active:opacity-80 disabled:opacity-50"
                  >
                    Dismiss
                  </button>
                )}
                <button
                  type="button"
                  onClick={accept}
                  disabled={saving || (n > 0 && picks.length === 0)}
                  className="min-h-11 flex-1 rounded-xl bg-primary text-sm font-semibold text-primary-foreground active:opacity-80 disabled:opacity-50"
                >
                  {saving ? "Saving…" : n > 0 ? `Accept ${picks.length}` : "OK"}
                </button>
              </>
            )}
          </div>
        </div>
      </BottomSheet>
    </>
  );
}
