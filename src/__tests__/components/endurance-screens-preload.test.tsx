// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The workout page loads the bike and run screens' chunks in idle time, so
 * the first open of a bike or run exercise does not wait for them
 * (EnduranceScreensPreload.tsx). The mocked modules count how often each
 * sport's chunk is loaded.
 */
const loaded = vi.hoisted(() => ({ bike: 0, run: 0 }));
vi.mock("@/components/features/bike/screens", () => {
  loaded.bike++;
  return {};
});
vi.mock("@/components/features/run/screens", () => {
  loaded.run++;
  return {};
});

const idle = vi.fn((cb: IdleRequestCallback) => {
  cb({ didTimeout: false, timeRemaining: () => 50 });
  return 1;
});

async function preload() {
  // A fresh module each test: the component remembers which sports it started.
  vi.resetModules();
  return (await import("@/components/features/EnduranceScreensPreload")).EnduranceScreensPreload;
}

/** Lets the mocked import() calls settle. */
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  loaded.bike = 0;
  loaded.run = 0;
  idle.mockClear();
  window.requestIdleCallback = idle as unknown as typeof window.requestIdleCallback;
  window.cancelIdleCallback = vi.fn();
});

afterEach(() => {
  Reflect.deleteProperty(navigator, "connection");
});

describe("EnduranceScreensPreload", () => {
  it("loads nothing for a strength-only workout", async () => {
    const Preload = await preload();
    render(<Preload sports={[]} />);
    await settle();
    expect(idle).not.toHaveBeenCalled();
    expect(loaded).toEqual({ bike: 0, run: 0 });
  });

  it("loads only the sports the workout has, once", async () => {
    const Preload = await preload();
    const { rerender, unmount } = render(<Preload sports={["bike", "bike"]} />);
    await settle();
    expect(loaded).toEqual({ bike: 1, run: 0 });
    expect(idle).toHaveBeenCalledTimes(1);

    rerender(<Preload sports={["bike"]} />);
    unmount();
    render(<Preload sports={["bike"]} />);
    await settle();
    expect(idle).toHaveBeenCalledTimes(1);

    render(<Preload sports={["bike", "run"]} />);
    await settle();
    expect(loaded).toEqual({ bike: 1, run: 1 });
    expect(idle).toHaveBeenCalledTimes(2);
  });

  it("loads nothing with Data Saver on", async () => {
    Object.defineProperty(navigator, "connection", { value: { saveData: true }, configurable: true });
    const Preload = await preload();
    render(<Preload sports={["bike", "run"]} />);
    await settle();
    expect(idle).not.toHaveBeenCalled();
    expect(loaded).toEqual({ bike: 0, run: 0 });
  });

  it("loads nothing on a 2g connection", async () => {
    Object.defineProperty(navigator, "connection", { value: { effectiveType: "slow-2g" }, configurable: true });
    const Preload = await preload();
    render(<Preload sports={["run"]} />);
    await settle();
    expect(idle).not.toHaveBeenCalled();
    expect(loaded).toEqual({ bike: 0, run: 0 });
  });
});
