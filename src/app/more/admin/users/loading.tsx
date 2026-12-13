import { ListPageSkeleton } from "@/components/ui/PageSkeletons";

export default function AdminUsersLoading() {
  return <ListPageSkeleton title="Users" rows={6} back={{ href: "/more/admin", label: "Admin" }} />;
}
