/**
 * Pushes for what friends do: a reaction to a workout, a nudge, a friend
 * request (docs/plans/web-push-and-reminders.md, 3a). One switch in Settings,
 * the kind `friends`.
 */

import { db } from "@/db";
import { programs, users, workoutSessions } from "@/db/schema";
import { notify } from "@/lib/push";
import { checkRateLimit } from "@/lib/rate-limit";
import type { PushPayload } from "@/lib/utils/ride-pushes";
import { eq } from "drizzle-orm";

export type FriendEvent = { kind: "reaction"; fromId: string; sessionId: number; emoji: string } | { kind: "nudge"; fromId: string } | { kind: "request"; fromId: string };

const DAY_S = 24 * 60 * 60;
const URL = "/more/friends";

async function payloadFor(event: FriendEvent): Promise<PushPayload | null> {
  // A request comes from anyone, and a name is free text: never on a lock screen before the user has accepted them.
  if (event.kind === "request") return { title: "New friend request", body: "Open Friends to answer it", tag: "friend-request", url: URL };
  const [from] = await db.select({ name: users.name }).from(users).where(eq(users.id, event.fromId));
  if (!from) return null;
  if (event.kind === "nudge") return { title: `${from.name} nudged you`, body: "Time for a workout", tag: "friend-nudge", url: URL };
  const [workout] = await db
    .select({ name: programs.name })
    .from(workoutSessions)
    // plan-read: includes deleted (the workout keeps the name of a deleted program)
    .leftJoin(programs, eq(programs.id, workoutSessions.programId))
    .where(eq(workoutSessions.id, event.sessionId));
  // One tag per workout: a second reaction takes the first one's place.
  return { title: `${from.name} reacted ${event.emoji}`, body: workout?.name ?? "Your workout", tag: `reaction-${event.sessionId}`, url: URL };
}

/** Sends one friend event to every device of `userId`, unless they turned the kind off. */
export async function sendFriendPush(userId: string, event: FriendEvent): Promise<void> {
  const payload = await payloadFor(event);
  if (payload) await notify(userId, "friends", payload, { ttl: DAY_S, urgency: "normal", log: "friendPush" });
}

/**
 * Tells `userId` about a friend event without making the action wait. The same
 * event again within a day (a reaction taken away and put back, a request
 * withdrawn and sent again) sends nothing.
 */
export function pushFriendEvent(userId: string, event: FriendEvent): void {
  const what = event.kind === "reaction" ? `${event.sessionId}:${event.emoji}` : "";
  if (checkRateLimit(`friend-push:${event.kind}:${event.fromId}:${userId}:${what}`, { windowMs: DAY_S * 1000, max: 1 })) return;
  void sendFriendPush(userId, event).catch((e) => console.error("[friendPush] failed", e instanceof Error ? e.name : "unknown"));
}
