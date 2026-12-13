import { ListPageSkeleton } from "@/components/ui/PageSkeletons";

export default function AdminTokensLoading() {
  return <ListPageSkeleton title="Invite Tokens" rows={4} back={{ href: "/more/admin", label: "Admin" }} />;
}
