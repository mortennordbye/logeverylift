"use client";

import { useSyncExternalStore } from "react";

const subscribeNever = () => () => {};

/**
 * False in the server HTML and during hydration, true after. A form that works
 * only with JavaScript keeps its submit disabled until then: before it, a tap
 * is a native POST that returns an empty form. A slow phone, and the prod
 * journey check, hit that.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );
}
