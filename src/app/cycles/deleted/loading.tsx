import { PlanDisplaySkeleton } from "@/components/ui/PageSkeletons";

export default function RecentlyDeletedLoading() {
  return <PlanDisplaySkeleton title="Recently deleted" titleClass="text-[40px]" back={{ href: "/cycles", label: "Plan" }} />;
}
