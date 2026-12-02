import type { CheckMatch } from "@/lib/session-check";
import { mismatchText, mismatchTimes } from "@/lib/utils/garmin-mismatch";

/**
 * The line under the step page's title that says where the numbers come from
 * (docs/plans/session-check.md, decision 4): "Matched to Garmin · Indoor
 * Cycling · steps split by Garmin laps". One small component, so the match
 * data of the planned session can take its place later.
 */
export function checkMatchText(m: CheckMatch): string {
  if (m.kind === "app") return "Logged in the app";
  if (m.kind === "watch") return "Done on the watch";
  const how =
    m.split === "laps" ? "steps split by Garmin laps" : m.split === "time" ? (m.watchOnly ? "steps split by the planned times" : "steps split by time") : m.watchOnly ? "no Garmin streams yet" : null;
  return ["Matched to Garmin", m.name, how].filter(Boolean).join(" · ");
}

export function CheckMatchLine({ match, sport = "run" }: { match: CheckMatch; sport?: "bike" | "run" }) {
  const mismatch = match.kind === "garmin" ? match.mismatch : null;
  return (
    <>
      <p className="text-xs text-muted-foreground" data-testid="check-match">
        {checkMatchText(match)}
      </p>
      {mismatch && (
        <div className="mt-2 rounded-xl border-2 border-foreground/60 px-3 py-2 text-xs" data-testid="check-mismatch">
          <p className="font-semibold tabular-nums">{mismatchTimes(mismatch)}</p>
          <p className="text-muted-foreground">{mismatchText(mismatch, sport === "bike" ? "ride" : "run")}</p>
        </div>
      )}
    </>
  );
}
