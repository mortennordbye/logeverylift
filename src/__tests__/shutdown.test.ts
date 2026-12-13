import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const end = vi.fn<() => Promise<void>>();
vi.mock("@/db", () => ({ pool: { end: () => end() } }));

import { runShutdown, stopOnShutdown } from "@/lib/shutdown";

describe("shutdown", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    end.mockReset().mockResolvedValue();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // A loop that runs after the pool has ended logs "Cannot use a pool after
  // calling end on the pool" on every deploy ([ridePush] loop failed).
  it("stops the background loops before it ends the database pool", async () => {
    const tick = vi.fn();
    stopOnShutdown(setInterval(tick, 5_000));
    end.mockImplementation(async () => {
      vi.advanceTimersByTime(60_000);
    });

    await runShutdown("SIGTERM");

    expect(end).toHaveBeenCalledTimes(1);
    expect(tick).not.toHaveBeenCalled();
  });
});
