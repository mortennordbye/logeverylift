// @vitest-environment jsdom
import { useSubmitLock } from "@/components/features/use-submit-lock";
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ pathname: "/sets/1" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));

it("stays locked on its page, and is free again once the page has left", () => {
  const { result, rerender } = renderHook(() => useSubmitLock());
  act(() => expect(result.current.lock()).toBe(true));
  rerender();
  expect(result.current.busy).toBe(true);
  expect(result.current.lock()).toBe(false);

  // The page slides out, and is opened again before it is gone.
  nav.pathname = "/sets";
  rerender();
  nav.pathname = "/sets/1";
  rerender();
  expect(result.current.busy).toBe(false);
  act(() => expect(result.current.lock()).toBe(true));
});
