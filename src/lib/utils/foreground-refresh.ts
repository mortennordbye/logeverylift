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
 * Only on overview pages that hold no form. A refetch gives the page new
 * props, and a form that copies its props into state (the step results form,
 * the set editor) would lose what the user typed; a workout page's timers
 * must not see new props mid-set either. Not offline: a refetch that fails
 * becomes a full browser navigation, which offline shows the browser's error
 * page in place of the page the user had.
 */

/** Away for at least this long before the return refetches. */
export const FOREGROUND_REFRESH_AFTER_MS = 60_000;

/** Home, the week, the program and cycle lists, history and Progress. */
const OVERVIEW = /^\/(week|programs|history|cycles|more\/metrics)?$/;

/**
 * Refetched after any time away: a tap on a friend push only brings the app to
 * the front when this page is open (public/push-sw.js), and must show the news.
 */
const FRIENDS = "/more/friends";

export function shouldRefreshOnReturn(pathname: string, awayMs: number, typing: boolean, online: boolean): boolean {
  if (typing || !online) return false;
  return pathname === FRIENDS || (awayMs >= FOREGROUND_REFRESH_AFTER_MS && OVERVIEW.test(pathname));
}
