"use client";
import { LayoutRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { usePathname } from "next/navigation";
import { useContext, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { readEntryKey } from "@/lib/utils/nav-history";
import { consumeHistoryNav, consumeNavIntent } from "@/lib/utils/nav-intent";
import {
  type Direction,
  type NavSource,
  resolveDirection,
} from "@/lib/utils/page-transition";
import { findPageScroller, isPageScroller, restoreScroll, saveScroll, savedScroll } from "@/lib/utils/scroll-memory";

/*
 * The slide itself is CSS: `.page-layer[data-slide=...]` in globals.css holds
 * the duration, the easing and the parallax, with the reasons for each. This
 * file decides which layers are on screen and which state each is in.
 *
 * Transitions, not keyframe animations: a navigation in the middle of a slide
 * changes the target, and a transition moves on from where the page is now,
 * while a keyframe animation would jump back to its first frame.
 */

/** The slide's duration, as `.page-layer` in globals.css. */
const SLIDE_MS = 240;

/** A page on its way out, and the navigation that replaced it. */
type Exiting = { key: string; children: React.ReactNode; dir: Direction };

/**
 * Holds the App Router context still for a page that is on its way out.
 *
 * `children` here is the router's children slot: a single element whose
 * identity is stable across navigations, so the element kept mounted for the
 * exit would otherwise re-render with the *new* route's content. The result is
 * a parallax between two copies of the same screen — the outgoing page swaps
 * to the destination before it slides away.
 *
 * While the page is present the live context passes through untouched, so
 * `router.refresh()` and `revalidatePath()` reach it normally. Only once it is
 * leaving does it fall back to the last context it saw.
 *
 * `LayoutRouterContext` is a Next internal with no public equivalent; this is
 * the standard workaround for App Router exit animations. Re-check it on a Next
 * major upgrade — if the import goes away, drop the exit animation rather than
 * ship the double-render.
 */
function FrozenRouter({ present, children }: { present: boolean; children: React.ReactNode }) {
  const context = useContext(LayoutRouterContext);
  /* eslint-disable react-hooks/refs */
  const lastPresentRef = useRef(context);
  if (present) lastPresentRef.current = context;
  const value = present ? context : lastPresentRef.current;

  if (!value) return <>{children}</>;
  return (
    <LayoutRouterContext.Provider value={value}>
      {children}
    </LayoutRouterContext.Provider>
  );
  /* eslint-enable react-hooks/refs */
}

function PageLayer({
  enter,
  exit,
  stack,
  onExited,
  children,
}: {
  /** How this page came in. */
  enter: Direction;
  /** How it is leaving, or null while it is the current page. */
  exit: Direction | null;
  /** The z-index of a leaving page; none for the current page. */
  stack: number | undefined;
  onExited: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // A page that slides in mounts at its start position and moves to rest one
  // commit later, which is what makes the change a transition.
  const [arrived, setArrived] = useState(enter === "none");

  useLayoutEffect(() => {
    if (arrived) return;
    // Resolve the start position's style first, or the browser sees only the
    // end position and there is nothing to transition from.
    ref.current?.getBoundingClientRect();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the move to rest has to come after the start position is styled
    setArrived(true);
  }, [arrived]);

  // A leaving page is taken out of flow where it stands, so the two pages do
  // not stack vertically while they cross. Here, in its own layout effect,
  // so it is done before the effects of the page that comes in after it:
  // those measure their parts, and autoFocus scrolls to them. A page that
  // comes back goes into flow again in PageTransition's effect, after this.
  const leaving = exit !== null;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !leaving) return;
    const { offsetTop, offsetLeft, offsetWidth, offsetHeight } = el;
    Object.assign(el.style, {
      position: "absolute",
      top: `${offsetTop}px`,
      left: `${offsetLeft}px`,
      width: `${offsetWidth}px`,
      height: `${offsetHeight}px`,
    });
  }, [leaving]);

  // A leaving page is removed when its slide ends (onTransitionEnd below), or
  // is cancelled, or at the latest a little after the slide's time: the
  // browser starts no transition while the app is in the background, and
  // then sends no transitionend. The page would otherwise stay mounted under
  // the current one, its timers and polling still running.
  const onExitedRef = useRef(onExited);
  useLayoutEffect(() => {
    onExitedRef.current = onExited;
  });
  useEffect(() => {
    const el = ref.current;
    if (!el || !leaving) return;
    // React has no onTransitionCancel.
    const onCancel = (e: TransitionEvent) => {
      if (e.target !== el || e.propertyName !== "transform") return;
      // A page left mid-slide has its slide in replaced by its slide out, and
      // the browser reports the replaced one as cancelled.
      const running = el.getAnimations?.().some((a) => (a as CSSTransition).transitionProperty === "transform");
      if (!running) onExitedRef.current();
    };
    el.addEventListener("transitioncancel", onCancel);
    const timer = setTimeout(() => onExitedRef.current(), SLIDE_MS + 100);
    return () => {
      el.removeEventListener("transitioncancel", onCancel);
      clearTimeout(timer);
    };
  }, [leaving]);

  const slide =
    exit === "forward"
      ? "out-left"
      : exit === "back"
        ? "out-right"
        : !arrived
          ? enter === "forward"
            ? "from-right"
            : "from-left"
          : enter === "none"
            ? "rest"
            : "in";

  return (
    <div
      ref={ref}
      // `relative` is load-bearing, not cosmetic — do not remove it. The
      // leaving page is `position: absolute`, and a positioned element paints
      // above an in-flow one, so without this the old page is drawn *over*
      // the new one for the whole slide. Making both positioned lets the
      // negative z-index of the leaving page (`stack`) put it under the
      // current page, which has none. A z-index on the current page would
      // trap its bottom sheets under the BottomNav (see `.page-layer > *` in
      // globals.css).
      //
      // `page-layer` is the hook for the slide and for the
      // placeholder→content crossfade in globals.css.
      className="page-layer relative"
      style={{ zIndex: stack }}
      data-slide={slide}
      onTransitionEnd={(e) => {
        // Transitions of the page's own content bubble up here too.
        if (exit !== null && e.target === e.currentTarget && e.propertyName === "transform") onExited();
      }}
    >
      <FrozenRouter present={exit === null}>{children}</FrozenRouter>
    </div>
  );
}

export function PageTransition({ children }: { children: React.ReactNode }) {
  // The Norwegian front page is prerendered as /welcome/no and finished per
  // request as /welcome (src/middleware.ts). The path is the layer's key, and
  // React only finishes a page whose keys match.
  const path = usePathname();
  const pathname = path === "/welcome/no" ? "/welcome" : path;
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  // What the screen shows now. Updated only on commit, so a render that React
  // throws away (an interrupted transition) leaves it alone.
  // `order` is the DOM order of the layers on screen.
  const shownRef = useRef<{
    path: string;
    enter: Direction;
    children: React.ReactNode;
    exiting: Exiting[];
    order: string[];
  }>({
    path: pathname,
    enter: "none",
    children,
    exiting: [],
    order: [pathname],
  });
  // The direction of a navigation that is rendering but not yet on screen.
  // The nav-intent reads below clear what they read, so they run once per
  // navigation even when React renders it more than once.
  const pendingRef = useRef<{ from: string; to: string; dir: Direction; source: NavSource } | null>(null);

  /* eslint-disable react-hooks/refs */
  const shown = shownRef.current;
  let enter = shown.enter;
  let exiting = shown.exiting;
  if (shown.path !== pathname) {
    const pending = pendingRef.current;
    if (!pending || pending.from !== shown.path || pending.to !== pathname) {
      // Set by the pre-hydration listener in the root layout, which is
      // guaranteed to have run before the router's own.
      const popped = consumeHistoryNav();
      // Consume unconditionally so a marked call that never navigated cannot
      // survive to colour the next gesture. (It also self-clears on a timer.)
      const intent = consumeNavIntent();
      // Our Back (a pop or a replace with the parent) and a tab bar tap say what
      // they are; an unmarked pop is the platform's (the edge swipe).
      const source: NavSource =
        intent === "back" ? "programmatic-back" : intent === "tab" ? "tab" : popped ? "history" : "push";
      pendingRef.current = { from: shown.path, to: pathname, dir: resolveDirection(shown.path, pathname, source), source };
    }
    enter = pendingRef.current!.dir;
    // A page leaves in the direction of the navigation that replaced it, not
    // the one that brought it in. Tab switches stay instant: the outgoing page
    // is simply covered by the incoming one (every page paints an opaque
    // bg-background), so it and any page still leaving go at once.
    exiting =
      enter === "none"
        ? []
        : [
            ...shown.exiting.filter((e) => e.key !== pathname && e.key !== shown.path),
            { key: shown.path, children: shown.children, dir: enter },
          ];
  }

  // One keyed list, each page where it first came: a page keeps its DOM node
  // and state as it turns from current to leaving and back. Moving a node
  // would cancel its running slide and restart its content fade, so Back
  // during a slide would snap the page to rest. Stacking is by z-index
  // instead: leaving pages under the current page, a page that left later
  // over one that left before it.
  const onScreen = new Set([...exiting.map((e) => e.key), pathname]);
  const order = [...shown.order.filter((key) => onScreen.has(key)), ...(shown.order.includes(pathname) ? [] : [pathname])];

  // The history entry on screen. Next writes it before layout effects run (an
  // insertion effect), so here it is the entry of the page just committed.
  const entryRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    shownRef.current = { path: pathname, enter, children, exiting, order };
    entryRef.current = readEntryKey();
  });

  // Back to a page before it was gone: into flow again. Here, after every
  // layer's layout effects: the page that comes back sits before the one it
  // sends away, so putting it into flow first would push that one down
  // before it is measured (PageLayer).
  const containerRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    for (const el of Array.from(containerRef.current?.children ?? []) as HTMLElement[]) {
      if (el.dataset.slide?.startsWith("out-") || el.style.position !== "absolute") continue;
      Object.assign(el.style, { position: "", top: "", left: "", width: "", height: "" });
    }
  });

  // Back to a page (our Back control or the edge swipe): its scroll position
  // as the user left it, before the first frame. A push opens a new history
  // entry with nothing kept, so it starts at the top. src/lib/utils/scroll-memory.ts
  useLayoutEffect(() => {
    const pending = pendingRef.current;
    if (!pending || pending.to !== pathname) return;
    if (pending.source !== "history" && pending.source !== "programmatic-back") return;
    const key = readEntryKey();
    const top = key ? savedScroll(key, pathname) : undefined;
    if (!top) return;
    const layer = (Array.from(containerRef.current?.children ?? []) as HTMLElement[]).find(
      (el) => !el.dataset.slide?.startsWith("out-"),
    );
    if (layer) return restoreScroll(layer, top);
  }, [pathname]);

  // Keeps the current page's scroll position as it changes. A page that leaves
  // on a tab tap is gone in the same commit, so it cannot be read on the way
  // out. A native listener: scroll does not bubble, so only the capture phase
  // sees a page's own scroll area scroll.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onScroll = (e: Event) => {
      const el = e.target;
      if (!(el instanceof HTMLElement)) return;
      const layer = el.closest<HTMLElement>(".page-layer");
      if (!layer || layer.parentElement !== container || layer.dataset.slide?.startsWith("out-")) return;
      const key = entryRef.current;
      if (key && isPageScroller(el)) saveScroll(key, shownRef.current.path, el.scrollTop);
    };
    container.addEventListener("scroll", onScroll, { capture: true, passive: true });
    // The user can scroll the server's HTML before React runs.
    const scroller = findPageScroller(container);
    if (scroller && scroller.scrollTop > 0 && entryRef.current) saveScroll(entryRef.current, shownRef.current.path, scroller.scrollTop);
    return () => container.removeEventListener("scroll", onScroll, { capture: true });
  }, []);

  const removeExiting = (key: string) => {
    const shown = shownRef.current;
    shown.exiting = shown.exiting.filter((e) => e.key !== key);
    shown.order = shown.order.filter((k) => k === shown.path || shown.exiting.some((e) => e.key === k));
    rerender();
  };

  const layers = order.map((key) => {
    if (key === pathname) {
      return (
        <PageLayer key={key} enter={enter} exit={null} stack={undefined} onExited={() => {}}>
          {children}
        </PageLayer>
      );
    }
    const i = exiting.findIndex((e) => e.key === key);
    const e = exiting[i];
    return (
      <PageLayer key={key} enter="none" exit={e.dir} stack={i - exiting.length} onExited={() => removeExiting(key)}>
        {e.children}
      </PageLayer>
    );
  });
  /* eslint-enable react-hooks/refs */

  // overflow-hidden clips both pages while they cross; relative gives the
  // leaving (absolutely positioned) page a stable containing block.
  return (
    <div ref={containerRef} className="relative overflow-hidden">
      {layers}
    </div>
  );
}
