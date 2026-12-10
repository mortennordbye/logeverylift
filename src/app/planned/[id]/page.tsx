import { userToday } from "@/lib/user-settings";
import { toDateStr } from "@/lib/utils/cycle-position";
import { DayOnlyButton } from "@/components/features/steps/DayOnlyButton";
import { SavedRunLink } from "@/components/features/guided/SavedRunLink";
import { SessionMatchBlock } from "@/components/features/SessionMatchBlock";
import { AnotherSportButton, MissedAnswer } from "@/components/features/SessionMissAnswer";
import { answerSession } from "@/components/features/answer-session";
import { garminAllowedFor } from "@/lib/garmin/access";
import { sessionMatch } from "@/lib/session-match";
import { matchBlockView } from "@/lib/utils/session-match";
import { STEP_WORD } from "@/components/features/guided/types";
import { enduranceEnabledFor } from "@/lib/endurance";
import { distanceLabel, plannedSessionView } from "@/lib/planned-view";
import { formatSessionLength } from "@/lib/utils/format";
import { keepUnits } from "@/lib/utils/no-break";
import { isSwap } from "@/lib/utils/checkin";
import { shortDay } from "@/lib/utils/seasons";
import { THRESHOLD_LABEL } from "@/lib/utils/thresholds";
import { requireSession } from "@/lib/utils/session";
import type { ThresholdKind } from "@/db/schema/athlete-profile";

import { coachAllowed } from "@/lib/coach/access";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { BackLink } from "@/components/ui/BackLink";

const BAND_TEXT: Record<string, string> = { green: "On plan", yellow: "Partly", orange: "Far off plan", red: "Missed", done: "Done", illness: "Sick" };

/**
 * One planned session with a structured workout (docs/plans/endurance-app.md,
 * 4.3): its steps in the user's own numbers, totals and planned load, and the
 * way in to the guided player, the pool view and the step results.
 */
export default async function PlannedSessionPage({ params }: { params: Promise<{ id: string }> }) {
  const { user } = await requireSession();
  if (!(await enduranceEnabledFor(user.id))) redirect("/");
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) notFound();
  const v = await plannedSessionView(user.id, id);
  if (!v) notFound();
  const [garminOn, today] = await Promise.all([garminAllowedFor(user.id), userToday(user.id).then(toDateStr)]);
  const match = await sessionMatch(user.id, id, { known: v.session, garminOn, today });
  const { session, workout, units, estimate } = v;
  const done = session.state === "done";
  const swim = workout.sport === "swim";
  // "Did another sport" before the day is over (docs/plans/coach-chat-and-swap.md, A1).
  const canSwap = session.date === today && session.status === "planned" && session.state === "planned";

  return (
    <div className="h-[100dvh] pb-nav-safe bg-background flex flex-col overflow-y-auto">
      <div className="flex items-center px-4 pt-6 pb-2 shrink-0">
        <BackLink fallback={{ href: "/week", label: "Week" }} />
      </div>
      <div className="px-4 pt-2 pb-3">
        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {shortDay(session.date)} · {session.priority}
          {session.band ? ` · ${session.band === "red" && isSwap(session.missedReason) ? "Swapped" : BAND_TEXT[session.band]}` : ""}
        </p>
        <h1 className="text-2xl font-bold tracking-tight" data-testid="planned-name">
          {workout.name}
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          {estimate.durationSeconds > 0 ? `${estimate.durationComplete ? "" : "at least "}${formatSessionLength(estimate.durationSeconds)}` : "time open"}
          {estimate.distanceMeters > 0 ? ` · ${estimate.distanceComplete ? "" : "at least "}${distanceLabel(estimate.distanceMeters, workout.sport, units)}` : ""}
          {` · load about ${Math.round(v.plannedLoad.load)}${v.plannedLoad.partial ? " (estimate)" : ""}`}
        </p>
        {v.missingAnchors.length > 0 && (
          <p className="mt-2 rounded-xl bg-amber-500/10 px-3 py-2 text-sm">
            Set {v.missingAnchors.map((k) => THRESHOLD_LABEL[k as ThresholdKind] ?? k).join(", ")} to see these targets in your own numbers.{" "}
            <Link href="/more/account/training-numbers" className="text-primary underline">
              Training numbers
            </Link>
          </p>
        )}
      </div>

      {match && (
        <div className="px-4 pb-3">
          <SessionMatchBlock plannedSessionId={id} view={matchBlockView(match, garminOn, units)} />
        </div>
      )}

      {session.status === "missed" && (
        <div className="px-4 pb-3">
          <MissedAnswer sessionId={id} reason={session.missedReason} />
        </div>
      )}

      <ol className="px-4 flex flex-col gap-1" data-testid="planned-steps">
        {v.rows.map((r) => (
          <li key={r.key} className="flex items-start justify-between gap-3 rounded-xl bg-muted px-3 py-2">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {STEP_WORD[r.type]}
                {r.round ? ` · ${r.round.index}/${r.round.of}` : ""}
              </p>
              <p className="text-sm">{keepUnits(r.text)}</p>
              {r.more.length > 0 && (
                <p className="text-xs text-muted-foreground" data-testid="planned-step-more">
                  {keepUnits(r.more.join(" · "))}
                </p>
              )}
            </div>
            {r.target && <p className="shrink-0 text-sm font-semibold tabular-nums">{keepUnits(r.target.text)}</p>}
          </li>
        ))}
      </ol>

      <div className="mt-auto flex flex-col gap-2 px-4 pt-4 pb-6">
        {!done && <SavedRunLink plannedSessionId={id} />}
        {!done && !swim && (
          <Link href={`/planned/${id}/play`} className="min-h-12 rounded-2xl bg-primary px-4 py-3 text-center text-base font-semibold text-primary-foreground active:opacity-80">
            Start guided
          </Link>
        )}
        {swim && (
          <Link href={`/planned/${id}/pool`} className="min-h-12 rounded-2xl bg-primary px-4 py-3 text-center text-base font-semibold text-primary-foreground active:opacity-80">
            Pool view
          </Link>
        )}
        {!done && session.programId != null && session.date >= today && <DayOnlyButton plannedSessionId={id} />}
        {canSwap && <AnotherSportButton session={answerSession(session)} today={today} />}
        {coachAllowed(user.role) && (
          <Link href={`/more/ai-coach/chat?session=${id}`} className="min-h-12 rounded-2xl border border-border px-4 py-3 text-center text-base font-medium active:opacity-70">
            Ask the coach
          </Link>
        )}
        <Link href={`/planned/${id}/results`} className="min-h-12 rounded-2xl border border-border px-4 py-3 text-center text-base font-medium active:opacity-70">
          {v.results ? "Step results" : done ? "Add step results" : "Log results by hand"}
        </Link>
      </div>
    </div>
  );
}
