"use client";

import { formatDuration } from "@/lib/utils/format";
import type { WorkoutGarminState } from "@/lib/ride-garmin";
import type { SessionWithStats } from "@/types/workout";
import { Calendar, Search } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { BackLink } from "@/components/ui/BackLink";
import { IdlePrefetch } from "@/components/features/IdlePrefetch";
import { dateLabel } from "@/lib/utils/date-label";

function formatDate(d: Date): string {
  return dateLabel(d, "EEEE, MMMM d");
}

/** The Garmin line of a ride or run in the list: matched, still waiting, or far apart in length. */
const GARMIN_TEXT: Record<WorkoutGarminState, string> = { matched: "Matched to Garmin", waiting: "Waiting for Garmin", differ: "App and Garmin differ" };

export function HistoryClient({ sessions, garmin = {} }: { sessions: SessionWithStats[]; garmin?: Record<number, WorkoutGarminState> }) {
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter((s) => {
      if (s.programName?.toLowerCase().includes(q)) return true;
      return s.exerciseNames.some((name) => name.toLowerCase().includes(q));
    });
  }, [sessions, query]);
  const newest = sessions[0] ? `/history/${sessions[0].id}` : null;

  return (
    <div className="h-[100dvh] bg-background flex flex-col overflow-hidden">
      {/* The newest session is the one most often opened from here. */}
      {newest && <IdlePrefetch paths={[newest]} full={[newest]} />}
      <div className="flex items-center px-4 pt-6 pb-2 shrink-0">
        <BackLink fallback={{ href: "/more", label: "More" }} />
      </div>
      <div className="px-4 pt-2 pb-4 shrink-0">
        <h1 className="text-3xl font-bold tracking-tight">History</h1>
      </div>

      {sessions.length > 0 && (
        <div className="px-4 pb-3 shrink-0">
          <label className="flex items-center gap-2 bg-muted rounded-xl px-3 h-11">
            <Search className="w-4 h-4 text-muted-foreground shrink-0" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter by program or exercise"
              className="flex-1 bg-transparent outline-none text-sm placeholder:text-muted-foreground"
            />
          </label>
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-4">
        {sessions.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full gap-4 pb-nav-safe">
            <Calendar className="w-12 h-12 text-muted-foreground" />
            <p className="text-muted-foreground text-center">
              Complete a workout to see it here
            </p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center pt-12 gap-2 pb-nav-safe">
            <p className="text-sm text-muted-foreground">
              No sessions match &ldquo;{query}&rdquo;
            </p>
          </div>
        ) : (
          <div className="space-y-3 pb-nav-safe">
            {filtered.map((session) => (
              <Link key={session.id} href={`/history/${session.id}`} className="block">
                <div className="bg-card rounded-2xl p-4 active:bg-muted/50 transition-colors">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold truncate">
                        {session.programName ?? "Ad hoc workout"}
                      </p>
                      <p className="text-sm text-muted-foreground mt-0.5">
                        {formatDate(new Date(session.startTime))}
                      </p>
                      {session.intendedDate && (
                        <p className="text-xs text-muted-foreground mt-0.5">
                          Make-up for {formatDate(new Date(`${session.intendedDate}T00:00:00`))}
                        </p>
                      )}
                    </div>
                    {session.durationMinutes > 0 && (
                      <span className="text-sm text-muted-foreground tabular-nums shrink-0">
                        {formatDuration(session.durationMinutes)}
                      </span>
                    )}
                  </div>
                  <div className="flex gap-2 mt-3 flex-wrap">
                    {session.source === "auto" ? (
                      <span className="text-xs font-semibold text-emerald-600 bg-emerald-500/15 rounded-full px-2.5 py-1">
                        Done · automatic
                      </span>
                    ) : session.setCount === 0 ? (
                      <span className="text-xs text-muted-foreground/60 italic px-0.5">
                        No sets tracked
                      </span>
                    ) : (
                      <>
                        <span className="text-xs bg-muted rounded-full px-2.5 py-1">
                          {session.setCount} {session.setCount === 1 ? "set" : "sets"}
                        </span>
                        <span className="text-xs bg-muted rounded-full px-2.5 py-1">
                          {session.exerciseCount} {session.exerciseCount === 1 ? "exercise" : "exercises"}
                        </span>
                        {session.totalVolumeKg > 0 && (
                          <span className="text-xs bg-muted rounded-full px-2.5 py-1">
                            {session.totalVolumeKg.toLocaleString("en-US")}kg
                          </span>
                        )}
                        {session.source === "assistant" && (
                          <span className="text-xs bg-muted rounded-full px-2.5 py-1">By your assistant</span>
                        )}
                      </>
                    )}
                    {garmin[session.id] && (
                      <span
                        className={`text-xs rounded-full px-2.5 py-1 ${garmin[session.id] === "differ" ? "font-semibold border border-foreground/60" : garmin[session.id] === "matched" ? "bg-muted" : "text-muted-foreground border border-dashed border-border"}`}
                        data-testid="history-garmin"
                      >
                        {GARMIN_TEXT[garmin[session.id]]}
                      </span>
                    )}
                  </div>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
