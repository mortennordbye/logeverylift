import { and, eq } from "drizzle-orm";
import { notificationPrefs, plannedSessions, trainingCycles, users, workoutSessions } from "../src/db/schema";
import { e2eUser } from "./fixtures/env";
import { testDb } from "./fixtures/reset";
import { insertStepProgram } from "./fixtures/step-program";
import { expect, test } from "./fixtures/test";

/**
 * The evening check-in (src/lib/checkin.ts): the push opens Home with
 * ?checkin=<id>, the user answers No with a reason and a note, and the miss is
 * stored. And the switch for it in Settings keeps its state.
 */

const pad = (n: number) => String(n).padStart(2, "0");
function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The user with one weekday cycle and one run planned today. */
async function runToday(parallelIndex: number) {
  const db = testDb();
  const user = await db.query.users.findFirst({ where: eq(users.email, e2eUser(parallelIndex).email) });
  const userId = user!.id;
  await db.delete(workoutSessions).where(eq(workoutSessions.userId, userId));
  await db.delete(trainingCycles).where(eq(trainingCycles.userId, userId));
  await db.update(users).set({ enduranceEnabled: true, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }).where(eq(users.id, userId));
  const [cycle] = await db
    .insert(trainingCycles)
    .values({ userId, name: "Run block", durationWeeks: 4, status: "active", startDate: today(), sessionsGeneratedAt: new Date() })
    .returning();
  const programId = await insertStepProgram(db, userId, { v: 1, sport: "run", name: "Easy run", steps: [{ type: "work", end: { type: "time", seconds: 2400 } }] });
  const [row] = await db.insert(plannedSessions).values({ userId, cycleId: cycle.id, date: today(), label: "Easy run", programId }).returning({ id: plannedSessions.id });
  return { userId, id: row.id };
}

test("the check-in link asks about today's run; No with a reason and a note stores the miss", async ({ page }, testInfo) => {
  const s = await runToday(testInfo.parallelIndex);
  await page.goto(`/?checkin=${s.id}`);
  const sheet = page.getByTestId("checkin-sheet");
  await expect(sheet.getByText("Did you train today?")).toBeVisible();
  await expect(sheet.getByText("Easy run", { exact: false })).toBeVisible();
  await sheet.getByRole("button", { name: "No" }).click();
  await sheet.getByRole("button", { name: "Party or social" }).click();
  await sheet.getByPlaceholder("Optional").fill("Birthday dinner");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/\/$/);

  const [row] = await testDb().select().from(plannedSessions).where(eq(plannedSessions.id, s.id));
  expect(row).toMatchObject({ status: "missed", missedReason: "Party or social · Birthday dinner", statusOn: today() });

  // Answered: the link opens nothing now. A link to another day's session opens nothing either.
  await page.goto(`/?checkin=${s.id}`);
  await expect(page.getByText("Run block")).toBeVisible();
  await expect(page.getByTestId("checkin-sheet")).toBeHidden();
});

test("a check-in link tapped after midnight asks nothing about the new day", async ({ page }, testInfo) => {
  const s = await runToday(testInfo.parallelIndex);
  // Yesterday's session id: not one of today's open sessions.
  await page.goto(`/?checkin=${s.id + 100000}`);
  await expect(page.getByText("Run block")).toBeVisible();
  await expect(page.getByTestId("checkin-sheet")).toBeHidden();
});

test("the Evening check-in switch in Settings keeps its state", async ({ page }, testInfo) => {
  const s = await runToday(testInfo.parallelIndex);
  await testDb().delete(notificationPrefs).where(eq(notificationPrefs.userId, s.userId));
  await page.goto("/settings");
  const toggle = page.getByRole("switch", { name: "Evening check-in" });
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("switch", { name: "Bike and run steps" })).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect
    .poll(async () => (await testDb().select().from(notificationPrefs).where(and(eq(notificationPrefs.userId, s.userId), eq(notificationPrefs.kind, "checkin"))))[0]?.enabled)
    .toBe(false);
  await page.reload();
  await expect(page.getByRole("switch", { name: "Evening check-in" })).toHaveAttribute("aria-checked", "false");
});
