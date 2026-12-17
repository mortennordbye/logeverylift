/**
 * The home's rows outside edit mode. Apart from layout.ts so the home's client
 * code does not load zod, which layout.ts uses to parse the stored layout.
 */

import type { ResolvedItem } from "@/lib/home/layout";
import { TRAINING_WIDGETS } from "@/lib/home/notices";
import { widgetDef, type WidgetId } from "@/lib/home/widgets";

/** One row of the home outside edit mode: a full-width widget, or one or two S widgets. */
export type HomeRow = { ids: WidgetId[]; half: boolean };

/**
 * Visible widgets (the header excluded) as rows. Consecutive S widgets pair in
 * a two-column row, a lone S takes half a row, M and L take a full row. Visual
 * order equals DOM order.
 */
export function toRows(items: ResolvedItem[]): HomeRow[] {
  const rows: HomeRow[] = [];
  for (const i of items) {
    if (i.hidden || widgetDef(i.id).kind !== "widget") continue;
    const last = rows.at(-1);
    if (i.size === "s" && last?.half && last.ids.length === 1) last.ids.push(i.id);
    else rows.push({ ids: [i.id], half: i.size === "s" });
  }
  return rows;
}

/** The row after which the `afterTraining` notices go: the later of Today and Endurance today. */
export function afterTrainingRow(rows: HomeRow[]): number {
  let at = -1;
  rows.forEach((r, n) => {
    if (r.ids.some((id) => (TRAINING_WIDGETS as readonly string[]).includes(id))) at = n;
  });
  return at;
}
