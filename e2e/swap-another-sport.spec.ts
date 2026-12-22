import { eq } from "drizzle-orm";
import { plannedSessions, trainingCycles, users, workoutSessions } from "../src/db/schema";
import { e2eUser } from "./fixtures/env";
import { testDb } from "./fixtures/reset";
import { insertStepProgram } from "./fixtures/step-program";
import { expect, test } from "./fixtures/test";
import { sheetAtRest } from "./helpers";

/**
 * "Did another sport" (docs/plans/coach-chat-and-swap.md, A1): today's bike
 * session is answered with another sport. The e2e account has no Garmin, so
 * the sheet shows the text field only (D8). The miss and its reason are
 * stored; "Change the answer" takes it back and the button shows again.
 */

const pad = (n: number) => String(n).padStart(2, "0");
function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const ride = {
  v: 2,
  sport: "bike",
  name: "Brick bike",
  steps: [{ type: "work", end: { type: "time", seconds: 7200 }, target: { metric: "power", anchor: "ftp", low: 60, high: 70 } }],
};

async function setup(parallelIndex: number) {
  const db = testDb();
  const user = await db.query.users.findFirst({ where: eq(users.email, e2eUser(parallelIndex).email) });
  const userId = user!.id;
  await db.delete(workoutSessions).where(eq(workoutSessions.userId, userId));
  await db.delete(trainingCycles).where(eq(trainingCycles.userId, userId));
  await db.update(users).set({ enduranceEnabled: true, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }).where(eq(users.id, userId));
  const programId = await insertStepProgram(db, userId, ride);
  const [cycle] = await db
    .insert(trainingCycles)
    .values({ userId, name: "Tri block", durationWeeks: 4, status: "active", startDate: today(), sessionsGeneratedAt: new Date() })
    .returning();
  const [row] = await db.insert(plannedSessions).values({ userId, cycleId: cycle.id, date: today(), programId }).returning({ id: plannedSessions.id });
  return { plannedId: row.id };
}

const stored = async (id: number) => (await testDb().select().from(plannedSessions).where(eq(plannedSessions.id, id)))[0];

test("Did another sport stores a miss with the reason; Change the answer takes it back", async ({ page }, testInfo) => {
  const s = await setup(testInfo.parallelIndex);
  await page.goto(`/planned/${s.plannedId}`);
  await expect(page.getByTestId("planned-name")).toHaveText("Brick bike");

  await page.getByRole("button", { name: "Did another sport" }).click();
  const sheet = page.getByTestId("missed-sheet");
  await expect(sheet.getByText("The session counts as missed. The coach reads what you did.")).toBeVisible();
  const save = sheet.getByRole("button", { name: "Save" });
  await expect(save).toBeDisabled();
  await sheetAtRest(page);
  await sheet.getByPlaceholder("For example Ski 1 h").fill("Ran outside 58 min");
  await save.click();

  await expect(page.getByTestId("missed-answer")).toContainText("Another sport · Ran outside 58 min");
  await expect(page.getByRole("button", { name: "Did another sport" })).toHaveCount(0);
  await expect.poll(async () => stored(s.plannedId)).toMatchObject({ status: "missed", missedReason: "Another sport · Ran outside 58 min" });

  await page.getByRole("button", { name: "Change the answer" }).click();
  await expect(page.getByRole("button", { name: "Did another sport" })).toBeVisible();
  await expect(page.getByTestId("missed-answer")).toHaveCount(0);
  await expect.poll(async () => stored(s.plannedId)).toMatchObject({ status: "planned", missedReason: null });
});
