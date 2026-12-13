import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures/test";

/**
 * The app's service worker (public/sw.js) keeps the build's static files in
 * Cache Storage, so the app opens without downloading its code again when iOS
 * has emptied the HTTP cache. It must cache nothing else: no page, no page
 * data, no /api answer, as those hold user data.
 */

// The suite blocks service workers by default (playwright.config.ts).
test.use({ serviceWorkers: "allow" });

/** Every cache on the site and the paths it holds. */
async function cacheContents(page: Page): Promise<{ names: string[]; paths: string[] }> {
  return page.evaluate(async () => {
    const names = await caches.keys();
    const paths: string[] = [];
    for (const name of names) {
      for (const req of await (await caches.open(name)).keys()) {
        const u = new URL(req.url);
        paths.push(u.pathname + u.search);
      }
    }
    return { names, paths };
  });
}

async function waitForWorker(page: Page): Promise<void> {
  await page.waitForFunction(() => !!navigator.serviceWorker?.controller, undefined, { timeout: 15_000 });
}

test("the worker caches the app's static files and no page or user data", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("home-title")).toBeVisible();
  await waitForWorker(page);

  // The first load's files came before the worker took over; a reload goes
  // through it, and still shows the page.
  await page.reload();
  await expect(page.getByTestId("home-title")).toBeVisible();
  await waitForWorker(page);

  // A page and page data from another route, and an /api answer.
  await page.goto("/history");
  await expect(page.getByRole("heading", { name: "History" }).first()).toBeVisible();
  expect(await page.evaluate(async () => (await fetch("/api/health")).status)).toBe(200);

  await expect
    .poll(async () => (await cacheContents(page)).paths.filter((p) => /^\/_next\/static\/.+\.js$/.test(p)).length)
    .toBeGreaterThan(0);
  const { names, paths } = await cacheContents(page);
  expect(names).toEqual(["app-static-v1"]);
  expect(paths.filter((p) => !p.startsWith("/_next/static/"))).toEqual([]);

  // What reloadForFreshBundle does after a deploy (src/lib/utils/stale-bundle.ts):
  // ask the worker to update, then reload. The page and its data still come.
  await page.evaluate(async () => {
    await (await navigator.serviceWorker.getRegistration())?.update();
  });
  await page.reload();
  await expect(page.getByRole("heading", { name: "History" }).first()).toBeVisible();
});
