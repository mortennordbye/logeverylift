// @vitest-environment jsdom
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const back = vi.fn();
const replace = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ back, replace, refresh, push: vi.fn(), prefetch: vi.fn() }) }));
const markProgrammaticBack = vi.fn();
vi.mock("@/lib/utils/nav-intent", () => ({ markProgrammaticBack: () => markProgrammaticBack() }));

const MORE = { href: "/more", label: "More" };

/** Puts the browser on `path`, tagged as pushed from `prev` (see nav-history.ts). */
function at(path: string, prev: string | null) {
  window.history.replaceState(prev === null ? null : { __lelPrev: prev }, "", path);
}

/**
 * Clicks `link` and reports whether the app cancelled the browser's own
 * navigation. jsdom cannot navigate, so the default is cancelled afterwards,
 * once the answer is read.
 */
function click(link: HTMLElement): boolean {
  let prevented = false;
  const after = (e: Event) => {
    prevented = e.defaultPrevented;
    e.preventDefault();
  };
  window.addEventListener("click", after, { once: true });
  act(() => {
    fireEvent.click(link);
  });
  return prevented;
}

async function load() {
  return import("@/components/ui/BackLink");
}

beforeEach(() => {
  back.mockClear();
  replace.mockClear();
  refresh.mockClear();
  markProgrammaticBack.mockClear();
});

describe("BackLink", () => {
  it("renders the fallback on the server, so hydration matches", async () => {
    const { BackLink } = await load();
    at("/more/metrics", "/");
    const html = renderToString(<BackLink fallback={MORE} />);
    expect(html).toContain('href="/more"');
    expect(html).toContain(">More<");
  });

  it("names the previous in-app page and pops to it", async () => {
    const { BackLink } = await load();
    at("/more/metrics", "/");
    render(<BackLink fallback={MORE} />);
    const link = screen.getByRole("link", { name: "Back to Home" });
    expect(link.getAttribute("href")).toBe("/more");
    expect(click(link)).toBe(true);
    expect(markProgrammaticBack).toHaveBeenCalledTimes(1);
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("tells a screen reader where Back goes", async () => {
    const { BackLink } = await load();
    at("/more/metrics", "/");
    render(<BackLink fallback={MORE} />);
    expect(screen.getByRole("link", { name: "Back to Home" }).textContent).toBe("Home");
  });

  it("links to the fallback when there is no previous page", async () => {
    const { BackLink } = await load();
    at("/more/metrics", null);
    render(<BackLink fallback={MORE} />);
    const link = screen.getByRole("link", { name: "Back to More" });
    expect(click(link)).toBe(false);
    expect(back).not.toHaveBeenCalled();
    // Still a step back, so the page slides back, not forward.
    expect(markProgrammaticBack).toHaveBeenCalledTimes(1);
  });

  it("does not go back into a form it came from", async () => {
    const { BackLink } = await load();
    at("/seasons/2", "/seasons/new");
    render(<BackLink fallback={{ href: "/cycles", label: "Cycles" }} />);
    expect(click(screen.getByRole("link", { name: "Back to Cycles" }))).toBe(false);
    expect(back).not.toHaveBeenCalled();
  });
});

describe("BackLink inside a workout", () => {
  it("opened from the More page by the Workout tab, goes up to the workout and replaces this entry", async () => {
    const { BackLink } = await load();
    at("/programs/5/workout/exercises/9", "/more");
    render(<BackLink fallback={{ href: "/programs/5/workout", label: "Workout" }} />);
    const link = screen.getByRole("link", { name: "Back to Workout" });
    expect(link.getAttribute("href")).toBe("/programs/5/workout");
    expect(click(link)).toBe(false);
    expect(back).not.toHaveBeenCalled();
  });

  it("decides at the tap, not from the entry the kept page was first shown on", async () => {
    const { BackLink } = await load();
    // Opened from the workout, left for the exercise's own page, and shown
    // again by the Workout tab without a new mount.
    at("/programs/5/workout/exercises/9", "/programs/5/workout");
    render(<BackLink fallback={{ href: "/programs/5/workout", label: "Workout" }} />);
    at("/programs/5/workout/exercises/9", "/exercises/4");
    expect(click(screen.getByRole("link", { name: "Back to Workout" }))).toBe(false);
    expect(back).not.toHaveBeenCalled();
  });
});

describe("useBack", () => {
  it("go() pops when the previous page is in the app", async () => {
    const { useBack } = await load();
    at("/history/4", "/exercises/7");
    const { result } = renderHook(() => useBack({ href: "/history", label: "History" }));
    expect(result.current.label).toBe("Exercise");
    act(() => void result.current.go());
    expect(back).toHaveBeenCalledTimes(1);
    expect(markProgrammaticBack).toHaveBeenCalledTimes(1);
    expect(replace).not.toHaveBeenCalled();
  });

  it("go() resolves once the step back is done, so a save can send its writes after it", async () => {
    const { useBack } = await load();
    at("/history/4", "/exercises/7");
    const { result } = renderHook(() => useBack({ href: "/history", label: "History" }));
    let done = false;
    act(() => void result.current.go().then(() => (done = true)));
    await act(() => Promise.resolve());
    expect(done).toBe(false);
    window.dispatchEvent(new PopStateEvent("popstate"));
    await act(() => Promise.resolve());
    expect(done).toBe(true);
  });

  it("go() replaces with the fallback otherwise, so the page does not stay in history", async () => {
    const { useBack } = await load();
    at("/history/4", null);
    const { result } = renderHook(() => useBack({ href: "/history", label: "History" }));
    act(() => void result.current.go());
    expect(replace).toHaveBeenCalledWith("/history");
    expect(back).not.toHaveBeenCalled();
  });

  it("says where Back goes: the page before with its query, else the fallback", async () => {
    const { useBack } = await load();
    const workout = { href: "/programs/3/workout", label: "Workout" };
    at("/programs/3/workout/exercises/9", "/programs/3/workout?planned=5");
    expect(renderHook(() => useBack(workout)).result.current.to).toBe("/programs/3/workout?planned=5");
    at("/programs/3/workout/exercises/9", null);
    expect(renderHook(() => useBack(workout)).result.current.to).toBe("/programs/3/workout");
  });
});

describe("useReturnTo", () => {
  it("pops back to the target when it is the page before", async () => {
    const { useReturnTo } = await load();
    at("/seasons/2/edit", "/seasons/2");
    const { result } = renderHook(() => useReturnTo());
    act(() => result.current("/seasons/2"));
    expect(markProgrammaticBack).toHaveBeenCalledTimes(1);
    expect(back).toHaveBeenCalledTimes(1);
    expect(replace).not.toHaveBeenCalled();
    // No refresh: it would race the pop and refetch the page being left.
    expect(refresh).not.toHaveBeenCalled();
  });

  it("replaces with the target otherwise", async () => {
    const { useReturnTo } = await load();
    at("/seasons/new", "/cycles");
    const { result } = renderHook(() => useReturnTo());
    act(() => result.current("/seasons/9"));
    expect(replace).toHaveBeenCalledWith("/seasons/9");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(back).not.toHaveBeenCalled();
  });
});

describe("useLeaveDeleted", () => {
  it("steps back past the deleted record's pages", async () => {
    const { useLeaveDeleted } = await load();
    window.history.replaceState({ __lelPrev: "/seasons/5", __lelPrevs: ["/seasons/5", "/cycles"] }, "", "/seasons/5/edit");
    const go = vi.spyOn(window.history, "go").mockImplementation(() => {});
    const { result } = renderHook(() => useLeaveDeleted());
    act(() => result.current("/cycles", ["/seasons/5"]));
    expect(go).toHaveBeenCalledWith(-2);
    expect(markProgrammaticBack).toHaveBeenCalledTimes(1);
    expect(replace).not.toHaveBeenCalled();
    go.mockRestore();
  });

  it("on a cold start, replaces the record's oldest page with the target once the pop lands", async () => {
    const { useLeaveDeleted } = await load();
    window.history.replaceState({ __lelPrev: "/seasons/5", __lelPrevs: ["/seasons/5"] }, "", "/seasons/5/edit");
    const go = vi.spyOn(window.history, "go").mockImplementation(() => {});
    const { result } = renderHook(() => useLeaveDeleted());
    act(() => result.current("/cycles", ["/seasons/5"]));
    expect(go).toHaveBeenCalledWith(-1);
    expect(replace).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(replace).toHaveBeenCalledWith("/cycles");
    go.mockRestore();
  });
});
