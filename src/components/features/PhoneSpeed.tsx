"use client";

import { type Measure, MAX_BATCH, MAX_MS } from "@/lib/phone-speed/measures";
import { takeNavStart } from "@/lib/phone-speed/nav-start";
import { routePattern } from "@/lib/phone-speed/routes";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

const queue: Measure[] = [];

function record(m: Measure) {
  if (!(m.v >= 0) || (m.n !== "cls" && m.v > MAX_MS)) return;
  queue.push(m);
  if (queue.length >= MAX_BATCH) flush();
}

/** Send what is queued; called when the app goes to the background. */
function flush() {
  while (queue.length) {
    const body = JSON.stringify({ m: queue.splice(0, MAX_BATCH) });
    navigator.sendBeacon("/api/phone-speed", new Blob([body], { type: "application/json" }));
  }
}

type Visit = { path: string; pattern: string | null; tap: number; cls: number };

/** The slowest tap and the layout shift score of a screen visit that ends. */
function closeVisit(v: Visit) {
  if (!v.pattern) return;
  if (v.tap) record({ n: "tap", p: v.pattern, v: Math.round(v.tap) });
  record({ n: "cls", p: v.pattern, v: Math.round(v.cls * 1000) / 1000 });
}

/**
 * A loading skeleton on the screen being shown. The page that slides out keeps
 * its own until its layer goes, which is the slide, not the new screen.
 */
function skeletonShown(): boolean {
  for (const el of document.querySelectorAll("[data-skeleton]")) {
    if (!el.closest('.page-layer[data-slide^="out-"]')) return true;
  }
  return false;
}

function observe(type: string, cb: (entries: PerformanceEntryList) => void, opts: Record<string, unknown> = {}) {
  if (!PerformanceObserver.supportedEntryTypes?.includes(type)) return null;
  const po = new PerformanceObserver((list) => cb(list.getEntries()));
  po.observe({ type, buffered: true, ...opts } as PerformanceObserverInit);
  return po;
}

/**
 * Phone speed numbers for admin accounts (rendered by PhoneSpeedLoader only
 * for them). It reads timings the browser keeps anyway and sends them in one
 * beacon when the app goes to the background. Only the route pattern of a
 * screen is sent, never its path.
 */
export function PhoneSpeed() {
  const pathname = usePathname();
  // The current screen visit: its slowest tap and its layout shift score.
  const visit = useRef<Visit>({ path: pathname, pattern: routePattern(pathname), tap: 0, cls: 0 });

  // Full load: first byte, first and largest paint, of the page the app opened on.
  useEffect(() => {
    const first = routePattern(location.pathname);
    if (!first) return;
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (nav && nav.responseStart > 0) record({ n: "ttfb", p: first, v: Math.round(nav.responseStart) });
    const paint = observe("paint", (entries) => {
      for (const e of entries) if (e.name === "first-contentful-paint") record({ n: "fcp", p: first, v: Math.round(e.startTime) });
    });
    let lcp = 0;
    const largest = observe("largest-contentful-paint", (entries) => {
      lcp = Math.round(entries[entries.length - 1].startTime);
    });
    // The largest paint is final at the first input or when the page hides.
    const settleLcp = () => {
      largest?.disconnect();
      if (lcp) record({ n: "lcp", p: first, v: lcp });
      lcp = 0;
    };
    const onHide = () => document.visibilityState === "hidden" && settleLcp();
    addEventListener("pointerdown", settleLcp, { once: true, capture: true });
    // Registered before the send listener below, so it runs first.
    document.addEventListener("visibilitychange", onHide);
    return () => {
      paint?.disconnect();
      removeEventListener("pointerdown", settleLcp, { capture: true });
      document.removeEventListener("visibilitychange", onHide);
      settleLcp();
    };
  }, []);

  // Taps and layout shifts, kept per screen visit.
  useEffect(() => {
    const events = observe(
      "event",
      (entries) => {
        for (const e of entries as (PerformanceEventTiming & { interactionId?: number })[]) {
          if (e.interactionId && e.duration > visit.current.tap) visit.current.tap = e.duration;
        }
      },
      { durationThreshold: 16 },
    );
    const shifts = observe("layout-shift", (entries) => {
      for (const e of entries as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) {
        if (!e.hadRecentInput) visit.current.cls += e.value;
      }
    });
    return () => {
      events?.disconnect();
      shifts?.disconnect();
    };
  }, []);

  // A screen change: close the last visit, then time the new screen until no
  // loading skeleton is left on it.
  useEffect(() => {
    const prev = visit.current;
    const pattern = routePattern(pathname);
    if (prev.path !== pathname) {
      closeVisit(prev);
      visit.current = { path: pathname, pattern, tap: 0, cls: 0 };
    }
    const start = takeNavStart(pathname);
    if (start === null || !pattern) return;

    let skeletonAt: number | null = null;
    let observer: MutationObserver | null = null;
    const giveUp = setTimeout(() => observer?.disconnect(), MAX_MS);
    const shown = () => {
      if (skeletonShown()) {
        skeletonAt ??= performance.now();
        return false;
      }
      const now = performance.now();
      record({ n: "screen", p: pattern, v: Math.round(now - start) });
      record({ n: "skeleton", p: pattern, v: skeletonAt === null ? 0 : Math.round(now - skeletonAt) });
      return true;
    };
    // After the frame that shows the new screen.
    const frame = requestAnimationFrame(() => {
      setTimeout(() => {
        if (shown()) return clearTimeout(giveUp);
        observer = new MutationObserver(() => {
          if (shown()) {
            observer?.disconnect();
            clearTimeout(giveUp);
          }
        });
        observer.observe(document.body, { childList: true, subtree: true });
      }, 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      clearTimeout(giveUp);
    };
  }, [pathname]);

  // Send when the app goes to the background, closing the visit first.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState !== "hidden") return;
      closeVisit(visit.current);
      visit.current = { ...visit.current, tap: 0, cls: 0 };
      flush();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, []);

  return null;
}
