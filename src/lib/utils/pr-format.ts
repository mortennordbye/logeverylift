/**
 * A PR as words: its value and what kind of record it is. Shared by the
 * Records tab, the exercise page and the home's Recent PRs widget, apart from
 * PrFeedList so the home does not load the exercise drawings.
 */

import type { PrFeedEntry } from "@/lib/actions/metrics";
import { disciplineConfig } from "@/lib/utils/discipline";
import { formatEnduranceDistance, formatEndurancePace } from "@/lib/utils/format";
import { DEFAULT_UNITS, type Units } from "@/lib/utils/units";

const PR_TYPE_LABEL: Record<string, string> = {
  weight: "Heaviest set",
  estimated_1rm: "Estimated 1RM",
  reps_at_weight: "Reps at weight",
};

/** Subtitle describing what kind of record this is. */
export function prTypeLabel(pr: PrFeedEntry): string {
  if (pr.prType === "distance") {
    return `Longest ${disciplineConfig(pr.discipline).label.toLowerCase()}`;
  }
  if (pr.prType === "pace") {
    return pr.bracket ? `Best ${pr.bracket} pace` : "Best pace";
  }
  return PR_TYPE_LABEL[pr.prType] ?? pr.prType;
}

export function formatPrValue(pr: PrFeedEntry, units: Units = DEFAULT_UNITS): string {
  const { prType, value, weightKg } = pr;
  if (prType === "weight") return `${value} kg`;
  if (prType === "estimated_1rm") return `~${Math.round(value)} kg 1RM`;
  if (prType === "reps_at_weight") {
    return weightKg != null ? `${value} reps @ ${weightKg} kg` : `${value} reps`;
  }
  const cfg = disciplineConfig(pr.discipline);
  if (prType === "distance") {
    // value = meters
    return formatEnduranceDistance(cfg.inputUnit, value, units);
  }
  // pace: value = duration seconds, distanceMeters = the effort's distance
  return pr.distanceMeters != null
    ? formatEndurancePace(cfg.paceFormatter, value, pr.distanceMeters, units)
    : "—";
}
