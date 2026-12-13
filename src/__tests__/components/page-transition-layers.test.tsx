// @vitest-environment jsdom
import { PageTransition } from "@/components/features/PageTransition";
import { consumeHistoryNav, consumeNavIntent } from "@/lib/utils/nav-intent";
import { act, render } from "@testing-library/react";
import { LayoutRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { useContext, useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The page layers PageTransition keeps on screen during a navigation: the
 * incoming page slides in from the side the navigation names, while the page
 * it replaces stays, still showing its own route, and slides out the other way
 * until its transition ends. The slide itself is CSS (globals.css); these
 * tests read the `data-slide` state each layer is put in.
 * e2e/page-transition.spec.ts measures the motion in a real browser.
 */

let pathname = "/programs";
vi.mock("next/navigation", () => ({ usePathname: () => pathname }));
vi.mock("@/lib/utils/nav-intent", () => ({ consumeHistoryNav: vi.fn(() => false), consumeNavIntent: vi.fn(() => null) }));

type Route = { page: string };
const Ctx = LayoutRouterContext as unknown as React.Context<Route | null>;

/** Draws the route its router context names, as Next's router slot does. */
function Slot() {
  return <p>{useContext(Ctx)?.page}</p>;
}

function App({ path }: { path: string }) {
  return (
    <Ctx.Provider value={{ page: path }}>
      <PageTransition>
        <Slot />
      </PageTransition>
    </Ctx.Provider>
  );
}

const layers = (c: HTMLElement) => Array.from(c.querySelectorAll<HTMLElement>(".page-layer"));
const describeLayers = (c: HTMLElement) => layers(c).map((l) => `${l.textContent} ${l.dataset.slide}`);

/** The first page, as the app opens on it. */
function open(path: string) {
  pathname = path;
  return render(<App path={path} />);
}

/** Renders `path` and returns the data-slide states each layer went through on the way. */
function navigate(rerender: (ui: React.ReactElement) => void, container: HTMLElement, path: string) {
  const seen: string[] = [];
  const observer = new MutationObserver(() => {});
  observer.observe(container, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-slide"], attributeOldValue: true });
  pathname = path;
  act(() => rerender(<App path={path} />));
  for (const r of observer.takeRecords()) {
    if (r.type === "attributes") seen.push(`${(r.target as HTMLElement).textContent} ${r.oldValue}>${(r.target as HTMLElement).dataset.slide}`);
    for (const n of Array.from(r.addedNodes)) {
      if (n instanceof HTMLElement && n.classList.contains("page-layer")) seen.push(`${n.textContent} added`);
    }
  }
  observer.disconnect();
  return seen;
}

/** A `transitionend` of `propertyName` on `el`. jsdom has no TransitionEvent, so the field is set by hand. */
function endSlide(el: HTMLElement, propertyName = "transform", type = "transitionend") {
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, "propertyName", { value: propertyName });
  act(() => {
    el.dispatchEvent(event);
  });
}

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  vi.mocked(consumeHistoryNav).mockReturnValue(false);
  vi.mocked(consumeNavIntent).mockReturnValue(null);
});

describe("PageTransition", () => {
  it("shows the first page without a slide", () => {
    const { container } = open("/programs");
    expect(describeLayers(container)).toEqual(["/programs rest"]);
  });

  it("opening a page: the new page comes in from the right while the old one stays and leaves to the left", () => {
    const { container, rerender } = open("/programs");
    const seen = navigate(rerender, container, "/programs/1");

    // The incoming page mounted at its start position, then moved to rest.
    expect(seen).toContain("/programs/1 from-right>in");
    // The old page is still there, under the new one, with its own route.
    expect(describeLayers(container)).toEqual(["/programs out-left", "/programs/1 in"]);
    const [old] = layers(container);
    expect(old.style.position).toBe("absolute");

    // A transition of the page's content bubbling up does not end the slide.
    endSlide(old.querySelector("p")!);
    endSlide(old, "opacity");
    expect(layers(container)).toHaveLength(2);

    endSlide(old);
    expect(describeLayers(container)).toEqual(["/programs/1 in"]);
  });

  it("our Back: the new page comes in from the left and the old one leaves to the right", () => {
    const { container, rerender } = open("/programs/1");
    vi.mocked(consumeNavIntent).mockReturnValue("back");
    const seen = navigate(rerender, container, "/programs");

    expect(seen).toContain("/programs from-left>in");
    expect(describeLayers(container)).toEqual(["/programs/1 out-right", "/programs in"]);
  });

  it("a platform back (edge swipe) and a tab tap swap the page at once", () => {
    const { container, rerender } = open("/programs/1");
    vi.mocked(consumeHistoryNav).mockReturnValue(true);
    navigate(rerender, container, "/programs");
    expect(describeLayers(container)).toEqual(["/programs rest"]);

    vi.mocked(consumeHistoryNav).mockReturnValue(false);
    vi.mocked(consumeNavIntent).mockReturnValue("tab");
    navigate(rerender, container, "/history");
    expect(describeLayers(container)).toEqual(["/history rest"]);
  });

  it("a page left mid-slide leaves from where it is, and its predecessor keeps leaving", () => {
    const { container, rerender } = open("/programs");
    navigate(rerender, container, "/programs/1");
    const seen = navigate(rerender, container, "/programs/1/edit");

    // /programs/1 turns from coming in to leaving: same element, no restart from the edge.
    expect(seen).toContain("/programs/1 in>out-left");
    expect(seen).not.toContain("/programs/1 added");
    expect(describeLayers(container)).toEqual(["/programs out-left", "/programs/1 out-left", "/programs/1/edit in"]);

    endSlide(layers(container)[0]);
    endSlide(layers(container)[0]);
    expect(describeLayers(container)).toEqual(["/programs/1/edit in"]);
  });

  it("going back to a page that is still leaving makes it the current page again, in flow", () => {
    const { container, rerender } = open("/programs");
    navigate(rerender, container, "/programs/1");
    vi.mocked(consumeNavIntent).mockReturnValue("back");
    navigate(rerender, container, "/programs");

    expect(describeLayers(container)).toEqual(["/programs in", "/programs/1 out-right"]);
    expect(layers(container)[0].style.position).toBe("");
  });

  it("a leaving page whose slide never ends is still removed after the slide time", () => {
    // The browser starts no transition while the app is in the background,
    // and then no transitionend comes: the old page would stay mounted under
    // the new one for good, its timers and polling still running.
    vi.useFakeTimers();
    const { container, rerender } = open("/programs");
    navigate(rerender, container, "/programs/1");
    expect(describeLayers(container)).toEqual(["/programs out-left", "/programs/1 in"]);

    act(() => vi.advanceTimersByTime(200));
    expect(layers(container)).toHaveLength(2);
    act(() => vi.advanceTimersByTime(140));
    expect(describeLayers(container)).toEqual(["/programs/1 in"]);
  });

  it("a cancelled slide removes the leaving page", () => {
    const { container, rerender } = open("/programs");
    navigate(rerender, container, "/programs/1");
    const [old] = layers(container);

    // A transition of the page's content that is cancelled does not count.
    endSlide(old.querySelector("p")!, "transform", "transitioncancel");
    expect(layers(container)).toHaveLength(2);

    endSlide(old, "transform", "transitioncancel");
    expect(describeLayers(container)).toEqual(["/programs/1 in"]);
  });

  it("a cancel because a new slide replaced the running one keeps the page", () => {
    // Left mid-slide, a page's slide in is replaced by its slide out, and the
    // browser reports the replaced one as cancelled.
    const { container, rerender } = open("/programs");
    navigate(rerender, container, "/programs/1");
    navigate(rerender, container, "/programs/1/edit");
    const leaving = layers(container)[1];
    Object.assign(leaving, { getAnimations: () => [{ transitionProperty: "transform" }] });

    endSlide(leaving, "transform", "transitioncancel");
    expect(describeLayers(container)).toEqual(["/programs out-left", "/programs/1 out-left", "/programs/1/edit in"]);
  });

  it("Back during a slide turns both pages around without moving either in the DOM", () => {
    // Moving a node cancels its running transition and restarts the content
    // fade, so the page would snap to rest instead of turning around.
    vi.useFakeTimers();
    const { container, rerender } = open("/programs");
    const first = layers(container)[0];
    navigate(rerender, container, "/programs/1");
    const second = layers(container)[1];

    const parent = first.parentElement!;
    const observer = new MutationObserver(() => {});
    observer.observe(parent, { childList: true });
    act(() => vi.advanceTimersByTime(100));
    vi.mocked(consumeNavIntent).mockReturnValue("back");
    navigate(rerender, container, "/programs");
    const removed = observer.takeRecords().flatMap((r) => Array.from(r.removedNodes));
    observer.disconnect();

    expect(removed).not.toContain(first);
    expect(removed).not.toContain(second);
    expect(layers(container)).toEqual([first, second]);
    expect(describeLayers(container)).toEqual(["/programs in", "/programs/1 out-right"]);

    // The current page is drawn over the one leaving, as before.
    expect(first.style.zIndex).toBe("");
    expect(Number(second.style.zIndex)).toBeLessThan(0);

    // The fallback timer of the slide /programs started out on is gone with it.
    act(() => vi.advanceTimersByTime(1000));
    expect(describeLayers(container)).toEqual(["/programs in"]);
    expect(layers(container)[0]).toBe(first);
  });

  it("pages that leave later are drawn over pages that left before them", () => {
    const { container, rerender } = open("/programs");
    navigate(rerender, container, "/programs/1");
    vi.mocked(consumeNavIntent).mockReturnValue("back");
    navigate(rerender, container, "/programs");
    vi.mocked(consumeNavIntent).mockReturnValue(null);
    navigate(rerender, container, "/programs/2");

    // /programs/1 left first, /programs after it, /programs/2 is the current page.
    const [programs, one, two] = layers(container);
    expect(describeLayers(container)).toEqual(["/programs out-left", "/programs/1 out-right", "/programs/2 in"]);
    expect(Number(one.style.zIndex)).toBeLessThan(Number(programs.style.zIndex));
    expect(Number(programs.style.zIndex)).toBeLessThan(0);
    expect(two.style.zIndex).toBe("");
  });

  it("a page sent away by Back mid-slide leaves from where it stands, not below the page coming back", () => {
    // jsdom has no layout: each in-flow page before an element puts it 100px lower.
    const offsetTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetTop")!;
    Object.defineProperty(HTMLElement.prototype, "offsetTop", {
      configurable: true,
      get(this: HTMLElement) {
        let top = 0;
        for (let s = this.previousElementSibling; s; s = s.previousElementSibling) {
          if ((s as HTMLElement).style.position !== "absolute") top += 100;
        }
        return top;
      },
    });
    try {
      const { container, rerender } = open("/programs");
      navigate(rerender, container, "/programs/1");
      vi.mocked(consumeNavIntent).mockReturnValue("back");
      navigate(rerender, container, "/programs");

      const [back, leaving] = layers(container);
      expect(back.style.position).toBe("");
      expect(leaving.style.position).toBe("absolute");
      expect(leaving.style.top).toBe("0px");
    } finally {
      Object.defineProperty(HTMLElement.prototype, "offsetTop", offsetTop);
    }
  });

  it("the incoming page's own layout effects already see the leaving page out of flow", () => {
    // Its effects measure where its parts sit, and autoFocus scrolls to them:
    // with the old page still in flow above, all of that is one page too low.
    const seen: string[] = [];
    function Probe() {
      useLayoutEffect(() => {
        seen.push(layers(document.body).map((l) => l.style.position || "flow").join(","));
      }, []);
      return null;
    }
    pathname = "/programs";
    const ui = (path: string) => (
      <Ctx.Provider value={{ page: path }}>
        <PageTransition>
          <Slot />
          <Probe />
        </PageTransition>
      </Ctx.Provider>
    );
    const { rerender } = render(ui("/programs"));
    pathname = "/programs/1";
    act(() => rerender(ui("/programs/1")));

    expect(seen).toEqual(["flow", "absolute,flow"]);
  });
});
