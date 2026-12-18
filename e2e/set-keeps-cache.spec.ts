import type { Page, Request, Response } from "@playwright/test";
import { eq, inArray } from "drizzle-orm";
import { exercisePrs, programExercises, programs, users } from "../src/db/schema";
import { e2eUser } from "./fixtures/env";
import { testDb } from "./fixtures/reset";
import { expect, test } from "./fixtures/test";
import { backLink, openFirstExercise, openWorkout, tapAndSave, tapToOpen } from "./helpers";

/**
 * A logged set keeps what the phone has already loaded.
 *
 * The bug: every logged set revalidated in its Server Action, and a Server
 * Action that revalidates makes the router drop everything it prefetched
 * (invalidateEntirePrefetchCache in next's server-action-reducer.js). After
 * each set the phone fetched the tab pages and the next exercises again. A
 * strength set of an open workout that changes no record now calls refresh(),
 * which keeps the prefetches (keepsPrefetches in
 * src/lib/actions/workout-sets.ts). The second test holds the other half: no
 * screen shows anything older than the server has after such a set.
 */

/** Records no set in the workout can beat, so a logged set sets none. */
async function holdRecords(parallelIndex: number) {
  const db = testDb();
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, e2eUser(parallelIndex).email));
  const owned = await db.select({ id: programs.id }).from(programs).where(eq(programs.userId, user.id));
  const rows = await db
    .selectDistinct({ exerciseId: programExercises.exerciseId })
    .from(programExercises)
    .where(inArray(programExercises.programId, owned.map((p) => p.id)));
  const achievedAt = new Date(Date.now() - 24 * 60 * 60 * 1000);
  await db.insert(exercisePrs).values(
    rows.flatMap(({ exerciseId }) => [
      { userId: user.id, exerciseId, prType: "weight", value: "9999", achievedAt },
      { userId: user.id, exerciseId, prType: "estimated_1rm", value: "9999", achievedAt },
      // A reps record at every load (each holds ±0.5 kg), whatever the set's load is.
      ...Array.from({ length: 401 }, (_, kg) => ({
        userId: user.id,
        exerciseId,
        prType: "reps_at_weight",
        value: "999",
        weightKg: kg.toFixed(2),
        achievedAt,
      })),
    ]),
  );
}

/** The workout's exercise paths, in list order, each once. */
async function exercisePaths(page: Page): Promise<string[]> {
  const hrefs = await page
    .locator('a[href*="/exercises/"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute("href")).filter((h): h is string => h !== null));
  return [...new Set(hrefs.map((h) => new URL(h, "http://x").pathname))];
}

/** Page loads and page data requests (reads and prefetches) of `paths` from now on. */
function pageRequests(page: Page, paths: string[]): string[] {
  const seen: string[] = [];
  page.on("request", (r: Request) => {
    const path = new URL(r.url()).pathname;
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) seen.push(`page load ${path}`);
    else if (r.method() === "GET" && r.headers()["rsc"] === "1" && paths.includes(path)) seen.push(`${r.headers()["next-router-prefetch"] ? "prefetch" : "read"} ${path}`);
  });
  return seen;
}

/** Log set 1 of the open exercise; the `x-action-revalidated` answer of its save. */
async function logFirstSet(page: Page): Promise<string | null> {
  let revalidated: string | null = null;
  const onResponse = async (res: Response) => {
    const r = res.request();
    if (r.method() === "POST" && r.headers()["next-action"] && (r.postData() ?? "").includes('"isCompleted":true')) {
      revalidated = (await res.allHeaders())["x-action-revalidated"] ?? "none";
    }
  };
  page.on("response", onResponse);
  const toggle = page.getByTestId("set-row").first().getByRole("button", { name: "Log set 1" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await tapAndSave(page, toggle, { bodyIncludes: '"isCompleted":true' });
  await expect(page.getByTestId("set-row").first().getByRole("button", { name: "Un-log set 1" })).toHaveAttribute("aria-pressed", "true");
  page.off("response", onResponse);
  return revalidated;
}

const tab = (page: Page, name: string) => page.getByRole("navigation").getByRole("link", { name, exact: true });

/**
 * The paths whose full page data the server has answered, from now on. A full
 * prefetch is sent as a read is, with no prefetch header. Counted at the
 * response: some page streams stay open well after their data is in.
 */
function loadedPaths(page: Page): Set<string> {
  const paths = new Set<string>();
  page.on("response", (res) => {
    const h = res.request().headers();
    if (h["rsc"] === "1" && !h["next-router-segment-prefetch"]) paths.add(new URL(res.url()).pathname);
  });
  return paths;
}

test("after a set, the next exercise and the tabs open with no page request", async ({ page }, testInfo) => {
  await holdRecords(testInfo.parallelIndex);
  const loaded = loadedPaths(page);
  // Opening the workout starts its session, and that save drops every
  // prefetch made before it. Count only what comes in after it.
  const sessionStarted = page.waitForResponse((res) => {
    const start = !!res.request().headers()["next-action"] && res.headers()["x-action-revalidated"] === "1";
    if (start) loaded.clear();
    return start;
  });
  await openWorkout(page);
  await sessionStarted;
  const listPath = new URL(page.url()).pathname;
  const [first, second] = await exercisePaths(page);
  expect(second, "the workout needs two exercises").toBeTruthy();
  // The Programs tab and the next exercises are prefetched in full once the
  // page is up; wait until both have come in, as a lifter's first look does.
  await expect.poll(() => loaded.has("/programs") && loaded.has(second), { timeout: 15_000 }).toBe(true);

  await openFirstExercise(page);
  await expect(page.getByTestId("set-row").first()).toBeVisible();
  expect.soft(await logFirstSet(page), "the set's save kept the prefetches (refresh, not a revalidation)").toBe("2");

  // Not the workout list: Back to it reads it again. A refresh drops the pages
  // the user saw, and the list is not prefetched from its exercises.
  const requests = pageRequests(page, [first, second, "/programs", "/cycles", "/more"]);
  await backLink(page).click();
  await page.waitForURL((u) => u.pathname === listPath);
  await page.locator(`a[href="${second}"]`).filter({ visible: true }).first().click();
  await page.waitForURL((u) => u.pathname === second);
  await expect(page.getByTestId("set-row").first()).toBeVisible();
  await tab(page, "Programs").click();
  await page.waitForURL((u) => u.pathname === "/programs");
  await expect(page.locator('a[href^="/programs/"]').filter({ visible: true }).first()).toBeVisible();

  expect(requests, "page requests after the set").toEqual([]);
});

test("a set logged and the next one tapped at once opens its editor with no skeleton", async ({ page }, testInfo) => {
  await holdRecords(testInfo.parallelIndex);
  const loaded = loadedPaths(page);
  await openWorkout(page);
  const exercisePath = (await page.locator('a[href*="/exercises/"]').first().getAttribute("href"))!;
  await openFirstExercise(page);
  const second = page.getByTestId("set-row").nth(1);
  const setId = await second.getAttribute("data-set-id");
  expect(setId, "the exercise needs two sets").toBeTruthy();
  const editor = `${exercisePath}/sets/${setId}`;
  // The exercise screen loads the editors of the next sets to log as it opens.
  await expect.poll(() => loaded.has(editor), { timeout: 5_000 }).toBe(true).catch(() => {});

  // The owner tapped set 2 0.7 s after logging set 1: here as soon as the save is in.
  const saved = page.waitForResponse((res) => !!res.request().headers()["next-action"] && (res.request().postData() ?? "").includes('"isCompleted":true'));
  await page.getByTestId("set-row").first().getByRole("button", { name: "Log set 1" }).click();
  expect.soft((await saved).headers()["x-action-revalidated"], "the save kept the prefetches").toBe("2");
  const seen = await tapToOpen(page, second.getByTestId("set-prescription"), {
    path: editor,
    ready: page.getByRole("button", { name: "Save", exact: true }),
  });
  expect(seen.sampled, "no frame of the change was sampled").toBeGreaterThan(0);
  expect.soft(seen.readsAfterTap, "the tap fetched the set editor").toBe(0);
  expect(seen.skeletons, "frames that showed the skeleton").toBe(0);
});

/**
 * The top page layer's text once the slide is over, no skeleton is left and
 * the text has stopped changing, with clock times (the rest timer) taken out.
 */
async function settledText(page: Page): Promise<string> {
  let last: string | null = null;
  await expect
    .poll(
      async () => {
        const layer = page.locator(".page-layer");
        if ((await layer.count()) !== 1 || (await layer.locator("[data-skeleton]").count()) > 0) return false;
        const text = (await layer.innerText()).replace(/\d+:\d{2}/g, "#").replace(/\s+/g, " ").trim();
        const same = text === last;
        last = text;
        return same;
      },
      { intervals: [250], timeout: 15_000 },
    )
    .toBe(true);
  return last!;
}

/** The screen at `path` shows what a fresh load of it shows. */
async function expectFresh(page: Page, path: string) {
  await page.waitForURL((u) => u.pathname === path);
  const inApp = await settledText(page);
  await page.reload();
  expect(inApp, `${path} in the app and on a fresh load`).toBe(await settledText(page));
}

test("after a set, the screens show what the server has", async ({ page }, testInfo) => {
  await holdRecords(testInfo.parallelIndex);
  const loaded = loadedPaths(page);
  await openWorkout(page);
  const listPath = new URL(page.url()).pathname;
  const [first, second] = await exercisePaths(page);
  await expect.poll(() => loaded.has("/programs") && loaded.has(second), { timeout: 15_000 }).toBe(true);
  await openFirstExercise(page);
  await expect(page.getByTestId("set-row").first()).toBeVisible();
  expect(await logFirstSet(page)).toBe("2");

  // The logged exercise, the workout and the next exercise.
  await expectFresh(page, first);
  await expect(page.getByTestId("set-row").first().getByRole("button", { name: "Un-log set 1" })).toBeVisible();
  await backLink(page).click();
  await expectFresh(page, listPath);
  await page.locator(`a[href="${second}"]`).filter({ visible: true }).first().click();
  await expectFresh(page, second);

  // The tabs, prefetched in full when the set was logged.
  await tab(page, "Programs").click();
  await expectFresh(page, "/programs");
  await tab(page, "Plan").click();
  await expectFresh(page, "/cycles");
  await tab(page, "More").click();
  await expectFresh(page, "/more");

  // History and Progress, which read logged workouts and records.
  await page.getByRole("link", { name: /^History/ }).filter({ visible: true }).first().click();
  await expectFresh(page, "/history");
  await tab(page, "More").click();
  await page.waitForURL((u) => u.pathname === "/more");
  await page.getByRole("link", { name: /^Progress/ }).filter({ visible: true }).first().click();
  await expectFresh(page, "/more/metrics");
});
