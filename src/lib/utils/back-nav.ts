/**
 * Where a Back control goes, and what it says. Pure, so the rules can be unit
 * tested; `BackLink` (src/components/ui/BackLink.tsx) owns the navigation.
 *
 * Back goes to the page the user came from when that page is in the app: a
 * real history pop, the same as the iOS edge swipe, which keeps the previous
 * page's URL and state. Otherwise (cold start, reload after a full load, the
 * login redirect, a form left behind, a workout page opened from outside the
 * workout) it links to the page's parent. See
 * docs/plans/back-navigation.md.
 */

export type BackTarget = { href: string; label: string };

export type BackDecision =
  | { kind: "pop"; label: string }
  | { kind: "link"; href: string; label: string };

/** Route patterns and the name Back shows for them. `*` is one path segment. */
const LABELS: [string, string][] = [
  ["/", "Home"],
  ["/more", "More"],
  ["/history", "History"],
  ["/history/*", "Session"],
  ["/exercises", "Exercises"],
  ["/exercises/*", "Exercise"],
  ["/week", "Week"],
  ["/planned/*", "Session"],
  ["/planned/*/results", "Results"],
  ["/cycles", "Plan"],
  ["/cycles/deleted", "Recently deleted"],
  ["/cycles/*", "Cycle"],
  ["/seasons", "Plan"],
  ["/seasons/*", "Season"],
  ["/races/*/plan", "Race plan"],
  ["/programs", "Programs"],
  ["/programs/*", "Program"],
  ["/programs/*/workout", "Workout"],
  ["/programs/*/workout/exercises/*", "Sets"],
  ["/programs/*/exercises/*", "Sets"],
  ["/settings", "Settings"],
  ["/more/metrics", "Progress"],
  ["/more/calendar", "Calendar"],
  ["/more/friends", "Friends"],
  // Exact routes first: they also match the pattern below them.
  ["/more/friends/search", "Add friends"],
  ["/more/friends/shared-programs", "Shared programs"],
  ["/more/friends/*", "Profile"],
  ["/more/friends/*/sessions/*", "Workout"],
  ["/more/garmin", "Garmin"],
  ["/more/garmin/activity/*", "Activity"],
  ["/more/garmin/race", "Race"],
  ["/more/account", "Account"],
  ["/more/account/gym", "Your gym"],
  ["/more/account/profile", "Profile"],
  ["/more/account/goals-and-training", "Goals and training"],
  ["/more/account/body-and-health", "Body and health"],
  ["/more/account/training-numbers", "Training numbers"],
  ["/more/account/privacy-and-security", "Privacy and security"],
  ["/more/account/your-data", "Your data"],
  ["/more/gyms", "Gym map"],
  ["/more/assistants", "Connection"],
  ["/more/admin", "Admin"],
  ["/more/nutrition", "Nutrition"],
  ["/more/feedback", "Feedback"],
  ["/more/coach-memory", "Memory"],
  ["/more/ai-setup", "Your plan"],
  ["/more/ai-coach", "AI coach"],
  ["/more/ai-coach/connect", "Connect an assistant"],
  ["/more/ai-coach/own-chat", "Your own AI chat"],
  ["/more/install", "Add to iPhone"],
  ["/more/assistants/changes", "Changes"],
  ["/more/admin/*", "Admin"],
  ["/cycles/*/history", "Change history"],
  ["/programs/*/history", "Change history"],
  ["/seasons/*/history", "Change history"],
  ["/planned/*/pool", "Pool view"],
  ["/privacy", "Privacy"],
  ["/terms", "Terms"],
  ["/new-workout", "New workout"],
];

/** Routes Back never returns to: sign-in and one-off screens. */
const NEVER = ["/login", "/signup", "/welcome", "/consent", "/oauth"];

/** Last segments of form and player screens: done once, not gone back into. */
const FORM_ENDINGS = new Set(["new", "edit", "finish", "add-exercise", "play"]);

function pathOf(url: string): string {
  const path = url.split(/[?#]/)[0];
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

function withoutHash(url: string): string {
  const u = url.split("#")[0];
  const [path, query] = u.split("?");
  const p = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
  return query ? `${p}?${query}` : p;
}

function segments(path: string): string[] {
  return path.split("/").filter(Boolean);
}

/** The name Back shows for `url`, or null for a route without one. */
export function backLabelFor(url: string): string | null {
  const parts = segments(pathOf(url));
  for (const [pattern, label] of LABELS) {
    const want = segments(pattern);
    if (want.length === parts.length && want.every((w, i) => w === "*" || w === parts[i])) return label;
  }
  return null;
}

function isAppPath(url: string): boolean {
  return url.startsWith("/") && !url.startsWith("//");
}

function isForm(path: string): boolean {
  const parts = segments(path);
  if (FORM_ENDINGS.has(parts[parts.length - 1])) return true;
  // The triathlon plan form: it ends in a name, not "new".
  if (path === "/cycles/triathlon") return true;
  // The set editor: .../sets/new and .../sets/<id>.
  return parts[parts.length - 2] === "sets";
}

/** The workout a path belongs to (`/programs/<id>/workout`), or null outside one. */
function workoutOf(path: string): string | null {
  return /^\/programs\/[^/]+\/workout(?=\/|$)/.exec(path)?.[0] ?? null;
}

/**
 * @param prev    the app URL the current entry was pushed from (nav-history.ts), or null
 * @param current the current path
 * @param fallback the page's parent, used when there is nothing to go back to
 */
export function resolveBack(prev: string | null, current: string, fallback: BackTarget): BackDecision {
  const toFallback: BackDecision = { kind: "link", href: fallback.href, label: fallback.label };
  if (!prev || !isAppPath(prev)) return toFallback;
  const prevPath = pathOf(prev);
  if (NEVER.some((p) => prevPath === p || prevPath.startsWith(`${p}/`))) return toFallback;
  if (isForm(prevPath)) return toFallback;
  const currentPath = pathOf(current);
  if (prevPath === currentPath) return toFallback;
  // The Workout tab opens a page inside the workout from anywhere. A pop would
  // leave the workout, and the tab would open the same page again: a loop.
  const workout = workoutOf(currentPath);
  if (workout && currentPath !== workout && workoutOf(prevPath) !== workout) return toFallback;
  // The fallback's label names its exact URL: the Garmin activities tab, not
  // whichever Garmin tab the user was on.
  if (withoutHash(prev) === withoutHash(fallback.href)) return { kind: "pop", label: fallback.label };
  return { kind: "pop", label: backLabelFor(prev) ?? "Back" };
}

/**
 * After a save or a delete, whether returning to `target` should pop history
 * (the page before is the target) rather than replace this entry with it.
 * Replacing then would leave the target twice in a row, and Back or the edge
 * swipe would land on the stale copy.
 */
export function returnsByPop(prev: string | null, target: string): boolean {
  return !!prev && isAppPath(prev) && pathOf(prev) === pathOf(target);
}

export type LeavePlan =
  /** history.go(-steps): lands on the page before the deleted ones. */
  | { kind: "pop"; steps: number }
  /** history.go(-steps) to the oldest deleted page, then replace it with the target. */
  | { kind: "popThenReplace"; steps: number }
  | { kind: "replace" };

/**
 * How to leave a record that was just deleted, so no page of it stays in
 * history. `prevs` are the entries before this one, newest first
 * (nav-history.ts); `deleted` are the record's page paths (each also covers
 * the pages under it, such as `/edit`).
 *
 * The entries just before this one that belong to the record are skipped. If
 * an app page is behind them, pop to it, as Back would. If there is none (a
 * cold start on the record), pop to the oldest of the record's pages and
 * replace it with `target`. With no deleted page behind, it is a plain return
 * (`returnsByPop`).
 */
export function planLeave(prevs: string[], target: string, deleted: string[]): LeavePlan {
  const isDeleted = (url: string) => {
    const path = pathOf(url);
    return deleted.some((d) => path === d || path.startsWith(`${d}/`));
  };
  let k = 0;
  while (k < prevs.length && isAppPath(prevs[k]) && isDeleted(prevs[k])) k++;
  if (k === 0) return returnsByPop(prevs[0] ?? null, target) ? { kind: "pop", steps: 1 } : { kind: "replace" };
  const behind = prevs[k];
  if (behind && isAppPath(behind) && !NEVER.some((p) => pathOf(behind) === p || pathOf(behind).startsWith(`${p}/`))) {
    return { kind: "pop", steps: k + 1 };
  }
  return { kind: "popThenReplace", steps: k };
}

/** The tab pages of the bottom nav: they have no Back control. */
const TAB_ROOTS = new Set(["/", "/cycles", "/programs", "/more"]);

/** Whether `url` is a tab page: a push to one cannot loop, and it does not slide. */
export function isTabRoot(url: string): boolean {
  return TAB_ROOTS.has(pathOf(url));
}

/**
 * Whether a push from `from` to `to` makes Back loop: `to` is the same page,
 * or a page above it (by path) that has a Back control. The new entry then
 * names `from` as the page before it, so its Back returns there, and `from`'s
 * own Back leads up to `to` again. Leave for a page above with `BackLink`,
 * `useReturnTo` or `router.replace`, and refresh the same page in place.
 * The e2e fixture `failOnLoopPush` fails a spec on such a push.
 */
export function isLoopPush(from: string, to: string): boolean {
  if (!isAppPath(from) || !isAppPath(to)) return false;
  // Sign-in and welcome pages have no Back control (a language switch there is a push).
  if (NEVER.some((p) => pathOf(from) === p || pathOf(from).startsWith(`${p}/`))) return false;
  const fromParts = segments(pathOf(from));
  const toParts = segments(pathOf(to));
  if (isTabRoot(to)) return false;
  return toParts.length <= fromParts.length && toParts.every((p, i) => p === fromParts[i]);
}
