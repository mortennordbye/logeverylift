"use client";

import { PrefetchKind } from "next/dist/client/components/router-reducer/router-reducer-types";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

type NetworkInformation = {
  saveData?: boolean;
  effectiveType?: string;
};

/**
 * How long the routes stay quiet before they are prefetched again. A Server
 * Action that revalidates drops every prefetch, and one tap can send several
 * (each set of an exercise ticked done, or a log and then the weight carried
 * to the next set), so the drops of one tap cost one round, after the last.
 * It is also the least time between two rounds, so drops that came in a loop
 * could not prefetch more often than this.
 *
 * A logged set sends one action, whose drop comes within 100 ms of the tap,
 * and the router holds every prefetch back for 300 ms after it anyway. At
 * 2 s, Back to the workout list in the first 2.5 s after a logged set showed
 * the skeleton; at 500 ms the list is in again about a second after the tap.
 * Taps faster than this (ticking sets done after the fact) still cost one
 * round per pause.
 */
export const REPREFETCH_GAP_MS = 500;

/**
 * Whether this phone may load whole screens ahead of a tap: not with Data
 * Saver on or on a 2G or 3G connection. False on the server.
 */
export function fullLoadsAllowed(): boolean {
  if (typeof navigator === "undefined") return false;
  const conn = (navigator as Navigator & { connection?: NetworkInformation }).connection;
  if (conn?.saveData) return false;
  if (conn?.effectiveType && /(^|-)[23]g$/.test(conn.effectiveType)) return false;
  return true;
}

/**
 * Warms the router cache for routes the user is likely to open next.
 *
 * `paths` get the router's default prefetch: under cacheComponents that is the
 * static shell, so the route opens on its loading skeleton. `full` (a few of
 * `paths`) get a full prefetch, one server render each, so the route opens
 * with its data and no request after the tap.
 *
 * The router drops every prefetch after a Server Action that revalidates
 * (invalidateEntirePrefetchCache in next's server-action-reducer.js) and after
 * a refresh. `onInvalidate` tells this, and the dropped routes are prefetched
 * again once the drops have been quiet for `REPREFETCH_GAP_MS`, well past the
 * 300 ms the router itself holds prefetches back after an action (its
 * revalidation cooldown).
 *
 * The router loads the newest prefetch first (compareQueuePriority in next's
 * segment-cache/scheduler.js), at most four requests at a time, so the routes
 * are asked for last to first: they load in the order of `paths`.
 *
 * Gated three ways, because this runs on a phone that may be on cellular in a
 * gym basement:
 *   - `requestIdleCallback`, so it never competes with the render that just
 *     happened. With `startAfterMs` the first round runs that long after the
 *     screen mounts, with no wait for idle time: for a screen whose next tap
 *     can come within the first second (More),
 *   - skipped entirely when the user has Data Saver on,
 *   - skipped on 2g/3g, where prefetching a route the user may not open costs
 *     more than the navigation it might save.
 *
 * Renders nothing.
 */
export function IdlePrefetch({
  paths,
  full = [],
  startAfterMs,
}: {
  paths: string[];
  full?: string[];
  startAfterMs?: number;
}) {
  const router = useRouter();
  // The earliest time for the next round. Kept across changes of `paths` and
  // `full`: a change (an exercise ticked done) comes just before the drops of
  // its save, so it waits like a drop.
  const notBefore = useRef(0);
  const ranOnce = useRef(false);

  useEffect(() => {
    if (paths.length === 0) return;

    if (!fullLoadsAllowed()) return;

    const schedule =
      window.requestIdleCallback ??
      ((cb: IdleRequestCallback) =>
        window.setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 0 }), 1));
    const cancel = window.cancelIdleCallback ?? window.clearTimeout;

    if (ranOnce.current) notBefore.current = Date.now() + REPREFETCH_GAP_MS;
    else if (startAfterMs !== undefined) notBefore.current = Date.now() + startAfterMs;
    ranOnce.current = true;
    const fullSet = new Set(full);
    const due = new Set(paths);
    let stopped = false;
    let idle: number | null = null;
    let wait: number | null = null;

    const round = () => {
      idle = null;
      notBefore.current = Date.now() + REPREFETCH_GAP_MS;
      const now = paths.filter((path) => due.has(path));
      due.clear();
      for (const path of now.reverse()) {
        router.prefetch(path, {
          kind: fullSet.has(path) ? PrefetchKind.FULL : PrefetchKind.AUTO,
          onInvalidate: () => {
            if (stopped) return;
            due.add(path);
            notBefore.current = Date.now() + REPREFETCH_GAP_MS;
            plan();
          },
        });
      }
    };
    // (Re)starts the wait for the next round.
    const plan = () => {
      if (idle !== null) cancel(idle);
      if (wait !== null) window.clearTimeout(wait);
      idle = null;
      wait = window.setTimeout(
        () => {
          wait = null;
          if (startAfterMs !== undefined) round();
          else idle = schedule(round, { timeout: 2000 }) as number;
        },
        Math.max(0, notBefore.current - Date.now()),
      );
    };
    plan();

    return () => {
      stopped = true;
      if (idle !== null) cancel(idle);
      if (wait !== null) window.clearTimeout(wait);
    };
    // `paths` and `full` are rebuilt each render by the caller; join them so
    // the effect only re-runs when the set of routes actually changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paths.join("|"), full.join("|"), startAfterMs, router]);

  return null;
}
