"use client";

/**
 * The miss answer on a planned session's page (docs/plans/coach-chat-and-swap.md,
 * A1): "Did another sport" for a session of today that is still open, and,
 * for a session answered as missed, its reason with "Change the answer",
 * which takes the miss back (the `unmiss` op).
 */

import type { AnswerSession } from "@/components/features/answer-session";
import { MissedSheet } from "@/components/features/MissedReason";
import { updatePlannedSession } from "@/lib/actions/planned-sessions";
import { isSwap } from "@/lib/utils/checkin";
import { callAction } from "@/lib/utils/stale-bundle";
import { useRouter } from "next/navigation";
import { useState } from "react";

/**
 * "Did another sport": opens the reason sheet with "Another sport" chosen. A
 * bordered button on the session page; `link`, a small text button under a
 * session on home.
 */
export function AnotherSportButton({ session, today, variant = "button" }: { session: AnswerSession; today: string; variant?: "button" | "link" }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={
          variant === "link"
            ? "-ml-1 min-h-11 px-1 text-left text-xs font-semibold text-primary active:opacity-70"
            : "min-h-12 rounded-2xl border border-border px-4 py-3 text-center text-base font-medium active:opacity-70"
        }
      >
        Did another sport
      </button>
      <MissedSheet
        session={open ? session : null}
        today={today}
        endurance
        swapOnly
        onClose={() => setOpen(false)}
        onSaved={() => {
          setOpen(false);
          router.refresh();
        }}
      />
    </>
  );
}

/** A missed session's answer, and "Change the answer". */
export function MissedAnswer({ sessionId, reason }: { sessionId: number; reason: string | null }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function change() {
    if (pending) return;
    setPending(true);
    setError(null);
    const r = await callAction(updatePlannedSession({ op: "unmiss", id: sessionId }));
    setPending(false);
    if (!r.success) {
      setError(r.error);
      return;
    }
    router.refresh();
  }

  return (
    <section className="rounded-2xl bg-muted" data-testid="missed-answer">
      <div className="px-3 py-2">
        <p className="text-sm font-semibold">{isSwap(reason) ? "Swapped" : "Missed"}</p>
        {reason && <p className="text-sm text-muted-foreground">{reason}</p>}
      </div>
      <button
        type="button"
        onClick={change}
        disabled={pending}
        className="min-h-11 w-full border-t border-border px-3 text-left text-sm font-medium text-primary active:opacity-70 disabled:opacity-50"
      >
        Change the answer
      </button>
      {error && (
        <p role="alert" className="px-3 pb-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
