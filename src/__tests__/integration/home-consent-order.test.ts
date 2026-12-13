/**
 * Home sends a user who has not accepted the current terms to /consent before
 * it writes anything. The stale workout sweep (closeStaleOpenSessions) learns
 * weight stacks from the session's sets, which processes health data, so it
 * must not run first. A speed change once ran the two at the same time.
 */

import Home from "@/app/page";
import { db } from "@/db";
import { workoutSessions } from "@/db/schema";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createSession, createUser } from "./factories";
import { asUser } from "./setup";

describe("home for a user who must accept the terms", () => {
  it("redirects before it closes a stale workout", async () => {
    const me = (await createUser({ timeZone: "UTC" })).id;
    asUser(me);
    const stale = await createSession(me, null, { startTime: new Date(Date.now() - 11 * 60 * 60 * 1000) });

    await expect(Home()).rejects.toThrow(/NEXT_REDIRECT/);

    const [row] = await db.select().from(workoutSessions).where(eq(workoutSessions.id, stale.id));
    expect(row.isCompleted).toBe(false);
  });
});
