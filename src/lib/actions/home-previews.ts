"use server";

import type { Renderer } from "@/components/features/home/define-widget";
import type { Previews } from "@/components/features/home/HomeEditGrid";
import { RENDERERS } from "@/components/features/home/widgets";
import { WIDGETS, isWidgetId, widgetDef, type WidgetId } from "@/lib/home/widgets";
import { requireSession } from "@/lib/utils/session";
import type { ActionResult } from "@/types/workout";
import type { ReactNode } from "react";
import { z } from "zod";

/**
 * What home edit mode shows besides the user's own widgets: the static
 * previews of each widget at every size, and the gallery's samples. Only edit
 * mode uses them, so the home page does not send them; HomeGrid asks for them
 * when the user starts to enter edit mode.
 *
 * Neither reads data: previews show none, samples show made-up data that is
 * the same for every user (samples.ts). The client sends the ids of the
 * widgets on its home, which the page already filtered to what this user can
 * have.
 */

export type EditPreviews = {
  /** Static previews per widget and size. */
  previews: Previews;
  /** Each widget at its default size with made-up data, for the gallery only. */
  samples: Partial<Record<WidgetId, ReactNode>>;
};

const schema = z
  .object({
    ids: z
      .array(z.string().refine(isWidgetId))
      .max(Object.keys(WIDGETS).length),
  })
  .strict();

export async function homeEditPreviews(data: unknown): Promise<ActionResult<EditPreviews>> {
  await requireSession();
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    return { success: false, error: "Invalid input", fieldErrors: parsed.error.flatten().fieldErrors };
  }

  const renderers: Record<WidgetId, Renderer> = RENDERERS;
  const out: EditPreviews = { previews: {}, samples: {} };
  for (const id of parsed.data.ids as WidgetId[]) {
    const r = renderers[id];
    const def = widgetDef(id);
    out.previews[id] = Object.fromEntries(def.sizes.map((size) => [size, r.Preview({ size })]));
    out.samples[id] = r.Sample({ size: def.defaultSize });
  }
  return { success: true, data: out };
}
