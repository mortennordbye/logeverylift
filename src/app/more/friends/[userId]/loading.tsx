import { BackPlaceholder } from "@/components/ui/PageSkeletons";
import { Skeleton } from "@/components/ui/Skeleton";

/** Mirrors a friend's profile: Back, avatar, name, badges, recent workouts. */
export default function FriendProfileLoading() {
  return (
    <div className="h-[100dvh] pb-nav-safe bg-background flex flex-col overflow-hidden">
      <div className="flex items-center px-4 pt-6 pb-2 shrink-0">
        <BackPlaceholder back={{ href: "/more/friends", label: "Friends" }} />
      </div>
      <div className="flex flex-col items-center gap-4 py-8 px-4">
        <div className="w-24 h-24 rounded-full bg-muted" />
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-8 w-44 rounded-full" />
      </div>
      <div className="px-4 space-y-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-16 w-full rounded-2xl" />
        ))}
      </div>
    </div>
  );
}
