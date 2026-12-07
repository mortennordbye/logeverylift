/**
 * Today's structured endurance sessions on home (docs/plans/endurance-app.md,
 * 4.1). Only with the endurance switch on and only for sessions with a
 * workout, which C2's home read leaves out (they have no program). The
 * strength card above it does not change. An open session offers "Did
 * another sport" (docs/plans/coach-chat-and-swap.md, A1).
 */

import { SavedRunLink } from "@/components/features/guided/SavedRunLink";
import { AnotherSportButton } from "@/components/features/SessionMissAnswer";
import Link from "next/link";

export type EnduranceTodayRow = {
  id: number;
  /** The session's day (today). Absent in the edit-mode sample, which offers no answer. */
  date?: string;
  name: string;
  sport: "swim" | "bike" | "run";
  summary: string | null;
  /** "45 min · 30 km", already in the user's units. */
  amount: string | null;
  done: boolean;
  /** The program the session runs. */
  programId?: number | null;
};

export function EnduranceTodayCard({ rows }: { rows: EnduranceTodayRow[] }) {
  if (rows.length === 0) return null;
  return (
    <div className="rounded-2xl bg-muted px-4 py-3 shrink-0" data-testid="endurance-today">
      <div className="flex items-center justify-between mb-1">
        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Endurance today</p>
        <Link href="/week" className="min-h-11 inline-flex items-center text-xs font-semibold text-primary active:opacity-70">
          This week →
        </Link>
      </div>
      <ul className="flex flex-col divide-y divide-border/40">
        {rows.map((r) => (
          <li key={r.id} className="flex items-center justify-between gap-2 py-2" data-testid="endurance-today-row">
            <div className="min-w-0 flex-1">
              <Link href={`/planned/${r.id}`} className="block active:opacity-70">
                <p className="text-sm font-medium truncate">{r.name}</p>
                <p className="text-xs text-muted-foreground truncate">{[r.summary, r.amount].filter(Boolean).join(" · ")}</p>
              </Link>
              {!r.done && r.date && (
                <AnotherSportButton
                  session={{ id: r.id, date: r.date, name: r.name, summary: r.summary, sport: r.sport }}
                  today={r.date}
                  variant="link"
                />
              )}
            </div>
            <div className="shrink-0 flex items-center gap-2">
              {r.done ? (
                <Link href={`/planned/${r.id}/results`} className="min-h-11 inline-flex items-center rounded-xl border border-border px-3 text-sm font-medium active:opacity-70">
                  Results
                </Link>
              ) : (
                <>
                  <SavedRunLink plannedSessionId={r.id} compact />
                  <Link
                    href={r.sport === "swim" ? `/planned/${r.id}/pool` : `/planned/${r.id}/play`}
                    className="min-h-11 inline-flex items-center rounded-xl bg-primary px-3 text-sm font-semibold text-primary-foreground active:opacity-80"
                  >
                    {r.sport === "swim" ? "Pool view" : "Start guided"}
                  </Link>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
