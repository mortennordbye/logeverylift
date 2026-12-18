/**
 * When the last screen change started, and to which path. Set for every user
 * by onRouterTransitionStart (instrumentation-client.ts); only the phone speed
 * component of an admin reads it. On globalThis, so the entry chunk and that
 * component's own chunk see the same value.
 */
type NavStart = { at: number; path: string };
const KEY = "__lelNavStart";

export function markNavStart(href: string): void {
  try {
    const path = new URL(href, location.href).pathname;
    (globalThis as Record<string, unknown>)[KEY] = { at: performance.now(), path } satisfies NavStart;
  } catch {
    // A malformed href: no measurement.
  }
}

/** The start of the change to `pathname`, once; null when none is pending for it. */
export function takeNavStart(pathname: string): number | null {
  const g = globalThis as Record<string, unknown>;
  const start = g[KEY] as NavStart | undefined;
  if (!start || start.path !== pathname) return null;
  delete g[KEY];
  return start.at;
}
