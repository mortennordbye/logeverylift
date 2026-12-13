import { HomeGrid } from "@/components/features/home/HomeGrid";
import { HOME_UI } from "@/components/features/home/fonts";
import { Notices } from "@/components/features/home/Notices";
import { answerSession } from "@/components/features/answer-session";
import { CheckinSheet } from "@/components/features/CheckinSheet";
import { sessionsForCheckin } from "@/lib/checkin";
import { StartBar } from "@/components/features/home/StartBar";
import type { Renderer } from "@/components/features/home/define-widget";
import { renderCoreWidget, renderStreamedWidget } from "@/components/features/home/render-widget";
import { RENDERERS } from "@/components/features/home/widgets";
import { closeStaleOpenSessions } from "@/lib/actions/workout-sessions";
import { needsTermsConsent } from "@/lib/consent";
import { garminAllowed } from "@/lib/garmin/access";
import { activeCycle, loadHomeCore, type HomeContext } from "@/lib/home/core";
import { defaultLayout, layoutKey, parseStoredLayout, resolveLayout } from "@/lib/home/layout";
import { widgetDef, type WidgetId } from "@/lib/home/widgets";
import type { WidgetSize } from "@/lib/home/widgets/types";
import { getUserSettings } from "@/lib/user-settings";
import { requireSession } from "@/lib/utils/session";
import { todayIn } from "@/lib/utils/user-date";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";

/**
 * The home screen, built from the user's widget layout
 * (docs/home-widgets-audit.md, 6.4). Every write runs here, in order, before
 * any Suspense boundary; streamed widgets below only read. Without a saved
 * layout the user sees the default for their type, which renders the same
 * parts in the same order as the page before widgets (e2e/home-default.spec.ts).
 */
export default async function Home({ searchParams }: { searchParams?: Promise<{ checkin?: string }> } = {}) {
  const session = await requireSession();
  // These three do not depend on each other, so they run at the same time:
  // - New accounts and anyone behind on the terms accept them first. Asked
  //   here, not on every route, so it never interrupts a workout in progress.
  // - Failsafe write: close out any workout left open for >10h before rendering.
  // - Today and this week in the user's zone (src/lib/utils/user-date.ts). The
  //   same read carries the home layout, and the terms check shares it.
  const [mustConsent, , settings] = await Promise.all([
    needsTermsConsent(session),
    closeStaleOpenSessions(),
    getUserSettings(session.user.id),
  ]);
  if (mustConsent) redirect("/consent");
  const today = todayIn(settings.timeZone, new Date());

  // -- writes, before any Suspense, in this order --
  // The cycle next: it can start or end a block and write auto sessions,
  // which the reads below must see.
  const cycleResult = await activeCycle();

  // -- reads (the week read in here can still make a cycle's sessions) --
  const core = await loadHomeCore(session, settings, today, cycleResult);
  const audience = { endurance: core.enduranceEnabled, garmin: garminAllowed(session.user.role), cycle: core.info !== null };
  const stored = parseStoredLayout(settings.homeLayout, session.user.id);
  const items = resolveLayout(stored, audience);
  const ctx: HomeContext = { userId: session.user.id, role: session.user.role ?? null, today: core.todayStr };

  // Only visible widgets render; a hidden streamed widget runs no query.
  const renderers: Record<WidgetId, Renderer> = RENDERERS;
  const slots: Partial<Record<WidgetId, ReactNode>> = {};
  for (const item of items) {
    const r = renderers[item.id];
    if (item.hidden || !r) continue;
    slots[item.id] =
      widgetDef(item.id).source === "core"
        ? renderCoreWidget(item.id, r, core, item.size, item.settings)
        : renderStreamedWidget(item.id, r, ctx, item.size, item.settings);
  }

  // Static previews for edit mode and the gallery: every size of every widget
  // this user can have. No data, no query.
  const previews: Partial<Record<WidgetId, Partial<Record<WidgetSize, ReactNode>>>> = {};
  for (const item of items) {
    const r = renderers[item.id];
    if (r) previews[item.id] = Object.fromEntries(widgetDef(item.id).sizes.map((size) => [size, r.Preview({ size })]));
  }

  // The gallery's samples: every widget at its default size (one hidden during
  // an edit appears there too), with made-up data the same for every user.
  const samples: Partial<Record<WidgetId, ReactNode>> = {};
  for (const item of items) {
    const r = renderers[item.id];
    if (r) samples[item.id] = r.Sample({ size: widgetDef(item.id).defaultSize });
  }

  // The evening check-in's push opens Home with ?checkin=<id>: today's open
  // workouts, the one it names first. Read only then.
  const checkinId = Number((await searchParams)?.checkin);
  const day = Number.isInteger(checkinId) && checkinId > 0 ? await sessionsForCheckin(session.user.id, core.todayStr) : { all: [], open: [] };
  // A push tapped after midnight names yesterday's session: it asks nothing about the new day.
  // The named session may be answered already (an answer refreshes Home): the others still are asked.
  const checkin = day.all.some((s) => s.id === checkinId) ? day.open.sort((a, b) => (a.id === checkinId ? -1 : b.id === checkinId ? 1 : 0)) : [];

  return (
    <div className={`${HOME_UI} h-[100dvh] pb-nav-safe bg-home flex flex-col overflow-hidden`}>
      {checkin.length > 0 && (
        <CheckinSheet
          // A mixed session (bike and swim) logs its time on its first sport, as "Did you do it?" does.
          sessions={checkin.map((s) => ({ ...answerSession(s), sport: s.sport ?? s.sports[0] ?? null, programId: s.programId }))}
          today={core.todayStr}
          endurance={core.enduranceEnabled}
        />
      )}
      <HomeGrid
        key={`${layoutKey(items)}@${stored?.updatedAt ?? "default"}`}
        items={items}
        defaultItems={defaultLayout(audience)}
        baseUpdatedAt={stored?.updatedAt ?? null}
        title={slots.title}
        slots={slots}
        previews={previews}
        samples={samples}
        topNotices={<Notices slot="top" core={core} />}
        afterTraining={<Notices slot="afterTraining" core={core} />}
        endNotices={<Notices slot="end" core={core} />}
        startBar={core.info ? null : <StartBar />}
      />
    </div>
  );
}
