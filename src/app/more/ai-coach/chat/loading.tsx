import { ListPageSkeleton } from "@/components/ui/PageSkeletons";

export default function CoachChatLoading() {
  return <ListPageSkeleton title="Coach" rows={0} back={{ href: "/more/ai-coach", label: "AI coach" }} />;
}
