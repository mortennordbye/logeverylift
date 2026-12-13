import { ListPageSkeleton } from "@/components/ui/PageSkeletons";

export default function FriendSearchLoading() {
  return <ListPageSkeleton title="Add Friends" rows={0} back={{ href: "/more/friends", label: "Friends" }} />;
}
