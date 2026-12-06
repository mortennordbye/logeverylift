/**
 * The evening check-in: at 20:00 in the user's time zone, one push a day
 * that asks "Did you train today?" when a workout of a weekday cycle is
 * planned for today and is not logged, missed or skipped. The push opens
 * Home with `?checkin=<id>`, where the user answers Yes or No and why
 * (src/components/features/CheckinSheet.tsx). The answer is the session's
 * `missed_reason`, which the coach reads at its 23:00 check.
 *
 * Server-only. `checkinTick` runs every 5 minutes from src/instrumentation.ts
 * while push is on. The unique key of `notification_sends` claims the day, so
 * two pods never send it twice.
 */

import { db } from "@/db";
import { notificationSends, plannedSessions, pushSubscriptions, workoutSessions } from "@/db/schema";
import { notificationPrefsFor, notify, pushKeys } from "@/lib/push";
import { sessionCompliance } from "@/lib/session-compliance";
import { getUserSettings } from "@/lib/user-settings";
import { checkinPayload } from "@/lib/utils/checkin";
import { addDaysStr } from "@/lib/utils/planned-sessions";
import { instantInZone, localDateStr } from "@/lib/utils/user-date";
import { and, eq, gte, isNull, lt } from "drizzle-orm";

/** The hour, in the user's time zone, of the check-in. */
export const CHECKIN_HOUR = 20;
export const CHECKIN_TICK_MS = 5 * 60 * 1000;
/** A send row is deleted after this many days (docs/privacy/data-inventory.md). */
export const CHECKIN_KEEP_DAYS = 30;

/**
 * The sessions of a day (`all`) and those the check-in asks about (`open`):
 * planned, with a program, no workout logged and no answer.
 */
export async function sessionsForCheckin(userId: string, day: string) {
  const all = await sessionCompliance(userId, day, day);
  return { all, open: all.filter((s) => s.state === "planned" && s.status === "planned" && s.programId !== null) };
}

export async function openSessionsToday(userId: string, day: string) {
  return (await sessionsForCheckin(userId, day)).open;
}

/** A workout started this long ago and still open counts as running; an older one was left open by mistake. */
export const RUNNING_WORKOUT_MS = 3 * 60 * 60 * 1000;

/** Send today's check-in to each user with a device, once, at or after 20:00. Never throws. */
export async function sendCheckins(now: Date = new Date()): Promise<{ sent: number }> {
  const result = { sent: 0 };
  if (!pushKeys()) return result;
  const users = await db.selectDistinct({ id: pushSubscriptions.userId }).from(pushSubscriptions);
  for (const { id: userId } of users) {
    // One user's bad data must not stop the others.
    try {
      const { timeZone } = await getUserSettings(userId);
      const day = localDateStr(now, timeZone);
      if (now < instantInZone(day, CHECKIN_HOUR, 0, timeZone)) continue;
      const [sent] = await db
        .select({ id: notificationSends.id })
        .from(notificationSends)
        .where(and(eq(notificationSends.userId, userId), eq(notificationSends.kind, "checkin"), eq(notificationSends.day, day)));
      if (sent) continue;
      if (!(await notificationPrefsFor(userId)).checkin) continue;
      // A cheap look first: most evenings have nothing planned and open.
      const [planned] = await db
        .select({ id: plannedSessions.id })
        .from(plannedSessions)
        .where(and(eq(plannedSessions.userId, userId), eq(plannedSessions.date, day), eq(plannedSessions.status, "planned"), isNull(plannedSessions.deletedAt)))
        .limit(1);
      if (!planned) continue;
      // A workout in progress: the user is training now.
      const [running] = await db
        .select({ id: workoutSessions.id })
        .from(workoutSessions)
        .where(
          and(
            eq(workoutSessions.userId, userId),
            eq(workoutSessions.date, day),
            eq(workoutSessions.isCompleted, false),
            gte(workoutSessions.startTime, new Date(now.getTime() - RUNNING_WORKOUT_MS)),
          ),
        )
        .limit(1);
      if (running) continue;
      const payload = checkinPayload((await openSessionsToday(userId, day)).map((s) => ({ id: s.id, name: s.label ?? s.programName })));
      if (!payload) continue;
      const [claimed] = await db.insert(notificationSends).values({ userId, kind: "checkin", day }).onConflictDoNothing().returning({ id: notificationSends.id });
      if (!claimed) continue;
      // Worth nothing after midnight: the question is about today.
      const ttl = Math.max(60, Math.round((instantInZone(addDaysStr(day, 1), 0, 0, timeZone).getTime() - now.getTime()) / 1000));
      try {
        const r = await notify(userId, "checkin", payload, { ttl, urgency: "normal", log: "checkin" }, now.getTime());
        result.sent += r.sent;
      } catch (e) {
        // Let the next tick try again.
        await db.delete(notificationSends).where(eq(notificationSends.id, claimed.id));
        throw e;
      }
    } catch (e) {
      console.error("[checkin] user failed", { userId, error: e instanceof Error ? e.message : "unknown" });
    }
  }
  return result;
}

/** Delete send rows older than CHECKIN_KEEP_DAYS. */
export async function purgeOldSends(now: Date = new Date()): Promise<void> {
  await db.delete(notificationSends).where(lt(notificationSends.sentAt, new Date(now.getTime() - CHECKIN_KEEP_DAYS * 24 * 60 * 60 * 1000)));
}

/** One run of the loop. Never throws. */
export async function checkinTick(now: Date = new Date()): Promise<void> {
  try {
    await sendCheckins(now);
    await purgeOldSends(now);
  } catch (e) {
    console.error("[checkin] tick failed", e instanceof Error ? e.message : "unknown");
  }
}
