/**
 * Settings Page
 *
 * App settings including theme preferences and other configurations.
 */

import { SettingsClient } from "@/components/features/SettingsClient";
import { db } from "@/db";
import { garminConnections, users } from "@/db/schema";
import { requireSession } from "@/lib/utils/session";
import { eq } from "drizzle-orm";
import { garminAllowed } from "@/lib/garmin/access";
import { garminProfile } from "@/lib/garmin/sync-from-garmin";
import { fieldSyncLines } from "@/lib/utils/garmin-profile";
import { coachAllowed } from "@/lib/coach/access";
import { notificationPrefsFor, pushPublicKey } from "@/lib/push";
import type { NotificationKind } from "@/db/schema/push";

export default async function SettingsPage() {
  const auth = await requireSession();
  const [pref] = await db
    .select({
      missedWorkoutsEnabled: users.missedWorkoutsEnabled,
      timeZone: users.timeZone,
      distanceUnit: users.distanceUnit,
      swimUnit: users.swimUnit,
      enduranceEnabled: users.enduranceEnabled,
      fieldSources: users.fieldSources,
    })
    .from(users)
    .where(eq(users.id, auth.user.id));
  const garminOn = garminAllowed(auth.user.role);
  const [garminConn] = garminOn
    ? await db
        .select({ lastSyncedAt: garminConnections.lastSyncedAt })
        .from(garminConnections)
        .where(eq(garminConnections.userId, auth.user.id))
    : [];
  const sync = garminOn
    ? fieldSyncLines(await garminProfile(auth.user.id), {
        sources: pref?.fieldSources ?? {},
        availability: null,
        timeZone: pref?.timeZone ?? null,
        units: { distance: pref?.distanceUnit ?? "km", swim: pref?.swimUnit ?? "m" },
      })
    : {};

  // Bike and run steps need the endurance add-on; Coach needs the coach.
  const kinds: NotificationKind[] = ["checkin", "rest", "friends"];
  if (pref?.enduranceEnabled) kinds.push("steps");
  if (coachAllowed(auth.user.role)) kinds.push("coach");

  return (
    <SettingsClient
      missedWorkoutsEnabled={pref?.missedWorkoutsEnabled ?? true}
      notifications={{ publicKey: pushPublicKey(), prefs: await notificationPrefsFor(auth.user.id), kinds }}
      unitsAndTime={{
        timeZone: pref?.timeZone ?? null,
        distanceUnit: pref?.distanceUnit ?? "km",
        swimUnit: pref?.swimUnit ?? "m",
        enduranceEnabled: pref?.enduranceEnabled ?? false,
        sync: { timeZone: sync.timeZone, units: sync.units },
      }}
      garmin={
        garminOn
          ? { connected: Boolean(garminConn), lastSyncedAt: garminConn?.lastSyncedAt?.toISOString() ?? null }
          : null
      }
    />
  );
}
