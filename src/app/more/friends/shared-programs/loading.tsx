import { ListPageSkeleton } from "@/components/ui/PageSkeletons";

export default function SharedProgramsLoading() {
  return <ListPageSkeleton title="Shared Programs" rows={3} back={{ href: "/more/friends", label: "Friends" }} />;
}
