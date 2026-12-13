import { AccountSectionTitle } from "@/components/features/account/SectionTitle";
import { ListPageSkeleton } from "@/components/ui/PageSkeletons";

export default function AccountSubPageLoading() {
  return <ListPageSkeleton title={<AccountSectionTitle />} rows={5} back={{ href: "/more/account", label: "Account" }} />;
}
