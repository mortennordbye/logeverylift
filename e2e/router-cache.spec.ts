import type { Page, Request } from "@playwright/test";
import { asc, eq } from "drizzle-orm";
import { programs, users } from "../src/db/schema";
import { e2eUser } from "./fixtures/env";
import { testDb } from "./fixtures/reset";
import { expect, test } from "./fixtures/test";
import { backLink, hydrated, trackActions } from "./helpers";

/**
 * The router keeps a page the user saw in the last 5 minutes and shows it
 * again at once (`staleTimes.dynamic` in next.config.ts), but never after a
 * change: a save clears it, and so does a return to the app after a minute
 * away (ForegroundRefresh).
 *
 * The router reads its clock with `Date.now()` (navigateImpl in
 * node_modules/next/dist/client/components/app-router-state.js), so the page
 * clock moves the cache's age with no real wait. Back does not need this: a
 * history step reads the cache whatever its age (readFromBFCache in
 * node_modules/next/dist/client/components/segment-cache/bfcache.js), and the
 * tabs prefetch their pages in full. The gain is a push to a page seen a
 * little while ago, such as a program opened again from the list.
 */

async function firstProgram(parallelIndex: number) {
  const db = testDb();
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, e2eUser(parallelIndex).email));
  const [program] = await db
    .select({ id: programs.id, name: programs.name })
    .from(programs)
    .where(eq(programs.userId, user.id))
    .orderBy(asc(programs.name))
    .limit(1);
  return program;
}

/**
 * Reads of `path`'s page data from the server: a navigation or a refresh.
 * Not a prefetch (it has a prefetch header; the tabs' full prefetches go to
 * other paths here) and not a read of the page's metadata alone, which sends
 * a "metadata-only" tree when the clock jumps.
 */
function pageFetches(page: Page, path: string): () => number {
  let count = 0;
  page.on("request", (r: Request) => {
    const h = r.headers();
    if (h["rsc"] !== "1" || h["next-router-prefetch"] || h["next-router-segment-prefetch"]) return;
    const tree = decodeURIComponent(h["next-router-state-tree"] ?? "");
    if (new URL(r.url()).pathname === path && !tree.includes('"metadata-only"')) count++;
  });
  return () => count;
}

const programLink = (page: Page, id: number) => page.locator(`a[href="/programs/${id}"]`).filter({ visible: true }).first();
const programsTab = (page: Page) => page.getByRole("navigation").getByRole("link", { name: "Programs" });

/** Programs > the program > the Programs tab, the clock moved on by `ms`, then the program again. */
async function reopenAfter(page: Page, program: { id: number; name: string }, ms: number) {
  await page.clock.install();
  await page.goto("/programs");
  await programLink(page, program.id).click();
  await expect(page.getByRole("heading", { name: program.name, exact: true })).toBeVisible();
  await programsTab(page).click();
  await page.waitForURL((u) => u.pathname === "/programs");
  await expect(programLink(page, program.id)).toBeVisible();

  await page.clock.fastForward(ms);
  const fetches = pageFetches(page, `/programs/${program.id}`);
  await programLink(page, program.id).click();
  await expect(page.getByRole("heading", { name: program.name, exact: true })).toBeVisible();
  return fetches;
}

test("a program seen two minutes ago opens again from the cache", async ({ page }, testInfo) => {
  const program = await firstProgram(testInfo.parallelIndex);
  // On a miss the heading waits for the fetch, so it has left by now.
  const fetches = await reopenAfter(page, program, 2 * 60_000);
  expect(fetches()).toBe(0);
});

test("a program seen six minutes ago is fetched again", async ({ page }, testInfo) => {
  const program = await firstProgram(testInfo.parallelIndex);
  const fetches = await reopenAfter(page, program, 6 * 60_000);
  expect(fetches()).toBeGreaterThan(0);
});

test("a rename shows on the cached Programs list, by Back and by the tab", async ({ page }, testInfo) => {
  const settle = trackActions(page);
  const program = await firstProgram(testInfo.parallelIndex);
  const rename = async (from: string, to: string) => {
    // During the slide the list's own Edit is still on screen; wait it out.
    const edit = page.getByRole("button", { name: "Edit", exact: true }).filter({ visible: true });
    await expect(edit).toHaveCount(1);
    await edit.click();
    const title = page.getByRole("textbox").filter({ visible: true }).first();
    await expect(title).toHaveValue(from);
    await title.fill(to);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await settle();
  };

  await page.clock.install();
  await page.goto("/programs");
  await expect(programLink(page, program.id)).toHaveText(program.name);
  await programLink(page, program.id).click();
  await expect(page.getByRole("heading", { name: program.name, exact: true })).toBeVisible();

  // Back is a history step, which shows the cached list unless the save cleared it.
  await rename(program.name, `${program.name} one`);
  await backLink(page).click();
  await page.waitForURL((u) => u.pathname === "/programs");
  await expect(programLink(page, program.id)).toHaveText(`${program.name} one`);

  // The tab's page was prefetched in full before the save.
  await page.clock.fastForward(60_000);
  await programLink(page, program.id).click();
  await expect(page.getByRole("heading", { name: `${program.name} one`, exact: true })).toBeVisible();
  await rename(`${program.name} one`, `${program.name} two`);
  await programsTab(page).click();
  await page.waitForURL((u) => u.pathname === "/programs");
  await expect(programLink(page, program.id)).toHaveText(`${program.name} two`);
});

/** What the browser does when the user leaves the app and comes back. */
async function setHidden(page: Page, hidden: boolean) {
  await page.evaluate((h) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (h ? "hidden" : "visible") });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => h });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
}

test("a change made elsewhere shows when the app comes back after a minute", async ({ page }, testInfo) => {
  const program = await firstProgram(testInfo.parallelIndex);
  await page.clock.install();
  await page.goto("/programs");
  await expect(programLink(page, program.id)).toHaveText(program.name);

  // The app notes when it went to the background only once React runs.
  await hydrated(programLink(page, program.id));
  await setHidden(page, true);
  // As the coach does over MCP, or another phone: no Server Action in this tab.
  await testDb().update(programs).set({ name: `${program.name} coach` }).where(eq(programs.id, program.id));
  await page.clock.fastForward(61_000);
  await setHidden(page, false);
  await expect(programLink(page, program.id)).toHaveText(`${program.name} coach`);
});

test("a workout page is not refetched when the app comes back", async ({ page }, testInfo) => {
  const program = await firstProgram(testInfo.parallelIndex);
  const path = `/programs/${program.id}/workout`;
  await page.clock.install();
  await page.goto(path);
  await expect(page.locator('a[href*="/exercises/"]').first()).toBeVisible();
  const fetches = pageFetches(page, path);

  await setHidden(page, true);
  // Past the minute, inside the tabs' 5 minute prefetch, so no prefetch is due.
  await page.clock.fastForward(2 * 60_000);
  await setHidden(page, false);
  // A refresh would leave at once; wait until the network has been quiet a moment.
  await page.waitForLoadState("networkidle");
  expect(fetches()).toBe(0);
});
