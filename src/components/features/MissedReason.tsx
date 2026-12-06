"use client";

/**
 * Why a planned session was missed (docs/plans/coach-chat-and-swap.md, A1):
 * the reason chips, "Another sport" with the day's activities of other sports
 * and a text field, and the note. One form for the evening check-in, "Did you
 * do it?" on home, the calendar and the cycle's sessions, and "Did another
 * sport" on today's session. The reason is stored as the session's missed
 * reason, which the coach reads. Sick opens the sick-period sheet for a user
 * with the endurance add-on.
 */

import type { AnswerSession } from "@/components/features/answer-session";
import { IllnessSheet, type IllnessDraft } from "@/components/features/IllnessSheet";
import { PlanSheetPanel, SectionLabel } from "@/components/features/PlanSheetPanel";
import { ButtonReason, LABEL } from "@/components/features/season-ui";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { useUnits } from "@/contexts/user-settings-context";
import { updatePlannedSession } from "@/lib/actions/planned-sessions";
import { anotherSportActivities, type AnotherSportActivity } from "@/lib/actions/session-match";
import { SPORT_LABEL } from "@/lib/garmin/charts/theme";
import { MISSED_REASONS, MISSED_REASON_MAX, activityLength, activityNote, missedReasonText, type MissedReason } from "@/lib/utils/checkin";
import { callAction } from "@/lib/utils/stale-bundle";
import { fieldUnit, metersToField } from "@/lib/utils/units";
import { useEffect, useState } from "react";

const SWAP: MissedReason = "Another sport";

/**
 * The form's state, its check and its save. `initial` chooses a reason at
 * the start ("Did another sport"). The fields clear when the session changes.
 */
export function useMissedReason(session: AnswerSession | null, opts: { endurance: boolean; initial?: MissedReason | null; onSaved: (id: number) => void }) {
  const initial = opts.initial ?? null;
  const [why, setWhy] = useState<MissedReason | null>(initial);
  const [note, setNote] = useState("");
  const [picked, setPicked] = useState<number | null>(null);
  const [list, setList] = useState<{ id: number; rows: AnotherSportActivity[] } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sick, setSick] = useState<IllnessDraft | null>(null);
  const [last, setLast] = useState(session?.id ?? null);
  if ((session?.id ?? null) !== last) {
    setLast(session?.id ?? null);
    setWhy(initial);
    setNote("");
    setPicked(null);
    setError(null);
  }

  // The day's other sports, read once per session when "Another sport" is chosen. A session with no single sport lists none (D8).
  const wantList = why === SWAP && session !== null && session.sport !== null && list?.id !== session.id;
  const sessionId = session?.id ?? null;
  useEffect(() => {
    if (!wantList || sessionId === null) return;
    let live = true;
    callAction(anotherSportActivities({ plannedSessionId: sessionId })).then(
      (r) => live && setList({ id: sessionId, rows: r.success ? r.data : [] }),
      () => live && setList({ id: sessionId, rows: [] }),
    );
    return () => {
      live = false;
    };
  }, [wantList, sessionId]);

  const activities = session && list?.id === session.id ? list.rows : null;
  const activity = activities?.find((a) => a.id === picked) ?? null;
  const loading = why === SWAP && session?.sport != null && activities === null;

  // Why Save is off.
  const reason =
    why === null
      ? "Pick a reason."
      : why === "Other" && !note.trim()
        ? "Type what happened."
        : why === SWAP && !activity && !note.trim()
          ? activities?.length
            ? "Pick an activity or type what you did."
            : "Type what you did."
          : null;

  /** The stored text: "Another sport · Run 58 min", with a typed note after it. */
  const text = () => {
    if (why === SWAP && activity) return missedReasonText(SWAP, note.trim() ? `${activityNote(activity)} · ${note}` : activityNote(activity));
    return missedReasonText(why!, note);
  };

  async function save() {
    if (!session || why === null || reason !== null) return;
    if (why === "Sick" && opts.endurance) {
      setSick({ startedOn: session.date, endedOn: null, severity: null, notes: note.trim() || null });
      return;
    }
    setSaving(true);
    setError(null);
    const r = await callAction(updatePlannedSession({ op: "miss", id: session.id, reason: text() }));
    setSaving(false);
    if (!r.success) {
      setError(r.error);
      return;
    }
    opts.onSaved(session.id);
  }

  return { why, setWhy, note, setNote, picked, setPicked, activities, loading, saving, error, reason, save, sick, setSick };
}

export type MissedReasonForm = ReturnType<typeof useMissedReason>;

/** The reason chips (none with `swapOnly`), the activities for "Another sport", and the note. */
export function MissedReasonFields({ form, swapOnly = false }: { form: MissedReasonForm; swapOnly?: boolean }) {
  const units = useUnits();
  const { why, setWhy, note, setNote, picked, setPicked, activities, loading } = form;
  const chip = (on: boolean) =>
    `min-h-11 rounded-full px-4 text-sm font-medium active:opacity-70 ${on ? "bg-[color-mix(in_oklab,var(--brand)_18%,transparent)] ring-1 ring-inset ring-brand" : "bg-widget-2"}`;
  const distance = (a: AnotherSportActivity) => {
    if (a.distanceM == null || a.distanceM <= 0) return null;
    const unit = fieldUnit(a.sport === "swim" ? "m" : "km", units);
    const v = metersToField(a.distanceM, unit);
    return `${unit === "m" || unit === "yd" ? Math.round(v) : v.toFixed(1)} ${unit}`;
  };
  const swap = why === SWAP;

  return (
    <>
      {!swapOnly && (
        <fieldset className="flex flex-col gap-1.5">
          <legend className={`mb-1.5 ${LABEL}`}>Why not</legend>
          <div className="flex flex-wrap gap-2">
            {MISSED_REASONS.map((r) => (
              <button key={r} type="button" aria-pressed={why === r} onClick={() => setWhy(r)} className={chip(why === r)}>
                {r}
              </button>
            ))}
          </div>
        </fieldset>
      )}
      {swap && loading && <p className="text-sm text-muted-foreground">Reading your activities</p>}
      {swap && activities && activities.length > 0 && (
        <fieldset className="flex flex-col gap-1.5" data-testid="another-sport-activities">
          <legend className={`mb-1.5 ${LABEL}`}>Other sports that day</legend>
          <div className="flex flex-col gap-2">
            {activities.map((a) => {
              const on = picked === a.id;
              const d = distance(a);
              return (
                <button
                  key={a.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setPicked(on ? null : a.id)}
                  className={`min-h-12 rounded-xl px-3 py-2 text-left active:opacity-70 ${on ? "bg-[color-mix(in_oklab,var(--brand)_18%,transparent)] ring-1 ring-inset ring-brand" : "bg-widget-2"}`}
                >
                  <span className="block text-[15px] font-semibold">
                    {SPORT_LABEL[a.sport]} · {a.startTime}
                  </span>
                  <span className="block text-sm text-muted-foreground">{d ? `${d} · ${activityLength(a.durationS)}` : activityLength(a.durationS)}</span>
                </button>
              );
            })}
          </div>
        </fieldset>
      )}
      <label className="flex flex-col gap-1.5">
        <span className={LABEL}>{swap ? (activities?.length ? "Or type what you did" : "What you did") : "Note for the coach"}</span>
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={MISSED_REASON_MAX}
          rows={2}
          placeholder={swap ? "For example Ski 1 h" : "Optional"}
          className="w-full rounded-xl bg-widget-2 px-3 py-2.5 text-base text-foreground outline-none focus:ring-2 ring-brand resize-none"
        />
      </label>
    </>
  );
}

/** The sick-period sheet that Sick opens, with the session's day as the first day. */
export function MissedIllnessSheet({ form, today, onSaved }: { form: MissedReasonForm; today: string; onSaved: () => void }) {
  return (
    <IllnessSheet
      draft={form.sick}
      today={today}
      onClose={() => form.setSick(null)}
      onSaved={() => {
        form.setSick(null);
        onSaved();
      }}
    />
  );
}

/**
 * The reason sheet on its own: Missed in "Did you do it?", and "Did another
 * sport" on today's session (`swapOnly`). `session` null keeps it closed.
 */
export function MissedSheet({
  session,
  today,
  endurance,
  swapOnly = false,
  onClose,
  onSaved,
}: {
  session: AnswerSession | null;
  today: string;
  endurance: boolean;
  swapOnly?: boolean;
  onClose: () => void;
  onSaved: (id: number) => void;
}) {
  const form = useMissedReason(session, { endurance, initial: swapOnly ? SWAP : null, onSaved });
  const { saving, error, reason, save } = form;
  return (
    <>
      <BottomSheet open={session !== null && form.sick === null} onClose={onClose}>
        {session && (
          <PlanSheetPanel
            label={swapOnly ? "Did another sport" : "Missed session"}
            testId="missed-sheet"
            kicker={<SectionLabel>{session.summary ? `${session.name} · ${session.summary}` : session.name}</SectionLabel>}
            title={swapOnly ? "Did another sport" : "Why did you miss it?"}
            sub={<p className="text-sm text-foreground/80">{swapOnly ? "The session counts as missed. The coach reads what you did." : "The coach reads your answer."}</p>}
          >
            <MissedReasonFields form={form} swapOnly={swapOnly} />
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <div className="flex flex-col">
              <button
                type="button"
                onClick={save}
                disabled={saving || reason != null}
                aria-describedby={reason ? "missed-reason" : undefined}
                className="h-[52px] rounded-2xl bg-primary text-base font-semibold text-primary-foreground disabled:opacity-50 active:opacity-80"
              >
                Save
              </button>
              <ButtonReason id="missed-reason" reason={reason} />
            </div>
          </PlanSheetPanel>
        )}
      </BottomSheet>
      {session && <MissedIllnessSheet form={form} today={today} onSaved={() => onSaved(session.id)} />}
    </>
  );
}
