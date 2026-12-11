import { and, eq, isNull } from "drizzle-orm";
import { athleteThresholds, plannedSessions, programSets, programExercises, programs, trainingCycles, users, workoutSessions } from "../src/db/schema";
import { e2eUser } from "./fixtures/env";
import { testDb } from "./fixtures/reset";
import { insertStepProgram } from "./fixtures/step-program";
import { expect, test } from "./fixtures/test";

/**
 * The coach chat's day card (docs/plans/coach-gaps.md, package 4a). The model
 * is the fake server in scripts/e2e-fake-model.mjs: "ride" in a message makes
 * it read today and propose an easy 40 min ride for today's run. The owner
 * sees the card with the scope line and the watts from their FTP, taps
 * Apply, and today runs a one-day ride while the run program stays. Undo in
 * Changes puts the run back. The browser and the user are in UTC. Made-up
 * thresholds.
 */

const ZONE = "UTC";
test.use({ timezoneId: ZONE });

const dayStr = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function me(parallelIndex: number) {
  const [u] = await testDb().select({ id: users.id }).from(users).where(eq(users.email, e2eUser(parallelIndex).email));
  return u.id;
}

test.afterEach(async ({}, testInfo) => {
  await testDb().update(users).set({ role: "user", enduranceEnabled: false }).where(eq(users.id, await me(testInfo.parallelIndex)));
});

/** Today: a 40 min run in HR zone 2, with FTP and both LTHRs stored. */
async function today(userId: string) {
  const db = testDb();
  await db.delete(workoutSessions).where(eq(workoutSessions.userId, userId));
  await db.delete(trainingCycles).where(eq(trainingCycles.userId, userId));
  await db.insert(athleteThresholds).values([
    { userId, kind: "ftp", value: 200, measuredOn: "2026-10-01", source: "test" },
    { userId, kind: "lthr_bike", value: 160, measuredOn: "2026-10-01", source: "test" },
    { userId, kind: "lthr_run", value: 170, measuredOn: "2026-10-01", source: "test" },
  ]);
  const run = await insertStepProgram(db, userId, {
    v: 2,
    sport: "run",
    name: "Run aerobic",
    steps: [
      { type: "warmup", end: { type: "time", seconds: 300 }, target: { metric: "hr", anchor: "lthr", zone: 1 } },
      { type: "work", end: { type: "time", seconds: 1800 }, target: { metric: "hr", anchor: "lthr", zone: 2 } },
      { type: "cooldown", end: { type: "time", seconds: 300 }, target: { metric: "hr", anchor: "lthr", zone: 1 } },
    ],
  });
  const [cycle] = await db
    .insert(trainingCycles)
    .values({ userId, name: "Tri block", durationWeeks: 4, status: "active", startDate: dayStr(-7), sessionsGeneratedAt: new Date() })
    .returning();
  const [s] = await db.insert(plannedSessions).values({ userId, cycleId: cycle.id, date: dayStr(0), programId: run }).returning();
  return { run, session: s };
}

const runSets = async (programId: number) =>
  testDb()
    .select({ set: programSets })
    .from(programSets)
    .innerJoin(programExercises, eq(programExercises.id, programSets.programExerciseId))
    .where(and(eq(programExercises.programId, programId), isNull(programSets.deletedAt)));

test("the owner gets a ride for today on a card, applies it for that day only, and undoes it", async ({ page, context }, testInfo) => {
  const userId = await me(testInfo.parallelIndex);
  await testDb().update(users).set({ role: "admin", enduranceEnabled: true, timeZone: ZONE }).where(eq(users.id, userId));
  // Better Auth caches the session, role included, in a cookie; drop it so the new role is read.
  await context.clearCookies({ name: /session_data/ });
  const { run, session } = await today(userId);
  const setsBefore = await runSets(run);

  await page.goto("/more/ai-coach/chat");
  // The chat loads the saved conversation first; typing before that is lost.
  await expect(page.getByTestId("coach-chat-cost")).toHaveText(/^This month \$\d+\.\d\d of/);
  await page.getByRole("textbox", { name: "Message" }).fill("I forgot my running shoes. Can I ride?");
  await page.getByRole("button", { name: "Send" }).click();

  const card = page.getByTestId("coach-chat-card");
  await expect(card).toContainText("Run aerobic on");
  await expect(card).toContainText("becomes Easy ride Z2");
  await expect(card.getByTestId("card-scope")).toHaveText("This day only. The program and other days stay.");
  // The card keeps ranges and units in one piece with no-break characters.
  await expect(card.getByTestId("card-steps")).toContainText(/120.144\sW\s·\sHR\s130.143\s·\s80.90\srpm/);
  await expect(card.getByTestId("card-data")).toContainText("From FTP 200 W (1 Oct)");
  // A proposal changes nothing.
  expect((await testDb().select().from(plannedSessions).where(eq(plannedSessions.id, session.id)))[0].programId).toBe(run);

  await card.getByRole("button", { name: "Apply" }).click();
  await expect(card).toContainText("Applied");
  const [after] = await testDb().select().from(plannedSessions).where(eq(plannedSessions.id, session.id));
  expect(after.programId).not.toBe(run);
  expect(after.label).toBe("Easy ride Z2");
  const [copy] = await testDb().select().from(programs).where(eq(programs.id, after.programId!));
  expect(copy).toMatchObject({ name: "Easy ride Z2", forPlannedSessionId: session.id });
  // The run program is the same as before.
  expect(await runSets(run)).toEqual(setsBefore);

  await card.getByRole("link", { name: "Undo in Changes" }).click();
  const set = page.getByTestId("change-set").filter({ hasText: "Coach chat" });
  await set.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: "Undo", exact: true }).last().click();
  await expect.poll(async () => (await testDb().select().from(plannedSessions).where(eq(plannedSessions.id, session.id)))[0].programId).toBe(run);
});
