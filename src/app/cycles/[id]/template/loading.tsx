import { PlanDisplaySkeleton } from "@/components/ui/PageSkeletons";

export default function CycleTemplateLoading() {
  return <PlanDisplaySkeleton title="Weekly template" titleClass="text-[34px] leading-9 break-words" sub back={{ href: "", label: "Cycle" }} />;
}
