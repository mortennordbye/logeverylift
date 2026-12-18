import type { Page, Request } from "@playwright/test";
import { expect, test } from "./fixtures/test";
import { isPage, lookAtScreen, openWorkout, pageReads, sampleFrames, skeletonFrames, slideOver, tapToOpen } from "./helpers";

/**
 * Add exercise in a workout opens, and returns to the workout, with no
 * loading skeleton, and the workout never shows without the new exercise.
 *
 * The bugs: the workout did not load the Add exercise screen early, so it
 * opened on its skeleton (667 ms on the owner's phone). And the save
 * revalidated, which makes the router drop every page it holds, the workout
 * included, so the return fetched the workout again behind its skeleton
 * (about 300 ms). Now the workout loads the Add screen in full in idle time,
 * the save keeps the router's pages, and the workout shows the new row from
 * the save's answer before it refreshes from the server.
 */

const actions = (page: Page) => page.getByRole("button", { name: "Workout actions" });
const addLink = (page: Page) => page.getByRole("link", { name: "Add Exercise" });
const rows = (page: Page) => page.getByTestId("exercise-row").filter({ visible: true });
/** The names of the exercises on the workout. */
const names = (page: Page) => rows(page).evaluateAll((els) => els.map((el) => el.querySelector("p")?.textContent ?? ""));

/** Opens Add exercise from the workout, waiting for its list. */
async function openAdd(page: Page, workout: string) {
  await actions(page).click();
  await addLink(page).click();
  await page.waitForURL((u) => u.pathname === `${workout}/add-exercise`);
  await expect(page.getByRole("listitem").first()).toBeVisible();
}

/** The first exercise in the Add list that the workout does not have yet. */
async function newExercise(page: Page, have: string[]) {
  const listed = await page.getByRole("listitem").locator("span:first-child").allInnerTexts();
  const name = listed.find((n) => !have.includes(n));
  if (!name) throw new Error("every exercise is in the workout already");
  return name;
}

test("the workout's Add Exercise opens with no skeleton", async ({ page }) => {
  await openWorkout(page);
  const workout = new URL(page.url()).pathname;
  const add = `${workout}/add-exercise`;
  await lookAtScreen(pageReads(page, add));

  await actions(page).click();
  const opened = await tapToOpen(page, addLink(page), {
    path: add,
    ready: page.getByRole("listitem").first(),
  });

  expect.soft(opened.readsAfterTap, "the tap fetched the Add screen").toBe(0);
  expect(opened.sampled, "no frame of the change was sampled").toBeGreaterThan(0);
  expect(opened.skeletons, "frames that showed the skeleton instead of the list").toBe(0);
});

test("a picked exercise is on the workout from its first frame, with no skeleton, and Back is as before", async ({ page }) => {
  // openWorkout opens the workout from the program picker: that is behind it.
  await openWorkout(page);
  const workout = new URL(page.url()).pathname;
  const before = await rows(page).count();
  const have = await names(page);

  await openAdd(page, workout);
  const name = await newExercise(page, have);

  // Reads of the workout: a navigation or a refresh, not a prefetch.
  const reads: Request[] = [];
  page.on("request", (r) => {
    const h = r.headers();
    if (r.method() === "GET" && h["rsc"] === "1" && !h["next-router-prefetch"] && !h["next-router-segment-prefetch"] && isPage(new URL(r.url()), workout)) {
      reads.push(r);
    }
  });
  const frames = await sampleFrames(page);
  await page.getByRole("listitem").filter({ hasText: name }).getByRole("button").click();
  await page.waitForURL((u) => u.pathname === workout);
  await expect(rows(page).filter({ hasText: name })).toBeVisible();
  await slideOver(page);
  const seen = await frames();

  // From the first frame that shows the workout (its list or its skeleton);
  // the frames before still show the Add screen.
  const atWorkout = seen.filter((f) => f.path === workout);
  const first = atWorkout.findIndex((f) => f.exercises > 0 || f.skeletons > 0);
  const shown = first < 0 ? [] : atWorkout.slice(first);
  expect(shown.length, "no frame of the workout was sampled").toBeGreaterThan(0);
  expect(skeletonFrames(seen, workout), "frames that showed the skeleton instead of the list").toBe(0);
  expect(
    shown.filter((f) => f.exercises !== before + 1).map((f) => f.exercises),
    "frames of the workout without the new exercise",
  ).toEqual([]);
  // A read of the workout that had come in before the list first showed is a fetch
  // the return waited for. The refresh the workout starts once it shows is
  // not: it leaves within a frame of the first one, so only its end tells it
  // apart.
  await expect.poll(() => reads.every((r) => r.timing().responseEnd >= 0)).toBe(true);
  const listAt = atWorkout.find((f) => f.exercises > 0)!.at;
  const waitedFor = reads.filter((r) => r.timing().startTime + r.timing().responseEnd <= listAt);
  expect(waitedFor.length, "reads of the workout the return waited for").toBe(0);

  // The platform's Back leaves the workout for where it went before: not the
  // Add screen, not the workout again.
  await page.goBack();
  await page.waitForURL((u) => u.pathname === "/new-workout");
});

test("after an add in a workout, the program page shows the new exercise", async ({ page }) => {
  await openWorkout(page);
  const workout = new URL(page.url()).pathname;
  const program = workout.replace(/\/workout$/, "");
  const programsTab = page.getByRole("navigation").getByRole("link", { name: "Programs" });
  const programLink = page.locator(`a[href="${program}"]`).filter({ visible: true }).first();

  // Open the program in the app first, so the router holds its page from before the add.
  await programsTab.click();
  await page.waitForURL((u) => u.pathname === "/programs");
  await programLink.click();
  await page.waitForURL((u) => u.pathname === program);
  await page.goBack();
  await page.goBack();
  await page.waitForURL((u) => u.pathname === workout);
  await expect(rows(page).first()).toBeVisible();
  const have = await names(page);

  await openAdd(page, workout);
  const name = await newExercise(page, have);
  await page.getByRole("listitem").filter({ hasText: name }).getByRole("button").click();
  await page.waitForURL((u) => u.pathname === workout);
  await expect(rows(page).filter({ hasText: name })).toBeVisible();

  await programsTab.click();
  await page.waitForURL((u) => u.pathname === "/programs");
  await programLink.click();
  await page.waitForURL((u) => u.pathname === program);
  await expect(page.getByText(name, { exact: true }).filter({ visible: true }).first()).toBeVisible();
});
