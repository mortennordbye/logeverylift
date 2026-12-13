/**
 * Direction logic for the app's page transitions.
 *
 * Extracted from `PageTransition.tsx` so the rules can be unit tested. The
 * component owns the animation; this file owns the decision of whether to
 * animate at all, and which way.
 */

import { isTabRoot } from "@/lib/utils/back-nav";

export type Direction = "forward" | "back" | "none";

/** How a route change was triggered. */
export type NavSource =
  /** An in-app push: a `<Link>` tap or `router.push`. */
  | "push"
  /**
   * A history entry the platform popped: the browser Back button, or the iOS
   * edge-swipe gesture in a standalone PWA.
   */
  | "history"
  /**
   * A Back control of ours (`BackLink`, `useBack`, `useReturnTo`): a
   * `router.back()`, which arrives as `popstate` exactly like a swipe, or a
   * replace with the page's parent when there is nothing to pop. The user
   * pressed one of our controls and expects our back slide.
   */
  | "programmatic-back"
  /** A tab bar tap (`markTabSwitch`). */
  | "tab";

/**
 * Whether to animate this route change, and which way.
 *
 * The rule that matters: **do not animate a navigation the platform is already
 * animating.** In a standalone PWA on iOS, an edge swipe runs the system's own
 * interactive back transition, following the finger and taking a snapshot of
 * the previous page with it. Running our slide as well means the screen moves
 * twice for one gesture — the platform's, then ours — which reads as a broken
 * or stuttering animation. It cannot be fixed by tuning our curve, and the
 * system gesture cannot be cancelled from JavaScript, so the only correct move
 * is to stand down and let it own the motion.
 *
 * `programmatic-back` is the exception. `router.back()` also surfaces as a
 * `popstate`, so it is indistinguishable from a swipe at the event level, but
 * no system gesture ran and standing down would leave those transitions dead.
 * Call sites mark their intent (see `nav-intent.ts`) so they keep animating.
 */
export function resolveDirection(
  from: string,
  to: string,
  source: NavSource,
): Direction {
  if (from === to) return "none";
  if (source === "history" || source === "tab") return "none";
  // Our Back is a step back wherever it lands: a page as deep as this one
  // (History to a friend's page) or a tab root (History to the home).
  if (source === "programmatic-back") return "back";
  // Any other way to a tab page is a tab switch, which native tab bars do not
  // slide: the tab bar from deep in a workout, or Finish to the home.
  if (isTabRoot(to)) return "none";
  // Opening a page is a step forward, whatever its depth: the exercise page
  // from a set list is higher in the URL tree but still a new screen.
  return "forward";
}
