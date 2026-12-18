/**
 * The controls a press can land on. The innermost one decides what the press
 * is for: a press on the log toggle inside a set row is a log, not a tap on
 * the row.
 */
const CONTROL = 'a[href], button, input, select, textarea, label, summary, [role="button"], [data-prefetch-href]';

/**
 * A touch this soon after a scroll moved stops the scroll: the phone sends no
 * tap for it. Momentum scrolling moves every frame, so a press during a flick
 * through a list always finds a scroll less than one frame or two ago.
 */
export const SCROLL_CATCH_MS = 100;

/**
 * The in-app screen that a press on `target` opens, as path and query, so it
 * can load while the finger is still down. A link (`<a href>`) opens its href;
 * a control that navigates in code names its target in `data-prefetch-href`.
 * Null for a press on any other control, on a link that leaves the app, opens
 * a new tab or a download, or goes to an API route, and for the page the user
 * is on.
 */
export function pressedScreen(target: EventTarget | null, here: { href: string }): string | null {
  if (!(target instanceof Element)) return null;
  const control = target.closest(CONTROL);
  if (!control) return null;

  let href = control.getAttribute("data-prefetch-href");
  if (href === null) {
    if (control.tagName !== "A") return null;
    const target = control.getAttribute("target");
    if ((target && target !== "_self") || control.hasAttribute("download")) return null;
    href = control.getAttribute("href");
  }
  if (!href) return null;

  const at = new URL(here.href);
  let url: URL;
  try {
    url = new URL(href, at);
  } catch {
    return null;
  }
  if (url.origin !== at.origin || url.pathname.startsWith("/api/")) return null;
  const screen = url.pathname + url.search;
  return screen === at.pathname + at.search ? null : screen;
}

type NetworkInformation = { saveData?: boolean; effectiveType?: string };

/**
 * Whether loading a screen the user may not open is worth it now: not with
 * Data Saver on, not on 2g or 3g, and not offline. The same gates as
 * IdlePrefetch.
 */
export function prefetchAllowed(): boolean {
  const conn = (navigator as Navigator & { connection?: NetworkInformation }).connection;
  if (conn?.saveData) return false;
  if (conn?.effectiveType && /(^|-)[23]g$/.test(conn.effectiveType)) return false;
  return navigator.onLine;
}
