/**
 * Marks a navigation that our own UI initiated, so the page slide can follow
 * what the user pressed rather than the URLs.
 *
 * - Back: `router.back()` and the iOS edge-swipe both arrive as a `popstate`,
 *   so the event alone cannot tell them apart, and they need opposite
 *   treatment. A swipe is already being animated by the system and we must not
 *   animate over it; a Back button we drew has no system animation and must
 *   keep ours. A Back that replaces with the parent slides back too.
 * - Tab: a tab bar tap never slides, even when the Workout tab opens a deep
 *   workout page.
 *
 * Call the mark immediately before the navigation. It is consumed by the next
 * route change and self-clears shortly after, so a marked call that never
 * navigates (blocked, or the user is already at the first entry) cannot leak
 * into an unrelated swipe later.
 */

export type NavIntent = "back" | "tab";

let intent: NavIntent | null = null;
let clearTimer: ReturnType<typeof setTimeout> | undefined;

/** Window in which the marked navigation is expected to land. */
const INTENT_TTL_MS = 1_000;

function mark(kind: NavIntent): void {
  intent = kind;
  if (clearTimer) clearTimeout(clearTimer);
  clearTimer = setTimeout(() => {
    intent = null;
    clearTimer = undefined;
  }, INTENT_TTL_MS);
}

/** Before a navigation by one of our Back controls: a `router.back()`, or a replace with the parent. */
export function markProgrammaticBack(): void {
  mark("back");
}

/** Before a tab bar tap: a tab switch, which does not slide, even to a deep workout page. */
export function markTabSwitch(): void {
  mark("tab");
}

/** Reads and clears the mark. */
export function consumeNavIntent(): NavIntent | null {
  const was = intent;
  intent = null;
  if (clearTimer) {
    clearTimeout(clearTimer);
    clearTimer = undefined;
  }
  return was;
}

/** Test seam — resets module state between cases. */
export function resetNavIntent(): void {
  consumeNavIntent();
}

type HistoryNavWindow = Window & { __lelHistoryNav?: boolean };

/**
 * Reads and clears the "this route change came from the history stack" flag.
 *
 * The flag is set by a pre-hydration script in the root layout rather than a
 * React effect, because the App Router registers its own `popstate` listener
 * during hydration and listeners fire in registration order. A listener added
 * afterwards can run *after* React has re-rendered with the new pathname, which
 * made swipes read as pushes under load. The inline script always wins.
 *
 * Lives here rather than inline in the component so the component does not
 * assign to a global during render, which `react-hooks/immutability` rightly
 * rejects.
 */
export function consumeHistoryNav(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as HistoryNavWindow;
  const was = w.__lelHistoryNav === true;
  w.__lelHistoryNav = false;
  return was;
}
