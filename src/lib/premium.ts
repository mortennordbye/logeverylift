/**
 * Premium: the add-ons that fill fields the user can also type, such as
 * Garmin (docs/plans/account-profile.md, 6). For now Premium is the admin role.
 */

import { getUserRow } from "@/lib/user-settings";

export function isPremium(role: string | null | undefined): boolean {
  return role === "admin";
}

/** For callers with only a user id. The role comes from the user row read once per request. */
export async function premiumFor(userId: string): Promise<boolean> {
  return isPremium((await getUserRow(userId))?.role);
}
