"use client";

import { SCROLL_CATCH_MS, prefetchAllowed, pressedScreen } from "@/lib/utils/press-prefetch";
import { PrefetchKind } from "next/dist/client/components/router-reducer/router-reducer-types";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * Loads the screen a press opens, in full, as soon as the finger is down. A
 * tap takes 80 to 150 ms from press to release, and the navigation only starts
 * at the release; a screen whose server render fits in that time opens with
 * its data, and a longer one shows its skeleton for that much less. The
 * navigation waits for this load rather than starting its own (a pending
 * segment in next's render-tree.js), so a press that ends in a tap costs no
 * extra server render.
 *
 * One listener for the whole app. Links (`<a href>`) and controls that
 * navigate in code (`data-prefetch-href`) count; a press on any other control
 * does not (`pressedScreen`). A press that stops a scroll is not a tap and
 * loads nothing (`SCROLL_CATCH_MS`), so a flick through a list costs at most
 * the first press. Gated as IdlePrefetch is. The router loads a screen it
 * holds already only after a save has dropped it.
 *
 * Renders nothing.
 */
export function PressPrefetch() {
  const router = useRouter();
  useEffect(() => {
    let scrolledAt = -Infinity;
    const onScroll = () => {
      scrolledAt = performance.now();
    };
    const onPress = (e: PointerEvent) => {
      if (!e.isPrimary || e.button !== 0) return;
      if (performance.now() - scrolledAt < SCROLL_CATCH_MS) return;
      const screen = pressedScreen(e.target, window.location);
      if (screen === null || !prefetchAllowed()) return;
      router.prefetch(screen, { kind: PrefetchKind.FULL });
    };
    // Capture: scroll events do not bubble, and a control may stop the press.
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    document.addEventListener("pointerdown", onPress, { capture: true, passive: true });
    return () => {
      document.removeEventListener("scroll", onScroll, { capture: true });
      document.removeEventListener("pointerdown", onPress, { capture: true });
    };
  }, [router]);
  return null;
}
