import { and, eq } from "drizzle-orm";
import { coachProposals, planRevisions, plannedSessions, programs, trainingCycles, users, workoutSessions } from "../src/db/schema";
import { e2eUser } from "./fixtures/env";
import { testDb } from "./fixtures/reset";
import { expect, test } from "./fixtures/test";

/**
 * The adaptive coach's card on Home (docs/plans/adaptive-coach.md, section 3,
 * steps 6 and 7). An open proposal shows as a card for the owner (an admin,
 * with the API key set); the sheet lists the changes ticked, Accept writes
 * the ticked ones as the assistant and the card goes. A normal user sees no
 * card. The browser and the user are in UTC.
 */

const ZONE = "UTC";
test.use({ timezoneId: ZONE });

function dayStr(offset: number): string {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
}

async function me(parallelIndex: number) {
  const [u] = await testDb().select({ id: users.id }).from(users).where(eq(users.email, e2eUser(parallelIndex).email));
  return u.id;
}

test.afterEach(async ({}, testInfo) => {
  await testDb().update(users).set({ role: "user", enduranceEnabled: false }).where(eq(users.id, await me(testInfo.parallelIndex)));
});

/** Two easy runs, tomorrow and the day after, and an open proposal about them. */
async function setup(userId: string) {
  const db = testDb();
  // The account's own block would be the one Home shows.
  await db.delete(workoutSessions).where(eq(workoutSessions.userId, userId));
  await db.delete(trainingCycles).where(eq(trainingCycles.userId, userId));
  const [program] = await db.insert(programs).values({ userId, name: "Easy run" }).returning();
  const [cycle] = await db
    .insert(trainingCycles)
    .values({ userId, name: "Tri block", durationWeeks: 4, status: "active", startDate: dayStr(-7), sessionsGeneratedAt: new Date() })
    .returning();
  const [a, b] = await db
    .insert(plannedSessions)
    .values([
      { userId, cycleId: cycle.id, date: dayStr(1), programId: program.id },
      { userId, cycleId: cycle.id, date: dayStr(2), programId: program.id },
    ])
    .returning();
  const [p] = await db
    .insert(coachProposals)
    .values({
      userId,
      trigger: "missed",
      triggerRefs: [],
      day: dayStr(0),
      status: "open",
      dueAt: new Date(),
      model: "claude-sonnet-5-5",
      costUsd: "0.0312",
      summary: "You missed today's run. Rest tomorrow and run the day after.",
      changes: [
        { kind: "move_session", sessionId: a.id, expectedVersion: a.version, date: dayStr(3), position: null, reason: "One more easy day first." },
        { kind: "skip_session", sessionId: b.id, expectedVersion: b.version, reason: "Not needed this week." },
      ],
    })
    .returning();
  return { a, b, p };
}

test("the owner opens the coach card, unticks one change and accepts the other", async ({ page, context }, testInfo) => {
  const userId = await me(testInfo.parallelIndex);
  const db = testDb();
  await db.update(users).set({ role: "admin", enduranceEnabled: true, timeZone: ZONE }).where(eq(users.id, userId));
  // Better Auth caches the session, role included, in a cookie; drop it so the new role is read.
  await context.clearCookies({ name: /session_data/ });
  const { a, b, p } = await setup(userId);

  await page.goto("/");
  const card = page.getByTestId("coach-card");
  await expect(card).toContainText("2 changes");
  await expect(card).toContainText("You missed today's run.");
  await card.click();

  const sheet = page.getByTestId("coach-sheet");
  await expect(sheet.getByRole("heading", { name: "Proposal from your coach" })).toBeVisible();
  await expect(sheet).toContainText("Sonnet 5.5 · $0.03");
  await sheet.getByRole("checkbox", { name: /^Skip Easy run/ }).click();
  await sheet.getByRole("button", { name: "Accept 1" }).click();
  await expect(card).toBeHidden();

  await expect.poll(async () => (await db.select({ status: coachProposals.status }).from(coachProposals).where(eq(coachProposals.id, p.id)))[0].status).toBe("accepted");
  const rows = new Map((await db.select().from(plannedSessions).where(eq(plannedSessions.userId, userId))).map((r) => [r.id, r]));
  expect(rows.get(a.id)?.date).toBe(dayStr(3));
  expect(rows.get(b.id)?.status).toBe(b.status);
  const [rev] = await db
    .select()
    .from(planRevisions)
    .where(and(eq(planRevisions.objectType, "planned_session"), eq(planRevisions.objectId, a.id), eq(planRevisions.writer, "assistant")));
  expect(rev).toMatchObject({ clientId: "adaptive-coach", reason: "One more easy day first." });

  await page.reload();
  await expect(page.getByText("Tri block")).toBeVisible();
  await expect(page.getByTestId("coach-card")).toHaveCount(0);
});

test("a change the plan moved past stays in the sheet with why; the others apply", async ({ page, context }, testInfo) => {
  const userId = await me(testInfo.parallelIndex);
  const db = testDb();
  await db.update(users).set({ role: "admin", enduranceEnabled: true, timeZone: ZONE }).where(eq(users.id, userId));
  await context.clearCookies({ name: /session_data/ });
  const { a, b, p } = await setup(userId);
  // The skip was read at an older version of its session.
  await db
    .update(coachProposals)
    .set({
      changes: [
        { kind: "move_session", sessionId: a.id, expectedVersion: a.version, date: dayStr(3), position: null, reason: "One more easy day first." },
        { kind: "skip_session", sessionId: b.id, expectedVersion: b.version + 3, reason: "Not needed this week." },
      ],
    })
    .where(eq(coachProposals.id, p.id));

  await page.goto("/");
  await page.getByTestId("coach-card").click();
  const sheet = page.getByTestId("coach-sheet");
  await sheet.getByRole("button", { name: "Accept 2" }).click();
  await expect(sheet.getByRole("alert")).toHaveText("Not applied. This changed after the coach read it.");
  await expect(sheet.getByText("Done")).toBeVisible();
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(page.getByTestId("coach-card")).toHaveCount(0);
  const rows = new Map((await db.select().from(plannedSessions).where(eq(plannedSessions.userId, userId))).map((r) => [r.id, r]));
  expect(rows.get(a.id)?.date).toBe(dayStr(3));
  expect(rows.get(b.id)?.status).toBe(b.status);
});

test("the push link opens the proposal's sheet at once", async ({ page, context }, testInfo) => {
  const userId = await me(testInfo.parallelIndex);
  await testDb().update(users).set({ role: "admin", enduranceEnabled: true, timeZone: ZONE }).where(eq(users.id, userId));
  await context.clearCookies({ name: /session_data/ });
  const { p } = await setup(userId);
  await page.goto(`/?coach=${p.id}`);
  await expect(page.getByTestId("coach-sheet").getByRole("heading", { name: "Proposal from your coach" })).toBeVisible();
});

test("a normal user sees no coach card", async ({ page }, testInfo) => {
  const userId = await me(testInfo.parallelIndex);
  await testDb().update(users).set({ enduranceEnabled: true, timeZone: ZONE }).where(eq(users.id, userId));
  await setup(userId);
  await page.goto("/");
  await expect(page.getByText("Tri block")).toBeVisible();
  await expect(page.getByTestId("coach-card")).toHaveCount(0);
});
