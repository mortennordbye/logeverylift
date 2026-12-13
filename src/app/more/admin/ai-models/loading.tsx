import { ListPageSkeleton } from "@/components/ui/PageSkeletons";

export default function AdminAiModelsLoading() {
  return <ListPageSkeleton title="AI Models" rows={5} back={{ href: "/more/admin", label: "Admin" }} />;
}
