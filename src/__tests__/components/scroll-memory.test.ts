// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RESTORE_LIMIT_MS,
  findPageScroller,
  resetScrollMemory,
  restoreScroll,
  saveScroll,
  savedScroll,
} from "@/lib/utils/scroll-memory";

/**
 * Back keeps a list's scroll position (PageTransition). jsdom has no layout,
 * so each box gets its heights by hand. The real pages are covered by
 * e2e/back-keeps-scroll.spec.ts.
 */

function box(parent: HTMLElement, { client, scroll, overflow = "auto" }: { client: number; scroll: number; overflow?: string }) {
  const el = document.createElement("div");
  el.style.overflowY = overflow;
  Object.defineProperty(el, "clientHeight", { configurable: true, value: client });
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: scroll });
  parent.appendChild(el);
  return el;
}

function grow(el: HTMLElement, scroll: number) {
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: scroll });
}

let frames: FrameRequestCallback[] = [];
let now = 0;
const nextFrame = () => {
  const run = frames;
  frames = [];
  for (const f of run) f(now);
};

beforeEach(() => {
  document.body.innerHTML = "";
  resetScrollMemory();
  frames = [];
  now = 0;
  vi.stubGlobal("innerHeight", 800);
  vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => frames.push(f));
  vi.stubGlobal("cancelAnimationFrame", () => {
    frames = [];
  });
  vi.spyOn(performance, "now").mockImplementation(() => now);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("scroll memory", () => {
  it("keeps a position per history entry and path", () => {
    saveScroll("a", "/history", 420);
    expect(savedScroll("a", "/history")).toBe(420);
    expect(savedScroll("b", "/history")).toBeUndefined();
    expect(savedScroll("a", "/programs")).toBeUndefined();
  });

  it("finds the page's scroll area, not a small box or a sheet", () => {
    const layer = document.createElement("div");
    document.body.appendChild(layer);
    box(layer, { client: 60, scroll: 400 });
    const sheet = document.createElement("div");
    sheet.setAttribute("role", "dialog");
    layer.appendChild(sheet);
    box(sheet, { client: 700, scroll: 2000 });
    box(layer, { client: 600, scroll: 600 });
    const page = box(layer, { client: 500, scroll: 3000 });
    expect(findPageScroller(layer)).toBe(page);
  });

  it("restores at once when the list is already tall enough", () => {
    const layer = document.createElement("div");
    document.body.appendChild(layer);
    const list = box(layer, { client: 600, scroll: 3000 });
    restoreScroll(layer, 900);
    expect(list.scrollTop).toBe(900);
    expect(frames).toHaveLength(0);
  });

  it("waits for content that streams in, then restores", () => {
    const layer = document.createElement("div");
    document.body.appendChild(layer);
    const list = box(layer, { client: 600, scroll: 700 });
    restoreScroll(layer, 900);
    expect(list.scrollTop).toBe(0);
    now = 100;
    nextFrame();
    expect(list.scrollTop).toBe(0);
    grow(list, 3000);
    now = 200;
    nextFrame();
    expect(list.scrollTop).toBe(900);
    expect(frames).toHaveLength(0);
  });

  it("never scrolls after the user has touched the page", () => {
    const layer = document.createElement("div");
    document.body.appendChild(layer);
    const list = box(layer, { client: 600, scroll: 700 });
    restoreScroll(layer, 900);
    list.dispatchEvent(new Event("touchstart", { bubbles: true }));
    grow(list, 3000);
    nextFrame();
    expect(list.scrollTop).toBe(0);
  });

  it("gives up after the limit", () => {
    const layer = document.createElement("div");
    document.body.appendChild(layer);
    const list = box(layer, { client: 600, scroll: 700 });
    restoreScroll(layer, 900);
    now = RESTORE_LIMIT_MS + 1;
    nextFrame();
    expect(frames).toHaveLength(0);
    grow(list, 3000);
    nextFrame();
    expect(list.scrollTop).toBe(0);
  });
});
