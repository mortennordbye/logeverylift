import { BackPlaceholder } from "@/components/ui/PageSkeletons";

export default function NewWorkoutLoading() {
  return (
    <div className="h-[100dvh] pb-nav-safe bg-background flex flex-col overflow-hidden">
      <div className="flex items-center justify-between px-4 pt-6 pb-2 shrink-0">
        <BackPlaceholder back={{ href: "/", label: "Home" }} />
        <span className="w-16" />
      </div>
      <div className="px-4 pt-2 pb-6 shrink-0">
        <h1 className="text-3xl font-bold tracking-tight">New Workout</h1>
      </div>
    </div>
  );
}
