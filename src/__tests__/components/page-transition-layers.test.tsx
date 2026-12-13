// @vitest-environment jsdom
import { PageTransition } from "@/components/features/PageTransition";
import { consumeHistoryNav, consumeNavIntent } from "@/lib/utils/nav-intent";
import { act, render } from "@testing-library/react";
import { LayoutRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { useContext } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
function endSlide(el: HTMLElement, propertyName = "transform") {
  const event = new Event("transitionend", { bubbles: true });
  Object.defineProperty(event, "propertyName", { value: propertyName });
  act(() => {
    el.dispatchEvent(event);
  });
}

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

    expect(describeLayers(container)).toEqual(["/programs/1 out-right", "/programs in"]);
    expect(layers(container)[1].style.position).toBe("");
  });
});
