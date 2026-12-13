/**
 * The pool keeps idle connections open, so the first query after a pause does
 * not wait for a new connection (in prod 40 to 120 ms each, several per page).
 * An idle connection can then break (a database restart or failover): the pool
 * reports it as an "error" event, and without a listener Node ends the process.
 */

import { pool } from "@/db";
import { describe, expect, it, vi } from "vitest";

describe("database pool", () => {
  it("keeps connections open through a pause", () => {
    expect(pool.options.min).toBeGreaterThanOrEqual(2);
    expect(pool.options.idleTimeoutMillis).toBeGreaterThanOrEqual(10 * 60_000);
    // Scripts that never call pool.end() still exit.
    expect(pool.options.allowExitOnIdle).toBe(true);
    // An idle connection the network dropped is found, not waited on.
    expect(pool.options.keepAlive).toBe(true);
  });

  it("is one pool across module reloads outside production", async () => {
    vi.resetModules();
    const again = await import("@/db");
    expect(again.pool).toBe(pool);
  });

  it("survives a broken idle connection", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const client = await pool.connect();
    client.release();
    expect(() => client.emit("error", new Error("terminating connection"))).not.toThrow();
    expect(log).toHaveBeenCalledWith("[db] idle connection failed", "terminating connection");
    log.mockRestore();
    // The pool still answers.
    const { rows } = await pool.query("select 1 as one");
    expect(rows[0].one).toBe(1);
  });
});
