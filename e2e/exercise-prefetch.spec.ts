import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures/test";
import { backLink, openFirstExercise, openWorkout, pageReads, sampleFrames, tapAndSave } from "./helpers";

/**
 * The next exercise opens with its sets, not its skeleton, after a set is logged.
 *
 * The bug: every logged set revalidates the workout, and a Server Action that
 * revalidates makes the router drop everything it prefetched. The workout page
 * prefetched each exercise once, and only its static shell, so after the first
 * set every exercise opened on its loading skeleton for the whole slide, with
 * a page request after the tap. The workout page now prefetches the next
 * exercises in full and prefetches again when the router drops them
 * (IdlePrefetch, src/lib/utils/next-exercises.ts).
 */

/** The workout's exercise hrefs, in list order, each once. */
async function exerciseHrefs(page: Page): Promise<string[]> {
  const hrefs = await page
    .locator('a[href*="/exercises/"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute("href")).filter((h): h is string => h !== null));
  return [...new Set(hrefs)];
}

test("after a logged set the next exercise opens with its sets during the slide", async ({ page }) => {
  await openWorkout(page);
  const [, second] = await exerciseHrefs(page);
  expect(second, "the workout needs two exercises").toBeTruthy();
  const secondPath = new URL(second, "http://x").pathname;

  await openFirstExercise(page);
  const toggle = page.getByTestId("set-row").first().getByRole("button", { name: "Log set 1" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await tapAndSave(page, toggle);
  await expect(toggle).toHaveAttribute("aria-pressed", "true");

  // From here on the router has dropped everything it prefetched.
  const reads = pageReads(page, secondPath);
  await backLink(page).click();
  await page.waitForURL((u) => u.pathname.endsWith("/workout"));
  const link = page.locator(`a[href="${second}"]`).filter({ visible: true }).first();
  await expect(link).toBeVisible();
  // A lifter looks at the list for a moment before the next tap. That moment
  // is enough for the next exercise's prefetch to come in, so wait for it, but
  // only as long as a look takes: without a prefetch the tap still comes, and
  // what it shows is the test. ("networkidle" is no help: it fired once, at
  // the page load, and does not wait again after a client navigation.)
  await expect
    .poll(() => reads.done(), { timeout: 5_000 })
    .toBeGreaterThan(0)
    .catch(() => {});
  const before = reads.count();

  const frames = await sampleFrames(page);
  await link.click();
  await page.waitForURL((u) => u.pathname === secondPath);
  await expect(page.getByTestId("set-row").first()).toBeVisible();
  // Until only the new page's layer is left: the slide is over.
  await expect.poll(() => page.locator(".page-layer").count()).toBe(1);
  const seen = (await frames()).filter((f) => f.path === secondPath);

  expect.soft(reads.count() - before, "the tap fetched the exercise page again").toBe(0);
  const sliding = seen.filter((f) => f.layers > 1);
  expect(sliding.length, "no frame of the slide was sampled").toBeGreaterThan(0);
  expect(
    sliding.filter((f) => f.rows === 0).length,
    "frames of the slide that showed the skeleton instead of the sets",
  ).toBe(0);
});
