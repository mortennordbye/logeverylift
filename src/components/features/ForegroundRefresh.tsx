"use client";

import { shouldRefreshOnReturn } from "@/lib/utils/foreground-refresh";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** A field that has the keyboard. */
function isTyping(): boolean {
  const el = document.activeElement;
  return el instanceof HTMLElement && (el.matches("input, textarea, select") || el.isContentEditable);
}

/**
 * Refetches the page's server data when the app comes back after a minute or
 * more away (`shouldRefreshOnReturn`). The refetch also clears the router's
 * cache of recent pages, so Back and the tabs show fresh data too.
 *
 * The home-screen app on iOS does not always send visibilitychange, so pagehide
 * and blur also mark the leave, and pageshow and focus the return, as the
 * workout timers do (WorkoutSetsList, WorkoutSessionInitializer). The first
 * return signal handles it; the others find nothing to do.
 */
export function ForegroundRefresh() {
  const router = useRouter();
  useEffect(() => {
    let leftAt: number | null = null;
    const onLeave = () => {
      leftAt ??= Date.now();
    };
    const onReturn = () => {
      if (leftAt === null) return;
      const away = Date.now() - leftAt;
      leftAt = null;
      if (shouldRefreshOnReturn(window.location.pathname, away, isTyping(), navigator.onLine)) router.refresh();
    };
    const onVisibility = () => (document.visibilityState === "hidden" ? onLeave() : onReturn());
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onLeave);
    window.addEventListener("blur", onLeave);
    window.addEventListener("pageshow", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onLeave);
      window.removeEventListener("blur", onLeave);
      window.removeEventListener("pageshow", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [router]);
  return null;
}
