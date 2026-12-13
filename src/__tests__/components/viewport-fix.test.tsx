// @vitest-environment jsdom
import { ViewportFix } from "@/components/features/ViewportFix";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The scroll reset exists for the iOS keyboard, which only editable fields open.
 * Run on every focusout, it also moved the page while a button was being pressed:
 * pressing Save moved focus off the last button, the page jumped, the release
 * landed elsewhere, and no click fired.
 */

const blur = (el: HTMLElement) => {
  document.body.appendChild(el);
  el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
};

describe("ViewportFix on focusout", () => {
  let scrollTo: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
      fn(0);
      return 0;
    });
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: Object.assign(new EventTarget(), { height: 800, offsetTop: 0 }),
    });
    scrollTo = vi.fn();
    window.scrollTo = scrollTo as unknown as typeof window.scrollTo;
    render(<ViewportFix />);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it.each(["button", "a", "div"])("leaves the page alone when a %s loses focus", (tag) => {
    blur(document.createElement(tag));
    vi.advanceTimersByTime(400);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("leaves the page alone when a non-typing input loses focus", () => {
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    blur(checkbox);
    vi.advanceTimersByTime(400);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it.each(["input", "textarea", "select"])("resets the page when a %s loses focus", (tag) => {
    blur(document.createElement(tag));
    vi.advanceTimersByTime(400);
    expect(scrollTo).toHaveBeenCalled();
  });

  it("waits for a press to finish before moving the page", () => {
    document.dispatchEvent(new Event("pointerdown"));
    blur(document.createElement("textarea"));
    vi.advanceTimersByTime(400);
    expect(scrollTo).not.toHaveBeenCalled();
    document.dispatchEvent(new Event("pointerup"));
    // Not straight away: iOS can deliver the click just after the release.
    vi.advanceTimersByTime(50);
    expect(scrollTo).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(scrollTo).toHaveBeenCalled();
  });

  it("holds every reset until the click has had time to land", () => {
    document.dispatchEvent(new Event("pointerdown"));
    blur(document.createElement("textarea"));
    vi.advanceTimersByTime(290);
    document.dispatchEvent(new Event("pointerup"));
    // The focusout's own 300 ms follow-up falls inside this window.
    vi.advanceTimersByTime(50);
    expect(scrollTo).not.toHaveBeenCalled();
    window.visualViewport!.dispatchEvent(new Event("scroll"));
    expect(scrollTo).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(scrollTo).toHaveBeenCalled();
  });

  it("a second press keeps holding resets back", () => {
    document.dispatchEvent(new Event("pointerdown"));
    blur(document.createElement("textarea"));
    document.dispatchEvent(new Event("pointerup"));
    vi.advanceTimersByTime(50);
    document.dispatchEvent(new Event("pointerdown"));
    vi.advanceTimersByTime(200);
    expect(scrollTo).not.toHaveBeenCalled();
    document.dispatchEvent(new Event("pointerup"));
    vi.advanceTimersByTime(150);
    expect(scrollTo).toHaveBeenCalled();
  });

  it("gives up waiting when the release never arrives", () => {
    document.dispatchEvent(new Event("pointerdown"));
    blur(document.createElement("textarea"));
    vi.advanceTimersByTime(1200);
    expect(scrollTo).toHaveBeenCalled();
  });

  it("does not keep waiting when the press turned into a scroll", () => {
    document.dispatchEvent(new Event("pointerdown"));
    blur(document.createElement("textarea"));
    document.dispatchEvent(new Event("pointercancel"));
    vi.advanceTimersByTime(150);
    expect(scrollTo).toHaveBeenCalled();
  });

  it("resets the page when a contenteditable loses focus", () => {
    const el = document.createElement("div");
    el.setAttribute("contenteditable", "true");
    blur(el);
    vi.advanceTimersByTime(400);
    expect(scrollTo).toHaveBeenCalled();
  });
});

/**
 * On iOS the visual viewport can resize before the keyboard is fully open, and
 * then not again. A height read at that first resize is too small, so the field
 * was lifted too little and stayed half behind the keyboard.
 */
describe("ViewportFix keyboard height", () => {
  let vv: EventTarget & { height: number; offsetTop: number };
  let scrollBy: ReturnType<typeof vi.fn>;
  let input: HTMLInputElement;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
      fn(0);
      return 0;
    });
    vi.stubGlobal("innerHeight", 800);
    vv = Object.assign(new EventTarget(), { height: 800, offsetTop: 0 });
    Object.defineProperty(window, "visualViewport", { configurable: true, value: vv });
    window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;

    const list = document.createElement("div");
    list.style.overflowY = "auto";
    scrollBy = vi.fn();
    list.scrollBy = scrollBy as unknown as typeof list.scrollBy;
    input = document.createElement("input");
    input.getBoundingClientRect = () => ({ top: 650, bottom: 700 }) as DOMRect;
    list.appendChild(input);
    document.body.appendChild(list);
    render(<ViewportFix />);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
    document.documentElement.style.removeProperty("--kb-height");
  });

  const kbVar = () => document.documentElement.style.getPropertyValue("--kb-height");

  it("uses the final height when the keyboard grows after the last resize", () => {
    input.focus();
    vv.height = 600; // keyboard partly open: 200 px
    vv.dispatchEvent(new Event("resize"));
    vi.advanceTimersByTime(200);
    vv.height = 450; // fully open: 350 px, and no resize event
    vi.advanceTimersByTime(300);

    expect(kbVar()).toBe("350px");
    // The field's bottom (700) goes 16 px above the keyboard top (450).
    expect(scrollBy).toHaveBeenLastCalledWith({ top: 266, behavior: "smooth" });
  });

  it("lifts a field that gets focus while the keyboard is already open", () => {
    vv.height = 450;
    input.focus();
    vi.advanceTimersByTime(300);

    expect(kbVar()).toBe("350px");
    expect(scrollBy).toHaveBeenLastCalledWith({ top: 266, behavior: "smooth" });
  });

  it("does not move a field that is already above the keyboard", () => {
    input.getBoundingClientRect = () => ({ top: 100, bottom: 150 }) as DOMRect;
    input.focus();
    vv.height = 450;
    vv.dispatchEvent(new Event("resize"));
    vi.advanceTimersByTime(400);

    expect(scrollBy).not.toHaveBeenCalled();
  });
});
