// @vitest-environment jsdom
import { BottomNav } from "@/components/ui/bottom-nav";
import { act, render, screen } from "@testing-library/react";
import { liveFriendsBadge } from "@/lib/utils/friends-news";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The tab bar marks the tab of the page the user is on. */

const nav = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));
vi.mock("@/contexts/workout-session-context", () => ({ useWorkoutSession: () => null }));
const news = vi.hoisted(() => ({ count: 0, items: [] as { at: string; text: string }[] }));
vi.mock("@/lib/actions/friends", () => ({ getFriendsNews: vi.fn(async () => ({ success: true, data: news })) }));
const toast = vi.hoisted(() => ({ showToast: vi.fn(), open: false }));
vi.mock("@/contexts/toast-context", () => {
  const value = { showToast: toast.showToast, isToastOpen: () => toast.open };
  return { useToast: () => value };
});

const marked = () => screen.getAllByRole("link").filter((l) => l.getAttribute("aria-current") === "page").map((l) => l.textContent);

describe("the active tab", () => {
  it.each(["/cycles", "/cycles/12", "/seasons/7", "/seasons/7/history"])("is Plan on %s", (path) => {
    nav.pathname = path;
    render(<BottomNav />);
    expect(marked()).toEqual(["Plan"]);
  });

  it("is More on a More page", () => {
    nav.pathname = "/more/metrics";
    render(<BottomNav />);
    expect(marked()).toEqual(["More"]);
  });
});

describe("tap feedback", () => {
  it("uses :active, never a hover colour that stays on a touch screen (J2-13)", () => {
    nav.pathname = "/cycles";
    render(<BottomNav />);
    for (const link of screen.getAllByRole("link")) {
      expect(link.className).not.toMatch(/hover:/);
    }
    const programs = screen.getAllByRole("link").find((l) => l.textContent === "Programs")!;
    expect(programs.className).toContain("active:text-foreground");
  });
});

describe("hidden", () => {
  // /welcome?lang=no is served /welcome/no (src/middleware.ts): the server
  // renders that path and the browser hydrates /welcome, so both must hide it
  // or hydration fails.
  it.each(["/welcome", "/welcome/no", "/login"])("on %s", (path) => {
    nav.pathname = path;
    const { container } = render(<BottomNav />);
    expect(container.innerHTML).toBe("");
  });
});

describe("news from friends", () => {
  const KRISS = { at: "2026-12-22T17:48:46.342Z", text: "Kriss reacted 💪 to Bike tempo" };
  const NUDGE = { at: "2026-12-22T17:50:00.000Z", text: "Kriss nudged you" };
  const open = async (path = "/") => {
    nav.pathname = path;
    const view = render(<BottomNav />);
    await act(async () => {});
    return view;
  };

  beforeEach(() => {
    localStorage.clear();
    toast.showToast.mockClear();
    toast.open = false;
    Object.assign(news, { count: 1, items: [KRISS] });
  });

  it("is told once, with a way to Friends", async () => {
    (await open()).unmount();
    expect(toast.showToast).toHaveBeenCalledExactlyOnceWith({ message: KRISS.text, link: { label: "View", href: "/more/friends" } });
    await open();
    expect(toast.showToast).toHaveBeenCalledTimes(1);
  });

  it("tells only what is new since, and counts when there is more than one", async () => {
    (await open()).unmount();
    Object.assign(news, { count: 2, items: [NUDGE, KRISS] });
    (await open()).unmount();
    expect(toast.showToast).toHaveBeenLastCalledWith(expect.objectContaining({ message: NUDGE.text }));
    localStorage.clear();
    await open();
    expect(toast.showToast).toHaveBeenLastCalledWith(expect.objectContaining({ message: "2 new from friends" }));
  });

  it("does not take the place of a message on screen, and is told at the next check", async () => {
    toast.open = true;
    (await open()).unmount();
    expect(toast.showToast).not.toHaveBeenCalled();
    toast.open = false;
    await open();
    expect(toast.showToast).toHaveBeenCalledTimes(1);
  });

  it("waits until the user leaves the workout", async () => {
    const view = await open("/programs/1/workout/exercises/2/sets/3");
    expect(toast.showToast).not.toHaveBeenCalled();
    nav.pathname = "/";
    view.rerender(<BottomNav />);
    await act(async () => {});
    expect(toast.showToast).toHaveBeenCalledTimes(1);
  });

  it("is not told on the Friends page", async () => {
    await open("/more/friends");
    expect(toast.showToast).not.toHaveBeenCalled();
  });

  it("gives More's row the count that was read last", async () => {
    (await open("/more")).unmount();
    expect(liveFriendsBadge()).toBe(1);
    await open("/more/friends");
    expect(liveFriendsBadge()).toBeNull();
  });
});
