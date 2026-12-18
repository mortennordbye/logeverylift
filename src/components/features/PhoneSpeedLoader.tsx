import { PhoneSpeedLazy } from "@/components/features/PhoneSpeedLazy";
import { getOptionalSession } from "@/lib/utils/session";

/**
 * Phone speed numbers for admin accounts only (plan option A). Decided on the
 * server, so other users get no phone speed code and send nothing. An admin
 * viewing the app as the demo account counts as the demo account.
 */
export async function PhoneSpeedLoader() {
  const session = await getOptionalSession();
  if (session?.user.role !== "admin") return null;
  return <PhoneSpeedLazy />;
}
