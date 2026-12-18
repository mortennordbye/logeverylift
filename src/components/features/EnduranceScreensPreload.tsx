"use client";

import { loadScreens } from "@/components/features/endurance-screens";
import { useEffect } from "react";

type NetworkInformation = {
  saveData?: boolean;
  effectiveType?: string;
};

type Sport = keyof typeof loadScreens;

const started = new Set<Sport>();

/**
 * Loads the chunk of the bike or run screens while the workout page is idle,
 * so the first open of a bike or run exercise does not wait for it after the
 * page data (the screens load through next/dynamic, endurance-screens.tsx).
 * Once per sport, and gated as IdlePrefetch is: idle time, no Data Saver, not
 * on 2g or 3g, and not offline. Renders nothing.
 */
export function EnduranceScreensPreload({ sports }: { sports: Sport[] }) {
  const key = [...new Set(sports)].filter((s) => !started.has(s)).sort().join("|");

  useEffect(() => {
    if (!key) return;
    const conn = (navigator as Navigator & { connection?: NetworkInformation }).connection;
    if (conn?.saveData) return;
    if (conn?.effectiveType && /(^|-)[23]g$/.test(conn.effectiveType)) return;
    if (!navigator.onLine) return;

    const schedule =
      window.requestIdleCallback ??
      ((cb: IdleRequestCallback) => window.setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 0 }), 1));
    const cancel = window.cancelIdleCallback ?? window.clearTimeout;

    const handle = schedule(
      () => {
        for (const sport of key.split("|") as Sport[]) {
          if (started.has(sport)) continue;
          started.add(sport);
          // A failed load lets the next workout page try again.
          loadScreens[sport]().catch(() => started.delete(sport));
        }
      },
      { timeout: 2000 },
    );
    return () => cancel(handle as number);
  }, [key]);

  return null;
}
