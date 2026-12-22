// @vitest-environment jsdom
import { ForegroundRefresh } from "@/components/features/ForegroundRefresh";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A return to the app after a minute away refetches the page, so a change made
 * elsewhere (another phone, the coach over MCP, a Garmin import) shows. Not on
 * a live workout page and not while the user types: the timers and the fields
 * there must not get new props mid-set. e2e/router-cache.spec.ts walks it in a
 * browser.
 */

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

let visibility: DocumentVisibilityState = "visible";

function setVisibility(v: DocumentVisibilityState) {
  visibility = v;
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

/** Hide the app, let `ms` pass, show it again. */
function away(ms: number) {
  setVisibility("hidden");
  vi.setSystemTime(Date.now() + ms);
  setVisibility("visible");
}

beforeEach(() => {
  vi.useFakeTimers();
  refresh.mockReset();
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  window.history.replaceState(null, "", "/programs");
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("ForegroundRefresh", () => {
  it("refetches after a minute away", () => {
    render(<ForegroundRefresh />);
    away(60_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does nothing after a short switch away", () => {
    render(<ForegroundRefresh />);
    away(59_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refetches the Friends page after any time away: a tapped push only brings it to the front", () => {
    window.history.replaceState(null, "", "/more/friends");
    render(<ForegroundRefresh />);
    away(5_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does nothing on a visible event without a hidden one before it", () => {
    render(<ForegroundRefresh />);
    vi.setSystemTime(Date.now() + 120_000);
    setVisibility("visible");
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each([
    "/programs/4/workout",
    "/programs/4/workout/exercises/9",
    "/programs/4/workout/exercises/9/sets/12",
    "/programs/4/workout/finish",
    "/planned/3/play",
    "/planned/3/pool",
  ])("never refetches a live workout page (%s)", (path) => {
    window.history.replaceState(null, "", path);
    render(<ForegroundRefresh />);
    away(10 * 60_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("never refetches while a field has the keyboard", () => {
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    render(<ForegroundRefresh />);
    away(10 * 60_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  // Review of #341: a form that copies its props into state lost its edits
  // when a return refetched it. Only overview pages without forms refetch.
  it.each(["/planned/3/results", "/settings", "/programs/4", "/more/account", "/seasons/2/edit"])(
    "never refetches a page that is not an overview (%s)",
    (path) => {
      window.history.replaceState(null, "", path);
      render(<ForegroundRefresh />);
      away(10 * 60_000);
      expect(refresh).not.toHaveBeenCalled();
    },
  );

  it.each(["/", "/week", "/programs", "/history", "/cycles", "/more/metrics"])("refetches the overview %s", (path) => {
    window.history.replaceState(null, "", path);
    render(<ForegroundRefresh />);
    away(60_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  // A refetch that fails turns into a full browser navigation: offline, that
  // replaced the page with the browser's offline screen.
  it("does nothing while offline", () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    render(<ForegroundRefresh />);
    away(10 * 60_000);
    expect(refresh).not.toHaveBeenCalled();
    online.mockRestore();
  });

  // The home-screen app on iOS does not always send visibilitychange on
  // return; pageshow and focus come instead.
  it("also counts a return seen only as blur and focus", () => {
    render(<ForegroundRefresh />);
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    vi.setSystemTime(Date.now() + 2 * 60_000);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("refetches once when visibilitychange and focus both mark the return", () => {
    render(<ForegroundRefresh />);
    setVisibility("hidden");
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    vi.setSystemTime(Date.now() + 2 * 60_000);
    setVisibility("visible");
    act(() => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new PageTransitionEvent("pageshow"));
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
