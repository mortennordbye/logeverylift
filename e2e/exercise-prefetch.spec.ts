import type { Page, Request } from "@playwright/test";
import { expect, test } from "./fixtures/test";
import { backLink, openFirstExercise, openWorkout, tapAndSave } from "./helpers";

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

/** Page data reads of `path` (rsc, not a prefetch, not an action) started from now on. */
function pageReads(page: Page, path: string): { count: () => number; done: () => number } {
  let started = 0;
  let finished = 0;
  const isRead = (r: Request) => {
    const h = r.headers();
    return (
      r.method() === "GET" &&
      h["rsc"] === "1" &&
      !h["next-router-prefetch"] &&
      !h["next-router-segment-prefetch"] &&
      new URL(r.url()).pathname === path
    );
  };
  page.on("request", (r) => {
    if (isRead(r)) started++;
  });
  page.on("requestfinished", (r) => {
    if (isRead(r)) finished++;
  });
  return { count: () => started, done: () => finished };
}

/**
 * Samples every frame from now on: the path, how many page layers are on
 * screen, and how many set rows the top layer shows.
 */
async function sampleFrames(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __frames: { path: string; layers: number; rows: number }[]; __stop?: () => void };
    w.__frames = [];
    let stop = false;
    w.__stop = () => {
      stop = true;
    };
    const tick = () => {
      const layers = document.querySelectorAll(".page-layer");
      const top = layers[layers.length - 1];
      w.__frames.push({
        path: location.pathname,
        layers: layers.length,
        rows: top ? top.querySelectorAll('[data-testid="set-row"]').length : 0,
      });
      if (!stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return () =>
    page.evaluate(() => {
      const w = window as unknown as { __frames: { path: string; layers: number; rows: number }[]; __stop?: () => void };
      w.__stop?.();
      return w.__frames;
    });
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
