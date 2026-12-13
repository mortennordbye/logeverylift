import { Skeleton } from "@/components/ui/Skeleton";

/** Mirrors MeasureLogClient's first step: a full screen over the tab bar, Cancel, progress, figure, keypad. */
export default function MeasureLogLoading() {
  return (
    <div className="fixed inset-0 z-30 w-full max-w-md mx-auto bg-background flex flex-col overflow-hidden">
      <div className="flex items-center justify-between px-4 pt-4 shrink-0">
        <span className="min-h-[44px] flex items-center text-primary text-sm font-medium">Cancel</span>
        <Skeleton className="h-4 w-28" />
      </div>
      <div className="mx-4 h-1 rounded-full bg-muted shrink-0" />
      <div className="flex-1 min-h-0 px-4 pt-3 pb-4 flex flex-col gap-2">
        <Skeleton className="h-6 w-32" />
        <Skeleton className="h-3 w-48" />
        <Skeleton className="flex-1 w-full rounded-2xl" />
        <Skeleton className="h-11 w-full rounded-xl" />
        <Skeleton className="h-12 w-full rounded-xl" />
      </div>
    </div>
  );
}
