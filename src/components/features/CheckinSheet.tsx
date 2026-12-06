"use client";

/**
 * The evening check-in's answer (src/lib/checkin.ts): the push opens Home
 * with `?checkin=<id>` and this sheet asks "Did you train today?" for each
 * workout of today that is not logged, starting with that one.
 *
 * - Yes: an endurance session logs its time here (the fields of the "Did you
 *   do it?" sheet); a lifting session opens its workout to log it.
 * - No: the shared reason form (MissedReason.tsx), stored as the session's
 *   missed reason, which the coach reads.
 */

import type { AnswerSession } from "@/components/features/answer-session";
import { MissedIllnessSheet, MissedReasonFields, useMissedReason } from "@/components/features/MissedReason";
import { PlanSheetPanel, SectionLabel } from "@/components/features/PlanSheetPanel";
import { DoneFields, useConfirmDone } from "@/components/features/SessionAnswers";
import { ButtonReason } from "@/components/features/season-ui";
import { BottomSheet } from "@/components/ui/BottomSheet";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

export type CheckinSession = AnswerSession & { programId: number | null };

export function CheckinSheet({ sessions: given, today, endurance }: { sessions: CheckinSession[]; today: string; endurance: boolean }) {
  const router = useRouter();
  // Kept from the first render: an answer refreshes Home, which drops the answered session from the props.
  const [sessions] = useState(given);
  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState<"yes" | "no" | null>(null);
  const current = sessions[index] ?? null;

  /** Off Home's `?checkin`, so a reload does not open the sheet again. */
  const close = () => {
    setIndex(sessions.length);
    router.replace("/", { scroll: false });
    router.refresh();
  };
  /** The next open session of today, or close. */
  const next = () => {
    setAnswer(null);
    if (index + 1 < sessions.length) setIndex(index + 1);
    else close();
  };

  const missed = useMissedReason(current, { endurance, onSaved: next });
  const session = missed.sick ? null : current;
  const form = useConfirmDone(session, next);
  const saving = answer === "no" ? missed.saving : form.saving;
  const error = answer === "no" ? missed.error : form.error;
  // Without the endurance add-on a run is logged as a workout too: the time form needs the add-on.
  const strength = session !== null && (session.sport === null || !endurance);

  const reason =
    answer === null
      ? "Pick Yes or No."
      : answer === "yes"
        ? strength
          ? session.programId === null
            ? "Log it from your programs."
            : null
          : form.reason
        : missed.reason;

  async function save() {
    if (!session || answer === null) return;
    return answer === "yes" ? form.save() : missed.save();
  }

  const choice = (on: boolean) =>
    `h-12 rounded-[14px] text-[15px] font-semibold active:opacity-70 ring-1 ring-inset ${on ? "ring-brand bg-[color-mix(in_oklab,var(--brand)_18%,transparent)]" : "ring-foreground/15"}`;

  return (
    <>
      <BottomSheet open={session !== null} onClose={close}>
        {session && (
          <PlanSheetPanel
            label="Evening check-in"
            testId="checkin-sheet"
            kicker={<SectionLabel>{sessions.length > 1 ? `Today · ${index + 1} of ${sessions.length}` : "Today"}</SectionLabel>}
            title="Did you train today?"
            sub={<p className="text-sm text-foreground/80">{session.summary ? `${session.name} · ${session.summary}` : session.name}</p>}
          >
            <div className="grid grid-cols-2 gap-2">
              <button type="button" aria-pressed={answer === "yes"} onClick={() => setAnswer("yes")} className={choice(answer === "yes")}>
                Yes
              </button>
              <button type="button" aria-pressed={answer === "no"} onClick={() => setAnswer("no")} className={choice(answer === "no")}>
                No
              </button>
            </div>
            {answer === "yes" && !strength && <DoneFields form={form} />}
            {answer === "yes" && strength && <p className="text-sm text-foreground/80">Log the sets you did, so they count.</p>}
            {answer === "no" && <MissedReasonFields form={missed} />}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <div className="flex flex-col">
              {answer === "yes" && strength && session.programId !== null ? (
                <Link
                  // Replaces the ?checkin entry, so Back does not open the sheet again.
                  replace
                  href={`/programs/${session.programId}/workout`}
                  className="flex h-[52px] items-center justify-center rounded-2xl bg-primary text-base font-semibold text-primary-foreground active:opacity-80"
                >
                  Open workout
                </Link>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={save}
                    disabled={saving || reason != null}
                    aria-describedby={reason ? "checkin-reason" : undefined}
                    className="h-[52px] rounded-2xl bg-primary text-base font-semibold text-primary-foreground disabled:opacity-50 active:opacity-80"
                  >
                    Save
                  </button>
                  <ButtonReason id="checkin-reason" reason={reason} />
                </>
              )}
            </div>
          </PlanSheetPanel>
        )}
      </BottomSheet>
      <MissedIllnessSheet form={missed} today={today} onSaved={next} />
    </>
  );
}
