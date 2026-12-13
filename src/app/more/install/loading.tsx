import { ListPageSkeleton } from "@/components/ui/PageSkeletons";

export default function InstallLoading() {
  return <ListPageSkeleton title="Add to iPhone" rows={5} back={{ href: "/settings", label: "Settings" }} />;
}
