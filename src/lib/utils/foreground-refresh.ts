/**
 * When the app comes back to the foreground, should the page refetch its
 * server data? (ForegroundRefresh, src/components/features/ForegroundRefresh.tsx)
 *
 * The router keeps pages the user saw in the last 5 minutes
 * (`staleTimes.dynamic` in next.config.ts), and Back shows a page as it was.
 * A save in this tab clears that cache (its Server Action revalidates). A
 * change from elsewhere does not: another phone, the coach over MCP, a Garmin
 * import. A return after a minute away refetches, so the user sees those.
 *
 * Never on a live workout page or while the user types: a refetch there gives
 * the page new props mid-set, and the timers and fields must not see that.
 */

/** Away for at least this long before the return refetches. */
export const FOREGROUND_REFRESH_AFTER_MS = 60_000;

/** The workout pages (set list, set editor, ride and run mode) and the guided player. */
const LIVE = /^\/programs\/\d+\/workout(\/|$)|^\/planned\/\d+\/(play|pool)$/;

export function shouldRefreshOnReturn(pathname: string, awayMs: number, typing: boolean): boolean {
  return awayMs >= FOREGROUND_REFRESH_AFTER_MS && !typing && !LIVE.test(pathname);
}
