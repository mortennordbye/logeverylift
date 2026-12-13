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
 */
export function ForegroundRefresh() {
  const router = useRouter();
  useEffect(() => {
    let hiddenAt: number | null = null;
    const onChange = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        return;
      }
      if (hiddenAt === null) return;
      const away = Date.now() - hiddenAt;
      hiddenAt = null;
      if (shouldRefreshOnReturn(window.location.pathname, away, isTyping())) router.refresh();
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, [router]);
  return null;
}
