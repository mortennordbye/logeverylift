import type { FriendsNewsItem } from "@/types/workout";

const KEY = "friendsNewsShown";

/**
 * The line to show for what friends did since the last one, or null. Each item
 * is told once on this phone: the newest time told is kept in localStorage,
 * and sign-out clears it (`clearLocalUserData`).
 */
export function takeFriendsNews(items: FriendsNewsItem[]): string | null {
  try {
    const shown = localStorage.getItem(KEY) ?? "";
    const fresh = items.filter((i) => i.at > shown);
    if (fresh.length === 0) return null;
    localStorage.setItem(KEY, fresh[0].at);
    return fresh.length === 1 ? fresh[0].text : `${fresh.length} new from friends`;
  } catch {
    // Storage blocked: the same line would come back at every check.
    return null;
  }
}

// The count the tab bar read last. More is kept by the router from before a
// reaction came, so its row reads this and not only the count it was rendered with.
let live: number | null = null;
const listeners = new Set<() => void>();

export function setLiveFriendsBadge(count: number | null): void {
  live = count;
  for (const l of listeners) l();
}

export const liveFriendsBadge = () => live;

export function subscribeFriendsBadge(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
