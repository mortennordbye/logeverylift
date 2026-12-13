import { HOME_UI } from "@/components/features/home/fonts";
import { FormHeader } from "@/components/features/season-ui";
import { BackLabel } from "@/components/ui/BackLink";
import type { BackTarget } from "@/lib/utils/back-nav";
import { Skeleton } from "@/components/ui/Skeleton";
import { ChevronLeftIcon } from "lucide-react";

/**
 * Route-level skeletons shared by more than one `loading.tsx`.
 *
 * These exist so the page-transition slide carries a card shaped like the
 * screen it is standing in for. Geometry has to track the real component —
 * same paddings, same row heights — or the placeholder→content swap shifts and
 * the transition pops. Each one names the component it mirrors; change them
 * together.
 */

/**
 * Where the page's BackLink sits, drawn as it is drawn (src/components/ui/BackLink.tsx):
 * same height, same truncation, so the title below starts on the same line.
 */
export function BackPlaceholder({ back }: { back: BackTarget }) {
  return (
    <span className="flex items-center gap-0.5 text-primary -ml-1 min-h-[44px] min-w-0">
      <ChevronLeftIcon className="w-5 h-5 shrink-0" />
      <span className="text-sm font-medium truncate max-w-[60vw]">
        <BackLabel fallback={back} />
      </span>
    </span>
  );
}

/**
 * Back / Edit header used by WorkoutSetsClient, ProgramDetailClient. `back` is
 * the page's own fallback, so the label matches the page's Back. A loading
 * file has no route params, so a dynamic parent passes an empty `href`: the
 * label still names the page the user came from, or the parent's noun.
 */
export function BackEditHeader({ back }: { back: BackTarget }) {
  return (
    <div className="flex items-center px-4 pt-6 pb-4 shrink-0">
      <div className="w-20 shrink-0 flex items-center">
        <span className="flex items-center gap-0.5 text-primary -ml-1 min-h-[44px]">
          <ChevronLeftIcon className="h-5 w-5" />
          <span className="text-sm font-medium">
            <BackLabel fallback={back} />
          </span>
        </span>
      </div>
      <div className="flex-1" />
      <div className="w-20 shrink-0 flex items-center justify-end">
        <span className="text-primary text-sm font-medium">Edit</span>
      </div>
    </div>
  );
}

/** Mirrors WorkoutSetsClient — used by both the workout and program-edit
 *  variants of the exercise sets screen. */
export function ExerciseSetsSkeleton({ back }: { back: BackTarget }) {
  return (
    <div className="h-[100dvh] pb-nav-safe bg-background flex flex-col overflow-hidden">
      <BackEditHeader back={back} />
      <div className="px-4 pb-4 shrink-0">
        <Skeleton className="h-9 w-52" />
      </div>
      <div className="px-4 pb-4 shrink-0 flex items-center gap-2">
        <Skeleton className="h-[30px] w-24 rounded-full" />
        <Skeleton className="h-[30px] w-20 rounded-full" />
      </div>
      <div className="flex-1 px-4 overflow-y-auto">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex items-center gap-3 py-4 border-t border-b border-border">
            <div className="w-7 h-7 rounded-full border-2 border-primary shrink-0" />
            <div className="w-7 h-7 rounded-full bg-muted shrink-0" />
            <div className="flex-1">
              <Skeleton className="h-5 w-28" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Mirrors the Edit Set and Add Set routes (the pages under `sets/`). The
 * workout's Edit Set centres its title between two fixed slots (`slots`); the
 * others put it between the Back link and a spacer. Add Set's title is a size
 * larger, as on its pages.
 */
export function SetEditSkeleton({ title, slots = false }: { title: "Edit Set" | "Add Set"; slots?: boolean }) {
  const back = { href: "", label: "Sets" };
  const size = title === "Add Set" ? "text-xl" : "text-lg";
  return (
    <div className="h-[100dvh] bg-background flex flex-col pb-nav-safe overflow-hidden">
      {slots ? (
        <div className="flex items-center px-4 pt-6 pb-4">
          <div className="w-16 shrink-0">
            <BackPlaceholder back={back} />
          </div>
          <div className={`flex-1 text-center ${size} font-bold`}>{title}</div>
          <div className="w-16 shrink-0" />
        </div>
      ) : (
        <div className="flex items-center justify-between px-4 pt-6 pb-4">
          <BackPlaceholder back={back} />
          <div className={`${size} font-bold`}>{title}</div>
          <div className="w-16" />
        </div>
      )}
      <div className="px-4 pb-6 flex justify-center">
        <div className="inline-flex items-center gap-2">
          <span className="text-sm text-muted-foreground">SET</span>
          <div className="w-8 h-8 rounded-full bg-muted" />
          {title === "Edit Set" && <Skeleton className="h-4 w-10" />}
        </div>
      </div>
      <div className="flex-1 px-4 space-y-4">
        <Skeleton className="h-20 w-full rounded-2xl" />
        <Skeleton className="h-20 w-full rounded-2xl" />
        <Skeleton className="h-24 w-full rounded-2xl" />
      </div>
      <div className="px-4 pb-4">
        <Skeleton className="h-12 w-full rounded-xl" />
      </div>
    </div>
  );
}

/** Mirrors WorkoutAddExerciseClient: Back to the workout, big title, search, list. */
export function ExercisePickerSkeleton() {
  return (
    <div className="h-[100dvh] bg-background flex flex-col overflow-hidden">
      <div className="flex items-center px-4 pt-6 pb-2 shrink-0">
        <BackPlaceholder back={{ href: "", label: "Workout" }} />
      </div>
      <div className="px-4 pb-4 shrink-0">
        <h1 className="text-3xl font-bold tracking-tight">Add Exercise</h1>
      </div>
      <div className="px-4 pb-3 shrink-0">
        <Skeleton className="h-12 w-full rounded-xl" />
      </div>
      <div className="flex-1 overflow-y-auto px-4 space-y-1">
        {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => (
          <div key={i} className="flex items-center justify-between px-4 py-3 rounded-xl bg-card min-h-[44px]">
            <Skeleton className="h-4 w-36" />
            <Skeleton className="h-3 w-14" />
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Mirrors ExercisesClient's menu (the exercise library, and a program's Add
 * exercise): Back, title with the add button, search, the category list.
 * `back` is the library's own Back (More); a program's picker says "Back".
 */
export function ExerciseMenuSkeleton({ back }: { back: BackTarget | "Back" }) {
  return (
    // A program's picker covers the tab bar (ProgramAddExerciseWrapper).
    <div className={`${back === "Back" ? "fixed inset-0 z-50" : "h-[100dvh]"} bg-background overflow-hidden flex flex-col`}>
      <div className="shrink-0 flex items-center justify-between px-4 pt-6 pb-2 min-h-[56px]">
        <span className="flex items-center gap-0.5 min-h-[44px] text-primary -ml-1">
          <ChevronLeftIcon className="w-5 h-5" />
          <span className="text-base">{back === "Back" ? "Back" : <BackLabel fallback={back} />}</span>
        </span>
      </div>
      <div className="flex-1 overflow-hidden px-4">
        <div className="flex items-center justify-between mb-3">
          <h1 className="text-3xl font-bold tracking-tight">Exercises</h1>
          <div className="w-10 h-10 rounded-full border border-border" />
        </div>
        <Skeleton className="h-11 w-full rounded-xl" />
        <div className="bg-card rounded-2xl overflow-hidden mt-3">
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <div key={i} className="flex items-center gap-2.5 px-4 py-2.5 min-h-[44px] border-b border-border/50 last:border-0">
              <div className="w-8 h-8 rounded-xl bg-primary/15 shrink-0" />
              <Skeleton className="h-4 w-28" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Generic "header + card list" skeleton for the simpler /more subroutes. */
export function ListPageSkeleton({
  title,
  rows = 5,
  back,
}: {
  title: React.ReactNode;
  rows?: number;
  /** The page's Back fallback, as in BackEditHeader; null for a page with no Back. */
  back: BackTarget | null;
}) {
  return (
    <div className="h-[100dvh] bg-background flex flex-col overflow-hidden">
      <div className="px-4 pt-6 pb-2 shrink-0">
        {back ? <BackPlaceholder back={back} /> : <span className="flex min-h-[44px]" />}
      </div>
      <div className="px-4 pt-2 pb-4 shrink-0">
        <h1 className="text-3xl font-bold tracking-tight">{title}</h1>
      </div>
      <div className="flex-1 overflow-y-auto px-4 pb-nav-safe">
        <div className="space-y-3">
          {Array.from({ length: rows }, (_, i) => (
            <div key={i} className="bg-card rounded-2xl p-4 flex items-center gap-3">
              <Skeleton className="w-8 h-8 rounded-full flex-none" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-3 w-40" />
              </div>
              <Skeleton className="h-4 w-16" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Mirrors a Plan form screen (SeasonForm, AddPhaseForm): Cancel, the title centred, form fields. */
export function PlanFormSkeleton({ title }: { title: string }) {
  return (
    <div className={`${HOME_UI} h-[100dvh] overflow-hidden bg-home`}>
      <FormHeader
        title={title}
        left={<span className="inline-flex items-center min-h-11 px-2 text-base text-primary">Cancel</span>}
      />
      <div className="flex flex-col gap-5 px-4 pt-2">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex flex-col gap-2">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-12 w-full rounded-2xl" />
          </div>
        ))}
        <Skeleton className="h-28 w-full rounded-2xl" />
      </div>
    </div>
  );
}

/**
 * Mirrors a Plan sub-page with a display title (Weekly template, Recently
 * deleted): Plan look, Back, the title in the display face, then rows.
 */
export function PlanDisplaySkeleton({ title, back, titleClass, sub = false }: { title: string; back: BackTarget; titleClass: string; sub?: boolean }) {
  return (
    <div className={`${HOME_UI} h-[100dvh] bg-home flex flex-col overflow-hidden`}>
      <header className="flex items-center px-4 pt-4 shrink-0">
        <BackPlaceholder back={back} />
      </header>
      <div className="flex flex-col gap-4 px-4 pt-2">
        <div className="flex flex-col gap-1.5">
          <h1 className={`home-display uppercase ${titleClass}`}>{title}</h1>
          {sub && <Skeleton className="h-4 w-24" />}
        </div>
        <div className="space-y-2">
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <Skeleton key={i} className="h-14 w-full rounded-2xl" />
          ))}
        </div>
      </div>
    </div>
  );
}

/** Mirrors PlanHistoryPage for a cycle or a season: Plan look, display title. */
export function PlanHistorySkeleton({ back }: { back: BackTarget }) {
  return (
    <div className={`${HOME_UI} h-[100dvh] pb-nav-safe bg-home flex flex-col overflow-hidden`}>
      <div className="flex items-center px-4 pb-2 shrink-0 pt-4">
        <BackPlaceholder back={back} />
      </div>
      <div className="px-4 pt-2 pb-4 shrink-0">
        <h1 className="home-display text-[34px] leading-9 uppercase">Change history</h1>
      </div>
      <div className="px-4 space-y-3">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-20 w-full rounded-2xl" />
        ))}
      </div>
    </div>
  );
}
