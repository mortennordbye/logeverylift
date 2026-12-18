// @vitest-environment jsdom
import { PressPrefetch } from "@/components/features/PressPrefetch";
import { SCROLL_CATCH_MS, pressedScreen } from "@/lib/utils/press-prefetch";
import { fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A press on a link, or on a control that navigates in code, loads its screen
 * in full while the finger is down. A press on another control, and a touch
 * that stops a scroll, load nothing.
 */

type Options = { kind: string };
const router = vi.hoisted(() => ({ prefetch: vi.fn<(href: string, options?: Options) => void>() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

// jsdom has no PointerEvent; without one, fireEvent.pointer* drops isPrimary and button.
if (typeof window.PointerEvent === "undefined") {
  (window as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent = class extends MouseEvent {
    isPrimary: boolean;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.isPrimary = init.isPrimary ?? false;
    }
  };
}

const here = { href: "http://app.test/programs/3/workout?planned=5" };

function dom(html: string) {
  document.body.innerHTML = html;
  return (selector: string) => document.querySelector(selector)!;
}

describe("pressedScreen", () => {
  it("is the href of a link, with its query", () => {
    const $ = dom('<a href="/history/7?tab=sets"><span class="label">Session</span></a>');
    expect(pressedScreen($(".label"), here)).toBe("/history/7?tab=sets");
  });

  it("is the data-prefetch-href of a control that navigates in code", () => {
    const $ = dom('<div data-prefetch-href="/programs/3/workout/exercises/9/sets/4"><p class="reps">8 reps</p></div>');
    expect(pressedScreen($(".reps"), here)).toBe("/programs/3/workout/exercises/9/sets/4");
  });

  it("is none for a control inside a row that navigates: the log toggle of a set row", () => {
    const $ = dom('<div data-prefetch-href="/sets/4"><button aria-label="Log set 1"><svg class="icon"></svg></button></div>');
    expect(pressedScreen($(".icon"), here)).toBeNull();
  });

  it("is none for a link that leaves the app, opens a tab or a download, or reads an API", () => {
    const $ = dom(`
      <a id="out" href="https://example.com/x">x</a>
      <a id="tab" href="/privacy" target="_blank">x</a>
      <a id="file" href="/export.json" download>x</a>
      <a id="api" href="/api/export">x</a>
      <a id="mail" href="mailto:a@b.c">x</a>`);
    for (const id of ["out", "tab", "file", "api", "mail"]) expect(pressedScreen($(`#${id}`), here), id).toBeNull();
  });

  it("is none for the page on screen, and for a press on no control", () => {
    const $ = dom('<a id="self" href="/programs/3/workout?planned=5#top">x</a><p id="text">x</p>');
    expect(pressedScreen($("#self"), here)).toBeNull();
    expect(pressedScreen($("#text"), here)).toBeNull();
  });

  it("is none for a control that opts out with an empty data-prefetch-href", () => {
    const $ = dom('<a href="/history" data-prefetch-href="">x</a>');
    expect(pressedScreen($("a"), here)).toBeNull();
  });
});

describe("PressPrefetch", () => {
  let now = 0;
  beforeEach(() => {
    router.prefetch.mockClear();
    now = 10_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  const press = (el: Element) => fireEvent.pointerDown(el, { isPrimary: true, button: 0 });

  it("loads the pressed link's screen in full", () => {
    render(<PressPrefetch />);
    const $ = dom('<a href="/more/metrics">Progress</a>');
    press($("a"));
    expect(router.prefetch.mock.calls).toEqual([["/more/metrics", { kind: "full" }]]);
  });

  it("loads nothing for a touch that stops a scroll", () => {
    render(<PressPrefetch />);
    const $ = dom('<div id="list"><a href="/history/7">x</a></div>');
    fireEvent.scroll($("#list"));
    now += SCROLL_CATCH_MS - 1;
    press($("a"));
    expect(router.prefetch).not.toHaveBeenCalled();
    now += 2;
    press($("a"));
    expect(router.prefetch).toHaveBeenCalledTimes(1);
  });

  it("loads nothing for a second finger or another mouse button", () => {
    render(<PressPrefetch />);
    const $ = dom('<a href="/history">x</a>');
    fireEvent.pointerDown($("a"), { isPrimary: false, button: 0 });
    fireEvent.pointerDown($("a"), { isPrimary: true, button: 2 });
    expect(router.prefetch).not.toHaveBeenCalled();
  });

  it("loads nothing offline or with Data Saver on", () => {
    render(<PressPrefetch />);
    const $ = dom('<a href="/history">x</a>');
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    press($("a"));
    Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
    Object.defineProperty(navigator, "connection", { value: { saveData: true }, configurable: true });
    press($("a"));
    expect(router.prefetch).not.toHaveBeenCalled();
    Object.defineProperty(navigator, "connection", { value: undefined, configurable: true });
  });
});
