"use client";

import { useEffect, useRef } from "react";

/**
 * Long-press on a home widget enters edit mode, as on the iPhone home screen
 * (owner decision, 2026-11-13). The press counts only on an element inside
 * `[data-widget]`, only after `ms` without moving more than `tolerance` px,
 * and never while the page scrolls. A tap stays a tap: links and buttons in a
 * widget work as before. After a long-press the click that the release would
 * send is swallowed, so it does not follow a link or open anything.
 *
 * `onStart` runs when a press has been held for half of `ms`, so the caller
 * can start loading what the long-press opens.
 *
 * Home only: the workout pages' drag and drop never sees these handlers.
 */
export function useLongPress(
  onLongPress: () => void,
  { ms = 500, tolerance = 8, onStart }: { ms?: number; tolerance?: number; onStart?: () => void } = {},
) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const callback = useRef(onLongPress);
  const started = useRef(onStart);
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    start.current = null;
  };
  useEffect(() => {
    callback.current = onLongPress;
    started.current = onStart;
  });
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  return {
    onPointerDown(e: React.PointerEvent) {
      // Before the widget check: a long-press whose release click never came
      // here (edit mode took the screen) must not swallow the next tap.
      fired.current = false;
      if (e.button > 0 || !(e.target as Element).closest("[data-widget]")) return;
      start.current = { x: e.clientX, y: e.clientY };
      // Held half the time, the press is likely a long-press: the caller can
      // get ready. A tap ends before that, so it starts nothing.
      timer.current = setTimeout(() => {
        started.current?.();
        timer.current = setTimeout(() => {
          timer.current = null;
          fired.current = true;
          callback.current();
        }, ms - ms / 2);
      }, ms / 2);
    },
    onPointerMove(e: React.PointerEvent) {
      if (!start.current) return;
      if (Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > tolerance) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onScroll: cancel,
    onClickCapture(e: React.MouseEvent) {
      if (!fired.current) return;
      fired.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
    onContextMenu(e: React.MouseEvent) {
      // Android and desktop show a menu on a long press; the press is ours here.
      if (start.current || fired.current) e.preventDefault();
    },
  };
}
