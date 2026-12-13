import { ListPageSkeleton } from "@/components/ui/PageSkeletons";

export default function AdminFeedbackLoading() {
  return <ListPageSkeleton title="Feedback" rows={4} back={{ href: "/more/admin", label: "Admin" }} />;
}
