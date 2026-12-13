import { BackPlaceholder } from "@/components/ui/PageSkeletons";
import { Skeleton } from "@/components/ui/Skeleton";

/** Mirrors a friend's workout: Back, date title, program line, the sets. */
export default function FriendSessionLoading() {
  return (
    <div className="h-[100dvh] bg-background flex flex-col overflow-hidden">
      <div className="flex items-center px-4 pt-6 pb-2 shrink-0">
        <BackPlaceholder back={{ href: "", label: "Friend" }} />
      </div>
      <div className="flex-1 px-4 pb-nav-safe space-y-2">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-4 w-32" />
        <div className="mt-6 space-y-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} className="h-8 w-full" />
          ))}
        </div>
      </div>
    </div>
  );
}
