import type { Page, Request } from "@playwright/test";
import { eq } from "drizzle-orm";
import { athleteThresholds, programExercises, users, workoutSessions } from "../src/db/schema";
import { e2eUser } from "./fixtures/env";
import { testDb } from "./fixtures/reset";
import { insertStepProgram } from "./fixtures/step-program";
import { expect, test } from "./fixtures/test";
import { backLink, isPage, lookAtScreen, openFirstExercise, openWorkout, pageReads, slideOver, tapAndSave, tapToOpen, trackActions } from "./helpers";

/**
 * Screens load before the tap that opens them, so they open with their
 * content and not their loading skeleton.
 *
 * Under cacheComponents a link loads only the static shell of its screen
 * ahead of time, and a Server Action that revalidates drops even that. So a
 * screen change showed its skeleton until the server render came in, about
 * half of them on the owner's phone (210 to 950 ms). Now:
 *
 * - a press on a link, or on a control that navigates in code, loads its
 *   screen in full while the finger is down (PressPrefetch),
 * - each main screen loads its likeliest next screens in full in idle time
 *   (IdlePrefetch),
 * - Save in the set editor waits for the exercise screen before it goes back,
 * - the Workout tab no longer loads the page that is on screen.
 */

/**
 * The paths whose full load is over from now on: finished, or ended by the
 * router once it had read what it needed, which Chromium reports as failed.
 * A save that drops what the router holds (`x-action-revalidated: 1`) empties
 * the set.
 */
function loadsOver(page: Page): Set<string> {
  const over = new Set<string>();
  const end = (r: Request) => {
    const h = r.headers();
    if (h["rsc"] === "1" && !h["next-router-prefetch"] && !h["next-router-segment-prefetch"]) over.add(new URL(r.url()).pathname);
  };
  page.on("requestfinished", end);
  page.on("requestfailed", end);
  page.on("response", (res) => {
    if (res.headers()["x-action-revalidated"] === "1") over.clear();
  });
  return over;
}

/** The screen a test lands on is ready when its Back control shows. */
const backReady = (page: Page) => backLink(page);

test.describe("a press loads the screen before the tap ends", () => {
  test("a link: More to Calendar", async ({ page }) => {
    await page.goto("/more");
    const row = page.getByRole("link", { name: /^Calendar/ });
    const seen = await tapToOpen(page, row, { path: "/more/calendar", ready: backReady(page), hold: true });
    expect(seen.sampled, "no frame of the change was sampled").toBeGreaterThan(0);
    expect.soft(seen.readsAfterTap, "the tap fetched the screen after the finger came up").toBe(0);
    expect(seen.skeletons, "frames that showed the skeleton").toBe(0);
  });

  test("a set row: its editor", async ({ page }) => {
    await openWorkout(page);
    await openFirstExercise(page);
    const exercisePath = new URL(page.url()).pathname;
    // Not set 1: the exercise screen loads the next set to log in idle time.
    const row = page.getByTestId("set-row").nth(1);
    const setId = await row.getAttribute("data-set-id");
    expect(setId, "the exercise needs two sets").toBeTruthy();
    const seen = await tapToOpen(page, row.getByTestId("set-prescription"), {
      path: `${exercisePath}/sets/${setId}`,
      ready: page.getByRole("button", { name: "Save", exact: true }),
      hold: true,
    });
    expect(seen.sampled, "no frame of the change was sampled").toBeGreaterThan(0);
    expect.soft(seen.readsAfterTap, "the tap fetched the set editor after the finger came up").toBe(0);
    expect(seen.skeletons, "frames that showed the skeleton").toBe(0);
  });
});

test.describe("main screens load their likeliest next screens", () => {
  for (const [name, path, link] of [
    ["Progress", "/more/metrics", /^Progress/],
    ["History", "/history", /^History/],
  ] as const) {
    test(`More to ${name}`, async ({ page }) => {
      const reads = pageReads(page, path);
      await page.goto("/more");
      await lookAtScreen(reads);
      const seen = await tapToOpen(page, page.getByRole("link", { name: link }), { path, ready: backReady(page) });
      expect(seen.sampled, "no frame of the change was sampled").toBeGreaterThan(0);
      expect.soft(seen.readsAfterTap, "the tap fetched the screen").toBe(0);
      expect(seen.skeletons, "frames that showed the skeleton").toBe(0);
    });
  }

  test("More to History right after More opens", async ({ page }) => {
    const over = loadsOver(page);
    await page.goto("/");
    // The tab bar loads More in full: the tap on it then opens it at once.
    await expect.poll(() => over.has("/more"), { timeout: 5_000 }).toBe(true);
    // The page requests from the tap on More on, in the order they went out:
    // a load in full (no prefetch header) or a part of one.
    const sent: string[] = [];
    page.on("request", (r) => {
      const h = r.headers();
      // The home page can still send its own early loads after the tap on More,
      // and its week strip links to Calendar, a row of More too.
      if (h["rsc"] !== "1" || h["next-url"] === "/") return;
      const part = h["next-router-prefetch"] || h["next-router-segment-prefetch"];
      sent.push(`${part ? "part" : "full"} ${new URL(r.url()).pathname}`);
    });
    over.clear();
    await page.getByRole("navigation").getByRole("link", { name: "More", exact: true }).click();
    await expect(page.getByRole("heading", { name: "More", level: 1 })).toBeVisible();
    // The owner tapped History 0.9 s after More opened. On a phone network
    // (150 ms a request) the router's four-at-a-time queue decides when that
    // load comes in, so nothing for another screen goes out before it.
    await expect.poll(() => over.has("/history"), { timeout: 1_000 }).toBe(true).catch(() => {});
    const history = sent.indexOf("full /history");
    expect(history, "History was not loaded in full").toBeGreaterThanOrEqual(0);
    // Only More's own rows count.
    const rows = new Set(
      await page.getByRole("main").locator("a[href^='/']").evaluateAll((as) => as.map((a) => a.getAttribute("href"))),
    );
    rows.delete("/history");
    rows.delete("/more/metrics");
    expect
      .soft(sent.slice(0, history).filter((r) => rows.has(r.split(" ")[1])), "requests for More's other rows before History's load")
      .toEqual([]);
    const seen = await tapToOpen(page, page.getByRole("link", { name: /^History/ }), { path: "/history", ready: backReady(page) });
    expect(seen.sampled, "no frame of the change was sampled").toBeGreaterThan(0);
    expect.soft(seen.readsAfterTap, "the tap fetched the screen").toBe(0);
    expect(seen.skeletons, "frames that showed the skeleton").toBe(0);
  });

  test("More to each of its rows", async ({ page }, testInfo) => {
    // An admin with the endurance features on sees every row More has.
    await testDb()
      .update(users)
      .set({ role: "admin", enduranceEnabled: true })
      .where(eq(users.email, e2eUser(testInfo.parallelIndex).email));
    // Better Auth caches the session, role included, in a cookie for 5 minutes.
    await page.context().clearCookies({ name: /session_data/ });
    const loaded = loadsOver(page);
    await page.goto("/more");
    const rows = await page.locator("main a[href]").evaluateAll((els) => els.map((el) => el.getAttribute("href")!));
    expect(rows).toEqual(expect.arrayContaining(["/settings", "/more/garmin", "/more/nutrition", "/more/admin"]));

    for (const path of rows) {
      await expect.poll(() => loaded.has(path), { timeout: 3_000 }).toBe(true).catch(() => {});
      const row = page.locator(`main a[href="${path}"]`).filter({ visible: true }).first();
      // Not every row's screen has a Back link (Exercises draws its own).
      const shown = page.locator(".page-layer").last().filter({ hasNot: page.locator("[data-skeleton]") });
      const seen = await tapToOpen(page, row, { path, ready: shown });
      expect.soft(seen.sampled, `${path}: no frame of the change was sampled`).toBeGreaterThan(0);
      expect.soft(seen.readsAfterTap, `${path}: the tap fetched the screen`).toBe(0);
      expect.soft(seen.skeletons, `${path}: frames that showed the skeleton`).toBe(0);
      await page.goBack();
      await page.waitForURL((u) => u.pathname === "/more");
      await slideOver(page);
    }
  });

  test("Plan to the current cycle", async ({ page }) => {
    const reads = pageReads(page, (u) => /^\/cycles\/\d+$/.test(u.pathname));
    await page.goto("/cycles");
    const hero = page.getByTestId("plan-hero");
    const path = (await hero.getAttribute("href"))!;
    await lookAtScreen(reads);
    const seen = await tapToOpen(page, hero, { path, ready: backReady(page) });
    expect(seen.sampled, "no frame of the change was sampled").toBeGreaterThan(0);
    expect.soft(seen.readsAfterTap, "the tap fetched the cycle").toBe(0);
    expect(seen.skeletons, "frames that showed the skeleton").toBe(0);
  });

  test("History to the newest session", async ({ page }) => {
    const reads = pageReads(page, (u) => /^\/history\/\d+$/.test(u.pathname));
    await page.goto("/history");
    const newest = page.locator('a[href^="/history/"]').first();
    const path = (await newest.getAttribute("href"))!;
    await lookAtScreen(reads);
    const seen = await tapToOpen(page, newest, { path, ready: backReady(page) });
    expect(seen.sampled, "no frame of the change was sampled").toBeGreaterThan(0);
    expect.soft(seen.readsAfterTap, "the tap fetched the session").toBe(0);
    expect(seen.skeletons, "frames that showed the skeleton").toBe(0);
  });

  test("Programs to the program of the workout in progress", async ({ page }) => {
    await openWorkout(page);
    const path = new URL(page.url()).pathname.replace(/\/workout$/, "");
    const reads = pageReads(page, path);
    await page.getByRole("link", { name: "Programs", exact: true }).click();
    await page.waitForURL("**/programs");
    await lookAtScreen(reads);
    const before = reads.count();
    const seen = await tapToOpen(page, page.locator(`a[href="${path}"]`), { path, ready: backReady(page) });
    expect(seen.sampled, "no frame of the change was sampled").toBeGreaterThan(0);
    expect.soft(reads.count() - before, "the tap fetched the program").toBe(0);
    expect(seen.skeletons, "frames that showed the skeleton").toBe(0);
  });
});

test("Save in the set editor goes back to the exercise with no skeleton", async ({ page }) => {
  await openWorkout(page);
  await openFirstExercise(page);
  const exercisePath = new URL(page.url()).pathname;
  await page.getByTestId("set-prescription").first().click();
  await page.waitForURL(/\/sets\/\d+$/);
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeVisible();

  const seen = await tapToOpen(page, save, {
    path: exercisePath,
    ready: page.getByTestId("set-row").first(),
  });
  expect(seen.sampled, "no frame of the change was sampled").toBeGreaterThan(0);
  expect(seen.skeletons, "frames that showed the skeleton instead of the sets").toBe(0);
});

test("Back a second after a logged set shows the workout list with no skeleton", async ({ page }) => {
  await openWorkout(page);
  const workoutPath = new URL(page.url()).pathname;
  const reads = pageReads(page, (u) => isPage(u, workoutPath));
  await openFirstExercise(page);
  // The exercise screen's first load of the list.
  await lookAtScreen(reads);
  const before = reads.done();

  const toggle = page.getByTestId("set-row").first().getByRole("button", { name: "Log set 1" });
  await tapAndSave(page, toggle);
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  // A lifter who logs the last set of an exercise goes Back right after. The
  // save dropped the list; it must be in again a second later.
  await expect.poll(() => reads.done(), { timeout: 1_000 }).toBeGreaterThan(before).catch(() => {});

  const seen = await tapToOpen(page, backLink(page), { path: workoutPath, ready: page.getByTestId("exercise-row").first() });
  expect(seen.sampled, "no frame of the change was sampled").toBeGreaterThan(0);
  expect(seen.skeletons, "frames that showed the skeleton instead of the list").toBe(0);
});

for (const sport of ["bike", "run"] as const) {
  test(`Back from the ${sport} screen shows the workout list with no skeleton`, async ({ page }, testInfo) => {
    const db = testDb();
    const user = await db.query.users.findFirst({ where: eq(users.email, e2eUser(testInfo.parallelIndex).email) });
    const userId = user!.id;
    await db.delete(workoutSessions).where(eq(workoutSessions.userId, userId));
    await db.update(users).set({ enduranceEnabled: true }).where(eq(users.id, userId));
    await db.delete(athleteThresholds).where(eq(athleteThresholds.userId, userId));
    const programId = await insertStepProgram(db, userId, {
      v: 2,
      sport,
      name: `Early ${sport}`,
      steps: [{ type: "work", end: { type: "time", seconds: 1200 }, target: { metric: "hr", anchor: "lthr", zone: 2 } }],
    });
    const [pe] = await db.select({ id: programExercises.id }).from(programExercises).where(eq(programExercises.programId, programId));
    const workoutPath = `/programs/${programId}/workout`;

    // Opened straight, as after the app comes back on this screen: Back goes
    // to the workout list by its link, not by a step back.
    const saves = trackActions(page);
    await page.goto(`${workoutPath}/exercises/${pe.id}`);
    await expect(page.getByTestId(`${sport}-exercise`).filter({ visible: true })).toBeVisible();
    // The screen starts the workout's session with a save, which drops what
    // was loaded before it: look once that is over.
    await saves();
    await lookAtScreen(pageReads(page, workoutPath));
    const seen = await tapToOpen(page, backLink(page), { path: workoutPath, ready: page.getByTestId("exercise-row").first() });
    expect(seen.sampled, "no frame of the change was sampled").toBeGreaterThan(0);
    expect(seen.skeletons, "frames that showed the skeleton instead of the list").toBe(0);
  });
}

test("the Workout tab does not load the workout page on screen by its path alone", async ({ page }) => {
  await openWorkout(page);
  // A workout page with a query, as one opened for a planned session (?planned=<id>).
  await page.goto(page.url() + "?from=e2e");
  const workoutPath = new URL(page.url()).pathname;
  const bare = pageReads(page, (u) => isPage(u, workoutPath));
  await page.reload();
  await expect(page.getByTestId("exercise-row").first()).toBeVisible();
  await lookAtScreen(bare);
  expect(bare.count(), "reads of the workout page without its query").toBe(0);
});
