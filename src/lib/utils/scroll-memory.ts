/**
 * Keeps each page's scroll position, so Back returns to the spot the user left,
 * as on iOS. Used by PageTransition.
 *
 * The body is fixed (globals.css), so a page scrolls inside its own container,
 * and PageTransition mounts a page again when it comes back: nothing else keeps
 * the position. It is kept per history entry (`readEntryKey` in
 * nav-history.ts) and path, so the same list opened fresh, from a tab or a
 * link, starts at the top. Memory only: a reload starts at the top.
 */

/** How long a restore waits for a page's content to be tall enough. */
export const RESTORE_LIMIT_MS = 1_000;

/** Positions kept at most; the oldest goes first. */
const MAX_KEPT = 50;

const kept = new Map<string, number>();

function slot(entryKey: string, path: string): string {
  return `${entryKey} ${path}`;
}

export function saveScroll(entryKey: string, path: string, top: number): void {
  const k = slot(entryKey, path);
  kept.delete(k);
  kept.set(k, top);
  if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
}

export function savedScroll(entryKey: string, path: string): number | undefined {
  return kept.get(slot(entryKey, path));
}

/** Test seam. */
export function resetScrollMemory(): void {
  kept.clear();
}

function scrollsVertically(el: HTMLElement): boolean {
  if (el.scrollHeight <= el.clientHeight) return false;
  const { overflowY } = getComputedStyle(el);
  return overflowY === "auto" || overflowY === "scroll";
}

/**
 * Whether `el` is a page's own scroll area: it scrolls vertically, is at least
 * a third of the screen high (not a chip row or a small box) and is not in a
 * sheet or dialog.
 */
export function isPageScroller(el: HTMLElement): boolean {
  return el.clientHeight * 3 >= window.innerHeight && !el.closest('[role="dialog"]') && scrollsVertically(el);
}

/** The highest scroll area in `layer` that can scroll, or null. */
export function findPageScroller(layer: HTMLElement): HTMLElement | null {
  let best: HTMLElement | null = null;
  for (const el of Array.from(layer.querySelectorAll<HTMLElement>("*"))) {
    if (best && el.clientHeight <= best.clientHeight) continue;
    if (isPageScroller(el)) best = el;
  }
  return best;
}

/**
 * Scrolls `layer`'s scroll area to `top`. Content that streams in after the
 * first frame (a skeleton, a Suspense boundary) is not tall enough yet, so it
 * tries again each frame until it fits, for at most RESTORE_LIMIT_MS. It stops
 * for good when the user touches, scrolls or types first. Returns a cancel.
 */
export function restoreScroll(layer: HTMLElement, top: number): () => void {
  let frame = 0;
  const deadline = performance.now() + RESTORE_LIMIT_MS;
  const events = ["touchstart", "pointerdown", "wheel", "keydown"] as const;
  const stop = () => {
    cancelAnimationFrame(frame);
    for (const e of events) layer.removeEventListener(e, stop, true);
  };
  const attempt = () => {
    const el = findPageScroller(layer);
    if (el && el.scrollHeight - el.clientHeight >= top - 1) {
      el.scrollTop = top;
      stop();
    } else if (performance.now() < deadline) {
      frame = requestAnimationFrame(attempt);
    } else {
      stop();
    }
  };
  for (const e of events) layer.addEventListener(e, stop, { capture: true, passive: true });
  attempt();
  return stop;
}
