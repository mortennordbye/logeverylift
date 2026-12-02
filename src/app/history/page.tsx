import { HistoryClient } from "@/components/features/HistoryClient";
import { getCompletedSessions } from "@/lib/actions/workout-sets";
import { workoutGarminStates } from "@/lib/ride-garmin";
import { requireSession } from "@/lib/utils/session";

export default async function HistoryPage() {
  const auth = await requireSession();
  const result = await getCompletedSessions();
  const sessions = result.success ? result.data : [];
  // Each ride or run says whether Garmin matched it, so the state shows long after the sync.
  const garmin = await workoutGarminStates(auth.user.id, sessions.map((s) => s.id));
  return <HistoryClient sessions={sessions} garmin={garmin} />;
}
