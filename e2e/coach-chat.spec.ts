import { and, eq } from "drizzle-orm";
import { coachChatTurns, exercises, plannedSessions, programExercises, programSets, programs, trainingCycles, users, workoutSessions } from "../src/db/schema";
import { e2eUser } from "./fixtures/env";
import { testDb } from "./fixtures/reset";
import { expect, test } from "./fixtures/test";

/**
 * The coach chat (docs/plans/coach-chat-and-swap.md, B3). The model is the
 * fake server in scripts/e2e-fake-model.mjs: "skip" in a message makes it read
 * the coming week and propose to skip the first session. The owner asks,
 * sees the answer come in and the card, taps Apply, finds the change in
 * Changes as "Coach chat" and undoes it. "swap <a> for <b>" in a chat opened
 * from a session makes it propose a program edit card. The browser and the
 * user are in UTC.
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

/** An easy run tomorrow and the day after. */
async function week(userId: string) {
  const db = testDb();
  await db.delete(workoutSessions).where(eq(workoutSessions.userId, userId));
  await db.delete(trainingCycles).where(eq(trainingCycles.userId, userId));
  const [program] = await db.insert(programs).values({ userId, name: "Easy run" }).returning();
  const [cycle] = await db
    .insert(trainingCycles)
    .values({ userId, name: "Tri block", durationWeeks: 4, status: "active", startDate: dayStr(-7), sessionsGeneratedAt: new Date() })
    .returning();
  const [a] = await db
    .insert(plannedSessions)
    .values([
      { userId, cycleId: cycle.id, date: dayStr(1), programId: program.id },
      { userId, cycleId: cycle.id, date: dayStr(2), programId: program.id },
    ])
    .returning();
  return { a };
}

async function asOwner(userId: string, context: import("@playwright/test").BrowserContext) {
  await testDb().update(users).set({ role: "admin", enduranceEnabled: true, timeZone: ZONE }).where(eq(users.id, userId));
  // Better Auth caches the session, role included, in a cookie; drop it so the new role is read.
  await context.clearCookies({ name: /session_data/ });
}

test("the owner asks, applies the coach's card, and undoes it in Changes", async ({ page, context }, testInfo) => {
  const userId = await me(testInfo.parallelIndex);
  await asOwner(userId, context);
  const { a } = await week(userId);

  await page.goto("/more/ai-coach");
  await page.getByRole("link", { name: /Chat with the coach/ }).click();
  await expect(page).toHaveURL(/\/more\/ai-coach\/chat$/);
  await expect(page.getByTestId("coach-chat-cost")).toHaveText(/^This month \$\d+\.\d\d of \$\d+/);

  await page.getByRole("textbox", { name: "Message" }).fill("Should I skip a session this week?");
  await page.getByRole("button", { name: "Send" }).click();

  await expect(page.getByText("Should I skip a session this week?")).toBeVisible();
  const card = page.getByTestId("coach-chat-card");
  await expect(card).toContainText("Proposed change");
  await expect(card).toContainText("Easy run");
  await expect(card).toContainText("Test coach says rest.");
  await expect(page.getByTestId("coach-chat-answer")).toContainText("Your week is long, so rest once.");
  await expect(page.getByTestId("coach-chat-answer")).toContainText("I proposed it as a card.");
  // A proposal changes nothing.
  const [before] = await testDb().select().from(plannedSessions).where(eq(plannedSessions.id, a.id));
  expect(before.status).toBe("planned");

  await card.getByRole("button", { name: "Apply" }).click();
  await expect(card).toContainText("Applied");
  await expect.poll(async () => (await testDb().select().from(plannedSessions).where(eq(plannedSessions.id, a.id)))[0].status).toBe("skipped");

  // The answer was saved: a reload shows it with the card answered.
  await page.reload();
  await expect(page.getByTestId("coach-chat-card")).toContainText("Applied");
  const turns = await testDb().select().from(coachChatTurns).where(and(eq(coachChatTurns.userId, userId), eq(coachChatTurns.role, "assistant")));
  expect(turns.map((t) => t.status)).toEqual(["done"]);

  await page.getByRole("link", { name: "Undo in Changes" }).click();
  const set = page.getByTestId("change-set").filter({ hasText: "Coach chat" });
  await expect(set).toBeVisible();
  await set.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: "Undo", exact: true }).last().click();
  await expect.poll(async () => (await testDb().select().from(plannedSessions).where(eq(plannedSessions.id, a.id)))[0].status).toBe("planned");
});

test("the owner applies a program edit card that swaps an exercise, and undoes it in Changes", async ({ page, context }, testInfo) => {
  const userId = await me(testInfo.parallelIndex);
  await asOwner(userId, context);
  const db = testDb();
  await db.delete(workoutSessions).where(eq(workoutSessions.userId, userId));
  await db.delete(trainingCycles).where(eq(trainingCycles.userId, userId));
  const [back, front] = await db
    .insert(exercises)
    .values([
      { userId, name: "Spec back squat", category: "strength", equipment: "barbell" },
      { userId, name: "Spec front squat", category: "strength", equipment: "barbell" },
    ])
    .returning();
  const [program] = await db.insert(programs).values({ userId, name: "Spec strength" }).returning();
  const [slot] = await db.insert(programExercises).values({ programId: program.id, exerciseId: back.id, orderIndex: 0 }).returning();
  await db.insert(programSets).values([1, 2, 3].map((setNumber) => ({ programExerciseId: slot.id, setNumber, targetReps: 5, weightKg: "100", restTimeSeconds: 180 })));
  const [cycle] = await db
    .insert(trainingCycles)
    .values({ userId, name: "Lift block", durationWeeks: 4, status: "active", startDate: dayStr(-7), sessionsGeneratedAt: new Date() })
    .returning();
  const [session] = await db.insert(plannedSessions).values({ userId, cycleId: cycle.id, date: dayStr(1), programId: program.id }).returning();
  const slotExercise = async () => (await testDb().select({ exerciseId: programExercises.exerciseId }).from(programExercises).where(eq(programExercises.id, slot.id)))[0].exerciseId;

  await page.goto(`/more/ai-coach/chat?session=${session.id}`);
  const send = page.getByRole("button", { name: "Send" });
  // Text typed before hydration is lost (WebKit opens the page faster than React runs): type until Send turns on.
  await expect(async () => {
    await page.getByRole("textbox", { name: "Message" }).fill("Swap Spec back squat for Spec front squat");
    await expect(send).toBeEnabled({ timeout: 1_000 });
  }).toPass();
  await send.click();

  const card = page.getByTestId("coach-chat-card");
  await expect(card).toContainText("Spec strength · Spec back squat becomes Spec front squat");
  await expect(card.getByTestId("card-scope")).toHaveText(/^Spec strength, every session\s·\s\w{3}\s\d{1,2}\s\w{3}$/);
  await expect(card.getByTestId("card-steps")).toContainText("First exercise, as before");
  await expect(card.getByTestId("card-warning")).toContainText("stays for Spec back squat. Spec front squat starts its own progression.");
  await expect(card).toContainText("Test coach says swap.");
  await expect(page.getByTestId("coach-chat-answer")).toContainText("I proposed it as a card.");
  // A proposal changes nothing.
  expect(await slotExercise()).toBe(back.id);

  await card.getByRole("button", { name: "Apply" }).click();
  await expect(card).toContainText("Applied");
  await expect.poll(slotExercise).toBe(front.id);

  await page.goto(`/programs/${program.id}`);
  await expect(page.getByText("Spec front squat")).toBeVisible();
  await expect(page.getByText("Spec back squat")).toHaveCount(0);

  await page.goto("/more/assistants/changes");
  const set = page.getByTestId("change-set").filter({ hasText: "Coach chat" });
  await expect(set).toBeVisible();
  await set.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: "Undo", exact: true }).last().click();
  await expect.poll(slotExercise).toBe(back.id);
});

test("a chat opened from a session shows it on top and starts new", async ({ page, context }, testInfo) => {
  const userId = await me(testInfo.parallelIndex);
  await asOwner(userId, context);
  const { a } = await week(userId);

  await page.goto(`/more/ai-coach/chat?session=${a.id}`);
  await expect(page.getByTestId("coach-chat-context")).toHaveText(/^About Easy run · \w{3} \d{1,2} \w{3}$/);
  await page.getByRole("button", { name: "What is on today?" }).click();
  await expect(page.getByTestId("coach-chat-answer")).toContainText("Nothing is planned today.");
  await expect(page.getByTestId("coach-chat-cost")).toHaveText(/^This month \$\d+\.\d\d of/);
});

test("a normal user sees no chat", async ({ page }) => {
  await page.goto("/more/ai-coach");
  await expect(page.getByRole("heading", { name: "AI coach" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Chat with the coach/ })).toHaveCount(0);
  await page.goto("/more/ai-coach/chat");
  await expect(page).toHaveURL(/\/more\/ai-coach$/);
});
