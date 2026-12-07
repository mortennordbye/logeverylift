import { CoachChatClient } from "@/components/features/CoachChatClient";
import { coachAllowed } from "@/lib/coach/access";
import { requireSession } from "@/lib/utils/session";
import { redirect } from "next/navigation";

/**
 * The coach chat (docs/plans/coach-chat-and-swap.md, B3). Admin accounts with
 * the coach on. The page holds no conversation: the client reads it by POST.
 * `?session=<id>` opens a new chat about that planned session.
 */
export default async function CoachChatPage({ searchParams }: { searchParams: Promise<{ session?: string }> }) {
  const auth = await requireSession();
  if (!coachAllowed(auth.user.role)) redirect("/more/ai-coach");
  const raw = Number((await searchParams).session);
  const sessionId = Number.isInteger(raw) && raw > 0 ? raw : null;
  return (
    <div className="h-[100dvh] bg-background flex flex-col overflow-hidden">
      <CoachChatClient key={sessionId ?? "latest"} sessionId={sessionId} />
    </div>
  );
}
