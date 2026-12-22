"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * A submit that runs once. `lock()` takes the lock and returns false if it is
 * already taken: the ref catches a second tap that lands before React
 * re-renders the button off. On success a form that leaves the page keeps the
 * lock, so its button stays busy until the next page is on screen; on an
 * error it calls `unlock()`.
 *
 * A page opened again while it still slides out keeps its state
 * (PageTransition), so the lock ends when the path comes back to the form's
 * own. Not when it leaves: the form can still be tapped during the slide, and
 * a second tap would save again.
 */
export function useSubmitLock() {
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const lock = useCallback(() => {
    if (locked.current) return false;
    locked.current = true;
    setBusy(true);
    return true;
  }, []);
  const unlock = useCallback(() => {
    locked.current = false;
    setBusy(false);
  }, []);
  const pathname = usePathname();
  const [own] = useState(pathname);
  useEffect(() => (pathname === own ? undefined : unlock), [pathname, own, unlock]);
  return { busy, lock, unlock };
}
