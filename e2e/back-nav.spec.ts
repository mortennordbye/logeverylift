import type { Page } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import { exercisePrs, exercises, seasons, users, workoutSessions } from "../src/db/schema";
import type { StoredHomeItem } from "../src/lib/home/stored-layout";
import { e2eUser } from "./fixtures/env";
import { testDb } from "./fixtures/reset";
import { expect, test } from "./fixtures/test";
import { backLink, openFirstExercise, openFirstSetEditor, openWorkout, programWorkoutHrefs, trackActions, waitForLiveSession } from "./helpers";

/**
 * Back goes where the user came from (docs/plans/back-navigation.md).
 *
 * The bug: home > Body weight (or Recent PRs) > Progress showed "< More" and
 * went to More. Back now pops history to the previous in-app page and names
 * it; with nothing to go back to (a deep link, a cold start) it goes to the
 * page's parent. `goForward()` after Back proves it was a pop, not a push.
 */

async function homeWith(workerIndex: number, ids: string[], size: StoredHomeItem["size"] = "l") {
  const items: StoredHomeItem[] = [
    { id: "title", size: "m", hidden: false },
    { id: "today", size: "l", hidden: false },
    ...ids.map((id): StoredHomeItem => ({ id, size, hidden: false })),
  ];
  await testDb()
    .update(users)
    .set({ homeLayout: { v: 1, updatedAt: new Date().toISOString(), items } })
    .where(eq(users.email, e2eUser(workerIndex).email));
}

/** One record, so the Recent PRs widget has a row and a link. */
async function withPr(workerIndex: number) {
  const db = testDb();
  const user = await db.query.users.findFirst({ where: eq(users.email, e2eUser(workerIndex).email) });
  const [bench] = await db
    .select({ id: exercises.id })
    .from(exercises)
    .where(and(eq(exercises.name, "Bench Press"), eq(exercises.isCustom, false)));
  await db.insert(exercisePrs).values({ userId: user!.id, exerciseId: bench.id, prType: "weight", value: "100" });
}

const back = backLink;
const atPath = (path: string) => (u: URL) => u.pathname === path;

/** The More tab's own page: its list, not a page under it. */
async function openMore(page: Page) {
  await page.goto("/more");
  await expect(page.getByRole("link", { name: /Progress/ }).first()).toBeVisible();
}

test("home widget > Progress > Back lands on home, as a pop", async ({ page }, testInfo) => {
  await withPr(testInfo.parallelIndex);
  await homeWith(testInfo.parallelIndex, ["recentPrs"]);
  await page.goto("/");
  // Every frame's Back label from here on, read just before paint.
  await page.evaluate(() => {
    const w = window as unknown as { __labels: string[] };
    w.__labels = [];
    const tick = () => {
      const el = document.querySelector('[data-testid="back-link"]');
      if (el?.textContent) w.__labels.push(el.textContent);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.getByTestId("recent-prs").click();
  await page.waitForURL("**/more/metrics?tab=records");
  await expect(back(page)).toHaveText("Home");
  // Never painted with the wrong name first.
  expect(await page.evaluate(() => (window as unknown as { __labels: string[] }).__labels)).not.toContain("More");

  await back(page).click();
  await page.waitForURL(atPath("/"));
  await expect(page.getByTestId("home-title")).toBeVisible();
  // A pop leaves Progress ahead in history; a push would not.
  await page.goForward();
  await page.waitForURL("**/more/metrics?tab=records");
});

// The owner's case: the redesign's widgets that open Progress.
for (const [id, testId] of [
  ["bodyWeight", "body-weight"],
  ["streak", "streak"],
  ["weeklySets", "weekly-sets"],
] as const) {
  test(`home ${testId} widget > Progress > Back lands on home`, async ({ page }, testInfo) => {
    await homeWith(testInfo.parallelIndex, [id], "s");
    await page.goto("/");
    await page.getByTestId(testId).click();
    await page.waitForURL(atPath("/more/metrics"));
    await expect(back(page)).toHaveText("Home");
    await back(page).click();
    await page.waitForURL(atPath("/"));
    await expect(page.getByTestId(testId)).toBeVisible();
  });
}

test("More > Progress > Back lands on More", async ({ page }) => {
  await openMore(page);
  await page.getByRole("link", { name: /Progress/ }).first().click();
  await page.waitForURL(atPath("/more/metrics"));
  await expect(back(page)).toHaveText("More");
  await back(page).click();
  await page.waitForURL(atPath("/more"));
  await page.goForward();
  await page.waitForURL(atPath("/more/metrics"));
});

test("Account > Goals and training > Back lands on Account, and a deep link's Back goes to Account", async ({ page }) => {
  await page.goto("/more/account");
  await page.getByTestId("account-group-goals-and-training").click();
  await page.waitForURL(atPath("/more/account/goals-and-training"));
  await expect(back(page)).toHaveText("Account");
  await back(page).click();
  await page.waitForURL(atPath("/more/account"));

  await page.goto("/more/account/training-numbers");
  await expect(back(page)).toHaveText("Account");
  await back(page).click();
  await page.waitForURL(atPath("/more/account"));
});

test("a deep link has no in-app page behind it, so Back goes to the parent", async ({ page }) => {
  await page.goto("/more/metrics");
  await expect(back(page)).toHaveText("More");
  await back(page).click();
  await page.waitForURL(atPath("/more"));
});

test("after a reload Back still knows where the user came from", async ({ page }, testInfo) => {
  await withPr(testInfo.parallelIndex);
  await homeWith(testInfo.parallelIndex, ["recentPrs"]);
  await page.goto("/");
  await page.getByTestId("recent-prs").click();
  await page.waitForURL("**/more/metrics?tab=records");
  await page.reload();
  await expect(back(page)).toHaveText("Home");
  await back(page).click();
  await page.waitForURL(atPath("/"));
});

test("two levels: Settings > Add to iPhone > Back > Back", async ({ page }) => {
  await openMore(page);
  await page.getByRole("link", { name: /Settings/ }).first().click();
  await page.waitForURL(atPath("/settings"));
  await page.getByRole("link", { name: /Add to iPhone/ }).click();
  await page.waitForURL(atPath("/more/install"));
  await expect(back(page)).toHaveText("Settings");
  await back(page).click();
  await page.waitForURL(atPath("/settings"));
  await expect(back(page)).toHaveText("More");
  await back(page).click();
  await page.waitForURL(atPath("/more"));
});

test("two levels from the home: Friends' activity > Friends > Add Friends > Back > Back", async ({ page }, testInfo) => {
  await homeWith(testInfo.parallelIndex, ["friendsActivity"]);
  await page.goto("/");
  // The card is the link, or holds one when there is no activity yet.
  await page.locator('a[data-testid="friends-activity"], [data-testid="friends-activity"] a').first().click();
  await page.waitForURL(atPath("/more/friends"));
  await expect(back(page)).toHaveText("Home");
  await page.getByRole("link", { name: "Add Friends" }).first().click();
  await page.waitForURL(atPath("/more/friends/search"));
  await expect(back(page)).toHaveText("Friends");
  await back(page).click();
  await page.waitForURL(atPath("/more/friends"));
  await expect(back(page)).toHaveText("Home");
  await back(page).click();
  await page.waitForURL(atPath("/"));
});

test("the Progress tab is kept in the URL, through Back, a reload and a link back", async ({ page }) => {
  const records = () => page.getByRole("button", { name: "Records" });
  await openMore(page);
  await page.getByRole("link", { name: /Progress/ }).first().click();
  await page.waitForURL(atPath("/more/metrics"));
  await records().click();
  await expect(records()).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/\/more\/metrics\?tab=records$/);
  // The tab is not a history step: Back still leaves Progress.
  await expect(back(page)).toHaveText("More");

  // Away through the bottom nav, then the platform's Back.
  await page.getByRole("link", { name: "Programs" }).click();
  await page.waitForURL(atPath("/programs"));
  await page.goBack();
  await page.waitForURL("**/more/metrics?tab=records");
  await expect(records()).toHaveAttribute("aria-pressed", "true");

  await page.reload();
  await expect(records()).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "All Time" }).click();
  await expect(page).toHaveURL(/\/more\/metrics$/);
});

test("a saved form does not stay in history: New season > Create > Back lands on Plan", async ({ page }, testInfo) => {
  const settle = trackActions(page);
  await testDb().update(users).set({ enduranceEnabled: true }).where(eq(users.email, e2eUser(testInfo.parallelIndex).email));
  await page.goto("/cycles");
  await page.getByRole("button", { name: "New cycle or season" }).click();
  await page.getByRole("link", { name: /New season/ }).click();
  await page.waitForURL(atPath("/seasons/new"));
  await page.getByRole("button", { name: "Change start" }).click();
  await page.getByLabel("Start date").fill("2027-01-04");
  await page.getByLabel("Name", { exact: true }).fill("Back test");
  await page.getByRole("button", { name: "Change end" }).click();
  await page.getByLabel("End date").fill("2027-05-02");
  await page.getByRole("button", { name: "Create season" }).click();
  await settle();
  await expect(page).toHaveURL(/\/seasons\/\d+$/);
  await expect(back(page)).toHaveText("Plan");
  await back(page).click();
  await page.waitForURL(atPath("/cycles"));
  // The form is gone from history: forward is the season, not the form.
  await page.goForward();
  await expect(page).toHaveURL(/\/seasons\/\d+$/);
});

test("a deep link to a child, then Back twice, reaches the grandparent instead of looping", async ({ page }, testInfo) => {
  const user = await testDb().query.users.findFirst({ where: eq(users.email, e2eUser(testInfo.parallelIndex).email) });
  const [session] = await testDb()
    .select({ id: workoutSessions.id })
    .from(workoutSessions)
    .where(and(eq(workoutSessions.userId, user!.id), eq(workoutSessions.isCompleted, true)))
    .limit(1);
  await page.goto(`/history/${session.id}`);
  await expect(back(page)).toHaveText("History");
  await back(page).click();
  await page.waitForURL(atPath("/history"));
  // The parent replaced the child, so its own Back goes up, not back down.
  await expect(back(page)).toHaveText("More");
  await back(page).click();
  await page.waitForURL(atPath("/more"));
});

test("Edit season > Save returns to the season without a duplicate entry", async ({ page }, testInfo) => {
  const settle = trackActions(page);
  const email = e2eUser(testInfo.parallelIndex).email;
  await testDb().update(users).set({ enduranceEnabled: true }).where(eq(users.email, email));
  const user = await testDb().query.users.findFirst({ where: eq(users.email, email) });
  const [season] = await testDb()
    .insert(seasons)
    .values({ userId: user!.id, name: "Edit back test", startDate: "2027-01-04", endDate: "2027-05-02" })
    .returning({ id: seasons.id });
  await page.goto("/cycles");
  await page.getByRole("link", { name: /Edit back test/ }).click();
  await page.waitForURL(atPath(`/seasons/${season.id}`));
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("link", { name: "Edit details" }).click();
  await page.waitForURL(atPath(`/seasons/${season.id}/edit`));
  await page.getByLabel("Name").fill("Edited back test");
  await page.getByRole("button", { name: "Save" }).click();
  await settle();
  await page.waitForURL(atPath(`/seasons/${season.id}`));
  await expect(page.getByRole("heading", { name: "Edited back test" })).toBeVisible();
  // The platform's Back (the iOS swipe) leaves the season, not a stale copy of it.
  await page.goBack();
  await page.waitForURL(atPath("/cycles"));
});

test("deleting a session returns to History, and Back does not reopen the deleted page", async ({ page }) => {
  const settle = trackActions(page);
  await openMore(page);
  await page.getByRole("link", { name: /History/ }).first().click();
  await page.waitForURL(atPath("/history"));
  const row = page.locator('a[href^="/history/"]').first();
  const href = (await row.getAttribute("href"))!;
  await row.click();
  await page.waitForURL(atPath(href));
  await page.getByRole("button", { name: "Delete workout", exact: true }).click();
  await page.getByRole("button", { name: "Delete Workout", exact: true }).click();
  await settle();
  await page.waitForURL(atPath("/history"));
  await expect(page.locator(`a[href="${href}"]`).filter({ visible: true })).toHaveCount(0);
  await page.goBack();
  await page.waitForURL(atPath("/more"));
});

test("adding an exercise mid-workout returns to the workout without leaving the picker behind", async ({ page }) => {
  await openWorkout(page);
  const workout = new URL(page.url()).pathname;
  await page.getByRole("button", { name: "Workout actions" }).click();
  await page.getByRole("link", { name: "Add Exercise" }).click();
  await page.waitForURL(atPath(`${workout}/add-exercise`));
  const added = await page.getByRole("listitem").first().locator("span").first().innerText();
  const refreshed = page.waitForEvent("requestfinished", (r) => {
    const h = r.headers();
    return atPath(workout)(new URL(r.url())) && Boolean(h["rsc"]) && !h["next-router-prefetch"] && !h["next-router-segment-prefetch"];
  });
  await page.getByRole("listitem").first().getByRole("button").click();
  await page.waitForURL(atPath(workout));
  // Popped back to the workout, and it shows the new exercise.
  await expect(page.getByRole("link", { name: new RegExp(added) }).filter({ visible: true }).first()).toBeVisible();
  // The add refreshes the workout. A Back that leaves the document cancels that
  // read, and Next then loads the workout again, against the Back.
  await refreshed;
  // The platform's Back (the iOS swipe) must not reopen the picker.
  await page.goBack();
  await expect(page).not.toHaveURL(/\/add-exercise/);
});

test("a cold start on the exercise picker: Back goes to the workout, not out of the app", async ({ page }) => {
  await openWorkout(page);
  const workout = new URL(page.url()).pathname;
  const cold = await page.context().newPage();
  await cold.goto(`${workout}/add-exercise`);
  await cold.getByRole("button", { name: /^Back( to Workout)?$/ }).click();
  await cold.waitForURL(atPath(workout));
  await cold.close();
});

test("a cold start on the set editor: Save goes to the exercise, not out of the app", async ({ page }) => {
  await openWorkout(page);
  await openFirstExercise(page);
  const exercise = new URL(page.url()).pathname;
  await openFirstSetEditor(page);
  const editor = page.url();
  const cold = await page.context().newPage();
  await cold.goto(editor);
  await cold.getByRole("button", { name: /^Save$/ }).first().click();
  await cold.waitForURL(atPath(exercise));
  await cold.close();
});

/** A season for this worker's account, with the endurance add-on on. */
async function seasonFor(workerIndex: number, name: string): Promise<number> {
  const email = e2eUser(workerIndex).email;
  await testDb().update(users).set({ enduranceEnabled: true }).where(eq(users.email, email));
  const user = await testDb().query.users.findFirst({ where: eq(users.email, email) });
  const [season] = await testDb()
    .insert(seasons)
    .values({ userId: user!.id, name, startDate: "2027-01-04", endDate: "2027-05-02" })
    .returning({ id: seasons.id });
  return season.id;
}

async function deleteSeason(page: Page) {
  const settle = trackActions(page);
  await page.getByRole("button", { name: "Delete season" }).click();
  await page.getByRole("button", { name: "Delete season" }).last().click();
  await settle();
  await page.waitForURL(atPath("/cycles"));
}

test("deleting a season from its edit page leaves no deleted page behind Plan", async ({ page }, testInfo) => {
  const id = await seasonFor(testInfo.parallelIndex, "Delete back test");
  await page.goto("/more");
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await page.waitForURL(atPath("/cycles"));
  await page.getByRole("link", { name: /Delete back test/ }).click();
  await page.waitForURL(atPath(`/seasons/${id}`));
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("link", { name: "Edit details" }).click();
  await page.waitForURL(atPath(`/seasons/${id}/edit`));
  await deleteSeason(page);
  await expect(page.getByRole("link", { name: /Delete back test/ })).toHaveCount(0);
  // The platform's Back from Plan goes where Plan came from, not to the deleted season.
  await page.goBack();
  await page.waitForURL(atPath("/more"));
});

test("a cold start on a season, then Edit and Delete, leaves no deleted page behind", async ({ page }, testInfo) => {
  const id = await seasonFor(testInfo.parallelIndex, "Cold delete test");
  await page.goto(`/seasons/${id}`);
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("link", { name: "Edit details" }).click();
  await page.waitForURL(atPath(`/seasons/${id}/edit`));
  await deleteSeason(page);
  await page.goBack();
  await expect(page).not.toHaveURL(/\/seasons\//);
});

test("deleting a set in a program's set list does not make Back loop", async ({ page }) => {
  const [workoutHref] = await programWorkoutHrefs(page);
  const program = workoutHref.replace(/\/workout$/, "");
  await page.goto("/programs");
  await page.locator(`a[href="${program}"]`).first().click();
  await page.waitForURL(atPath(program));
  const exercise = page.locator(`a[href^="${program}/exercises/"]`).first();
  const exercisePath = (await exercise.getAttribute("href"))!;
  await exercise.click();
  await page.waitForURL(atPath(exercisePath));

  await page.getByRole("button", { name: "Edit" }).click();
  const rows = page.getByTestId("set-row").filter({ visible: true });
  const before = await rows.count();
  const settled = trackActions(page);
  await page.getByRole("button", { name: "Delete set 1" }).click();
  await settled();
  await page.getByRole("button", { name: "Done" }).click();
  // The refresh keeps the set deleted.
  await expect(rows).toHaveCount(before - 1);

  await expect(back(page)).toHaveText("Program");
  await back(page).click();
  await page.waitForURL(atPath(program));
  // The bug: the delete opened the set list again as a new entry, so the
  // program's Back said "Sets" and went to the set list, not to Programs.
  await expect(back(page)).toHaveText("Programs");
  await back(page).click();
  await page.waitForURL(atPath("/programs"));
});

/** A tab of the bottom nav, not a link or a Back control with the same name. */
const tab = (page: Page, name: string) => page.getByRole("navigation").getByRole("link", { name, exact: true });

/** An exercise of a running workout, opened from the workout. */
async function openExerciseInWorkout(page: Page): Promise<{ workout: string; exercise: string }> {
  await openWorkout(page);
  const workout = new URL(page.url()).pathname;
  await waitForLiveSession(page);
  await openFirstExercise(page);
  return { workout, exercise: new URL(page.url()).pathname };
}

/**
 * The bug: the Workout tab opens the exercise the user was on, and its Back
 * said "More" and went there. The tab opened the exercise again, and so on:
 * no way back to the workout.
 */
for (const [name, path] of [
  ["Friends", "/more/friends"],
  ["Exercises", "/exercises"],
  ["AI coach", "/more/ai-coach"],
] as const) {
  test(`mid-workout: More > ${name} > Back > Workout tab > Back lands on the workout, every time`, async ({ page }) => {
    const { workout, exercise } = await openExerciseInWorkout(page);
    for (let round = 0; round < 3; round++) {
      await tab(page, "More").click();
      await page.waitForURL(atPath("/more"));
      await page.locator(`a[href="${path}"]`).filter({ visible: true }).first().click();
      await page.waitForURL(atPath(path));
      // The Exercises page has a button, the others a BackLink.
      const toMore = path === "/exercises" ? page.getByRole("button", { name: /More$/ }).filter({ visible: true }) : back(page);
      await toMore.click();
      await page.waitForURL(atPath("/more"));

      await tab(page, "Workout").click();
      await page.waitForURL(atPath(exercise));
      await expect(back(page)).toHaveText("Workout");
      await back(page).click();
      await page.waitForURL(atPath(workout));
      await page.locator(`a[href="${exercise}"]`).filter({ visible: true }).first().click();
      await page.waitForURL(atPath(exercise));
    }
  });
}

test("mid-workout: the Workout tab from the Plan tab, then Back, lands on the workout", async ({ page }) => {
  const { workout, exercise } = await openExerciseInWorkout(page);
  await tab(page, "Plan").click();
  await page.waitForURL(atPath("/cycles"));
  await tab(page, "Workout").click();
  await page.waitForURL(atPath(exercise));
  await expect(back(page)).toHaveText("Workout");
  await back(page).click();
  await page.waitForURL(atPath(workout));
});

test("mid-workout: the Workout tab from the exercise's own page, then Back, lands on the workout", async ({ page }) => {
  const { workout, exercise } = await openExerciseInWorkout(page);
  await page.locator('a[href^="/exercises/"]').filter({ visible: true }).first().click();
  await page.waitForURL(/\/exercises\/\d+$/);
  await expect(back(page)).toHaveText("Sets");
  await tab(page, "Workout").click();
  await page.waitForURL(atPath(exercise));
  await expect(back(page)).toHaveText("Workout");
  await back(page).click();
  await page.waitForURL(atPath(workout));
});

test("mid-workout: the Workout tab back into the set editor, then Back twice, lands on the workout", async ({ page }) => {
  const { workout, exercise } = await openExerciseInWorkout(page);
  await openFirstSetEditor(page);
  const editor = new URL(page.url()).pathname;
  await tab(page, "More").click();
  await page.waitForURL(atPath("/more"));
  await tab(page, "Workout").click();
  await page.waitForURL(atPath(editor));
  await expect(back(page)).toHaveText("Sets");
  await back(page).click();
  await page.waitForURL(atPath(exercise));
  await expect(back(page)).toHaveText("Workout");
  await back(page).click();
  await page.waitForURL(atPath(workout));
});
