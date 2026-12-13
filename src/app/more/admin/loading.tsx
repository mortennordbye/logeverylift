import { ListPageSkeleton } from "@/components/ui/PageSkeletons";

export default function AdminLoading() {
  return <ListPageSkeleton title="Admin Tools" rows={6} back={{ href: "/more", label: "More" }} />;
}
