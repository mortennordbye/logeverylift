/**
 * Who gets the adaptive coach (docs/plans/adaptive-coach.md). It sends the
 * user's training to Anthropic and is paid from the owner's own API credit,
 * so it is on only where ANTHROPIC_API_KEY is set, and only for admins.
 */

import { env } from "@/lib/env";
import { isPremium, premiumFor } from "@/lib/premium";

export function coachAllowed(role: string | null | undefined): boolean {
  return Boolean(env.ANTHROPIC_API_KEY) && isPremium(role);
}

/** For callers with only a user id (the background jobs). */
export async function coachAllowedFor(userId: string): Promise<boolean> {
  return Boolean(env.ANTHROPIC_API_KEY) && (await premiumFor(userId));
}
