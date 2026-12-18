import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures/test";
import { type Frame, backLink, openFirstExercise, openWorkout, pageReads, sampleFrames, tapAndSave } from "./helpers";

/**
 * Three screen changes in a workout open with their content, not their
 * loading skeleton: Back from an exercise to the workout list, a tap on the
 * next set to log, and Finish once every set is logged.
 *
 * The bug: every logged set revalidates the workout, and a Server Action that
 * revalidates makes the router drop everything it holds, the pages it showed
 * included. Back then fetched the workout list again, and the set editor and
 * the finish screen were never loaded early. Each showed its skeleton for
 * about 600 ms on the owner's phone. Now the screen before loads each of them
 * in full in idle time, and again after each save (IdlePrefetch).
 */

/**
 * A lifter looks at the screen for a moment before the next tap. That moment
 * is enough for the early load to come in, so wait for it, but only as long as
 * a look takes: without an early load the tap still comes, and what it shows
 * is the test.
 */
async function lookAtScreen(reads: { done: () => number }) {
  await expect
    .poll(() => reads.done(), { timeout: 5_000 })
    .toBeGreaterThan(0)
    .catch(() => {});
}

/** Waits until only the new page's layer is left: the slide is over. */
async function slideOver(page: Page) {
  await expect.poll(() => page.locator(".page-layer").count()).toBe(1);
}

/**
 * Whether `url` is `path` with exactly the query `search` ("" for none).
 *
 * Reads are matched on the query too. The Workout tab loads the workout page
 * the user is on in full, by its path alone (`prefetch` in bottom-nav.tsx),
 * so landing on a page that has a query fetches the same page without it.
 * That is the tab's load, not the tap's.
 */
function isPage(url: URL, path: string, search: string) {
  const params = new URLSearchParams(url.search);
  params.delete("_rsc");
  const rest = params.toString();
  return url.pathname === path && (rest ? `?${rest}` : "") === search;
}

/** The frames of the change to `path` that showed a loading skeleton. */
function skeletonFrames(frames: Frame[], path: string) {
  return frames.filter((f) => f.path === path && f.skeletons > 0).length;
}

/** Logs set 1 of the first exercise and gives the exercise's path. */
async function logFirstSet(page: Page): Promise<string> {
  await openFirstExercise(page);
  const toggle = page.getByTestId("set-row").first().getByRole("button", { name: "Log set 1" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await tapAndSave(page, toggle);
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  return new URL(page.url()).pathname;
}

for (const query of ["", "?from=e2e"]) {
  // A workout opened for a planned session has a query (?planned=<id>), and
  // Back must find that page, not the one without it.
  test(`after a logged set, Back shows the workout list with no skeleton${query ? " (workout URL with a query)" : ""}`, async ({ page }) => {
    await openWorkout(page);
    if (query) {
      await page.goto(page.url() + query);
      await expect(page.getByTestId("exercise-row").first()).toBeVisible();
    }
    const workoutPath = new URL(page.url()).pathname;
    await logFirstSet(page);

    // From here on the router has dropped every page it held.
    const reads = pageReads(page, (u) => isPage(u, workoutPath, query));
    await lookAtScreen(reads);
    const before = reads.count();

    const frames = await sampleFrames(page);
    await backLink(page).click();
    await page.waitForURL((u) => u.pathname === workoutPath && u.search === query);
    await expect(page.getByTestId("exercise-row").first()).toBeVisible();
    await slideOver(page);
    const seen = await frames();

    expect.soft(reads.count() - before, "Back fetched the workout list again").toBe(0);
    expect(seen.filter((f) => f.path === workoutPath).length, "no frame of the change was sampled").toBeGreaterThan(0);
    expect(skeletonFrames(seen, workoutPath), "frames that showed the skeleton instead of the list").toBe(0);
  });
}

test("after a logged set, the next set's editor opens with no skeleton", async ({ page }) => {
  await openWorkout(page);
  const exercisePath = await logFirstSet(page);
  const next = page.getByTestId("set-row").nth(1);
  const setId = await next.getAttribute("data-set-id");
  expect(setId, "the exercise needs two sets").toBeTruthy();
  const editorPath = `${exercisePath}/sets/${setId}`;

  const reads = pageReads(page, editorPath);
  await lookAtScreen(reads);
  const before = reads.count();

  const frames = await sampleFrames(page);
  await next.getByTestId("set-prescription").click();
  await page.waitForURL((u) => u.pathname === editorPath);
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
  await slideOver(page);
  const seen = await frames();

  expect.soft(reads.count() - before, "the tap fetched the set editor").toBe(0);
  expect(seen.filter((f) => f.path === editorPath).length, "no frame of the change was sampled").toBeGreaterThan(0);
  expect(skeletonFrames(seen, editorPath), "frames that showed the skeleton instead of the editor").toBe(0);
});

test("with every set logged, Finish opens the summary with no skeleton", async ({ page }) => {
  await openWorkout(page);
  const finishPath = `${new URL(page.url()).pathname}/finish`;

  const markDone = page.getByRole("button", { name: /^Mark .+ as done$/ });
  await expect(markDone.first()).toBeVisible();
  while ((await markDone.count()) > 0) await tapAndSave(page, markDone.first());
  await expect(page.getByRole("button", { name: /^Finish remaining sets of / })).toHaveCount(0);

  // The finish screen's URL carries the workout's start (?start=).
  const reads = pageReads(page, (u) => u.pathname === finishPath && new URLSearchParams(u.search).has("start"));
  await lookAtScreen(reads);
  const before = reads.count();

  await page.getByRole("button", { name: "Finished", exact: true }).click();
  const frames = await sampleFrames(page);
  await page.getByRole("button", { name: "Yes, finish", exact: true }).click();
  await page.waitForURL((u) => u.pathname === finishPath);
  await expect(page.getByRole("button", { name: "Save Workout" })).toBeVisible();
  await slideOver(page);
  const seen = await frames();

  expect.soft(reads.count() - before, "the tap fetched the finish screen").toBe(0);
  expect(seen.filter((f) => f.path === finishPath).length, "no frame of the change was sampled").toBeGreaterThan(0);
  expect(skeletonFrames(seen, finishPath), "frames that showed the skeleton instead of the summary").toBe(0);
});
