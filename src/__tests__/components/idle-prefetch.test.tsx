// @vitest-environment jsdom
import { IdlePrefetch, REPREFETCH_GAP_MS } from "@/components/features/IdlePrefetch";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The workout screen warms its exercise routes, the next ones in full. A
 * Server Action that revalidates makes the router drop every prefetch and
 * call each prefetch's onInvalidate; the routes are then prefetched again
 * once the drops have been quiet for the gap.
 */

type Options = { kind: string; onInvalidate?: () => void };
const router = vi.hoisted(() => ({ prefetch: vi.fn<(href: string, options?: Options) => void>() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const calls = () => router.prefetch.mock.calls.map(([href, o]) => `${href} ${o?.kind}`);
/** What the router does on a revalidating action: every listener, once. */
function dropAll() {
  const listeners = router.prefetch.mock.calls.map(([, o]) => o?.onInvalidate);
  router.prefetch.mockClear();
  act(() => listeners.forEach((l) => l?.()));
}

beforeEach(() => {
  vi.useFakeTimers();
  router.prefetch.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("IdlePrefetch", () => {
  it("prefetches the next routes in full and the rest as the router's default", async () => {
    render(<IdlePrefetch paths={["/a", "/b", "/c"]} full={["/a", "/b"]} />);
    await act(() => vi.advanceTimersByTimeAsync(5));
    // Last to first: the router loads the newest prefetch first.
    expect(calls()).toEqual(["/c auto", "/b full", "/a full"]);
  });

  it("with startAfterMs, asks that long after the screen mounts, without waiting for idle time", async () => {
    // A phone busy past the first second: no idle time comes.
    const idle = vi.fn();
    Object.defineProperty(window, "requestIdleCallback", { configurable: true, value: idle });
    try {
      render(<IdlePrefetch paths={["/a"]} full={["/a"]} />);
      render(<IdlePrefetch paths={["/b"]} full={["/b"]} startAfterMs={0} />);
      render(<IdlePrefetch paths={["/c"]} full={["/c"]} startAfterMs={300} />);
      await act(() => vi.advanceTimersByTimeAsync(5));
      expect(calls()).toEqual(["/b full"]);
      await act(() => vi.advanceTimersByTimeAsync(300));
      expect(calls()).toEqual(["/b full", "/c full"]);
      expect(idle).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, "requestIdleCallback", { configurable: true, value: undefined });
    }
  });

  it("prefetches each route again after the router drops it", async () => {
    render(<IdlePrefetch paths={["/a", "/b"]} full={["/a"]} />);
    await act(() => vi.advanceTimersByTimeAsync(5));
    dropAll();
    await act(() => vi.advanceTimersByTimeAsync(REPREFETCH_GAP_MS + 5));
    expect(calls()).toEqual(["/b auto", "/a full"]);

    // The listeners of the new prefetches are live too.
    dropAll();
    await act(() => vi.advanceTimersByTimeAsync(REPREFETCH_GAP_MS + 5));
    expect(calls()).toEqual(["/b auto", "/a full"]);
  });

  it("waits until the drops have been quiet, so the drops of one tap cost one round", async () => {
    render(<IdlePrefetch paths={["/a"]} full={["/a"]} />);
    await act(() => vi.advanceTimersByTimeAsync(REPREFETCH_GAP_MS + 5));
    const listener = router.prefetch.mock.calls[0][1]!.onInvalidate!;
    dropAll();
    await act(() => vi.advanceTimersByTimeAsync(REPREFETCH_GAP_MS / 2));
    // A second save of the same tap: the router calls a listener only once,
    // and the round for the first drop has not run yet.
    act(() => listener());
    await act(() => vi.advanceTimersByTimeAsync(REPREFETCH_GAP_MS - 10));
    expect(calls()).toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(20));
    expect(calls()).toEqual(["/a full"]);
  });

  it("waits like a drop when the next routes change", async () => {
    const { rerender } = render(<IdlePrefetch paths={["/a", "/b"]} full={["/a"]} />);
    await act(() => vi.advanceTimersByTimeAsync(REPREFETCH_GAP_MS + 5));
    router.prefetch.mockClear();
    rerender(<IdlePrefetch paths={["/a", "/b"]} full={["/b"]} />);
    await act(() => vi.advanceTimersByTimeAsync(REPREFETCH_GAP_MS - 10));
    expect(calls()).toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(20));
    expect(calls()).toEqual(["/b full", "/a auto"]);
  });

  it("does nothing on a drop after it is gone", async () => {
    const { unmount } = render(<IdlePrefetch paths={["/a"]} full={["/a"]} />);
    await act(() => vi.advanceTimersByTimeAsync(5));
    unmount();
    dropAll();
    await act(() => vi.advanceTimersByTimeAsync(REPREFETCH_GAP_MS * 2));
    expect(calls()).toEqual([]);
  });

  it("does nothing with Data Saver on", async () => {
    Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true } });
    try {
      render(<IdlePrefetch paths={["/a"]} full={["/a"]} />);
      await act(() => vi.advanceTimersByTimeAsync(REPREFETCH_GAP_MS));
      expect(calls()).toEqual([]);
    } finally {
      Object.defineProperty(navigator, "connection", { configurable: true, value: undefined });
    }
  });
});
