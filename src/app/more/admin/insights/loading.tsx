import { ListPageSkeleton } from "@/components/ui/PageSkeletons";

export default function AdminInsightsLoading() {
  return <ListPageSkeleton title="Insights" rows={4} back={{ href: "/more/admin", label: "Admin" }} />;
}
