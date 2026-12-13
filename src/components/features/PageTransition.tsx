"use client";
import { LayoutRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { usePathname } from "next/navigation";
import { useContext, useLayoutEffect, useReducer, useRef, useState } from "react";
import { consumeHistoryNav, consumeNavIntent } from "@/lib/utils/nav-intent";
import {
  type Direction,
  type NavSource,
  resolveDirection,
} from "@/lib/utils/page-transition";

/*
 * The slide itself is CSS: `.page-layer[data-slide=...]` in globals.css holds
 * the duration, the easing and the parallax, with the reasons for each. This
 * file decides which layers are on screen and which state each is in.
 *
 * Transitions, not keyframe animations: a navigation in the middle of a slide
 * changes the target, and a transition moves on from where the page is now,
 * while a keyframe animation would jump back to its first frame.
 */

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
  onExited,
  children,
}: {
  /** How this page came in. */
  enter: Direction;
  /** How it is leaving, or null while it is the current page. */
  exit: Direction | null;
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
  // not stack vertically while they cross. Measured after the commit: the new
  // page is inserted after this one, and earlier leaving pages are already out
  // of flow, so nothing has moved it yet.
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
    // Back to this page before it was gone: into flow again.
    return () => {
      Object.assign(el.style, { position: "", top: "", left: "", width: "", height: "" });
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
      // above an in-flow one whatever the DOM order, so without this the old
      // page is drawn *over* the new one for the whole slide. Making both
      // positioned puts them back in DOM order, and the incoming page
      // (rendered second) covers it.
      //
      // `page-layer` is the hook for the slide and for the
      // placeholder→content crossfade in globals.css.
      className="page-layer relative"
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
  const pathname = usePathname();
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  // What the screen shows now. Updated only on commit, so a render that React
  // throws away (an interrupted transition) leaves it alone.
  const shownRef = useRef<{ path: string; enter: Direction; children: React.ReactNode; exiting: Exiting[] }>({
    path: pathname,
    enter: "none",
    children,
    exiting: [],
  });
  // The direction of a navigation that is rendering but not yet on screen.
  // The nav-intent reads below clear what they read, so they run once per
  // navigation even when React renders it more than once.
  const pendingRef = useRef<{ from: string; to: string; dir: Direction } | null>(null);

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
      pendingRef.current = { from: shown.path, to: pathname, dir: resolveDirection(shown.path, pathname, source) };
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

  useLayoutEffect(() => {
    shownRef.current = { path: pathname, enter, children, exiting };
  });

  const removeExiting = (key: string) => {
    shownRef.current.exiting = shownRef.current.exiting.filter((e) => e.key !== key);
    rerender();
  };

  // One keyed list, leaving pages first: a page keeps its DOM and state as it
  // turns from current to leaving, and the incoming page is painted on top.
  const layers = [
    ...exiting.map((e) => (
      <PageLayer key={e.key} enter="none" exit={e.dir} onExited={() => removeExiting(e.key)}>
        {e.children}
      </PageLayer>
    )),
    <PageLayer key={pathname} enter={enter} exit={null} onExited={() => {}}>
      {children}
    </PageLayer>,
  ];
  /* eslint-enable react-hooks/refs */

  // overflow-hidden clips both pages while they cross; relative gives the
  // leaving (absolutely positioned) page a stable containing block.
  return <div className="relative overflow-hidden">{layers}</div>;
}
