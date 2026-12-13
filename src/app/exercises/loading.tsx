import { ExerciseMenuSkeleton } from "@/components/ui/PageSkeletons";

export default function ExercisesLoading() {
  return <ExerciseMenuSkeleton back={{ href: "/more", label: "More" }} />;
}
