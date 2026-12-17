import type { Page, Request } from "@playwright/test";
import { eq } from "drizzle-orm";
import { programExercises, programSets } from "../src/db/schema";
import { testDb } from "./fixtures/reset";
import { expect, test } from "./fixtures/test";
import { openFirstExercise, openFirstSetEditor, openWorkout, trackActions } from "./helpers";

/**
 * A save that revalidates re-renders the page it was sent from in its own
 * response. These saves also called `router.refresh()` after it, so the
 * server rendered the page a second time and the phone fetched it again.
 */

/** Reads of the current page's data (rsc, not a prefetch, not an action) from now on. */
function pageReads(page: Page): () => number {
  const path = new URL(page.url()).pathname;
  let count = 0;
  page.on("request", (r: Request) => {
    const h = r.headers();
    if (r.method() !== "GET" || h["rsc"] !== "1" || h["next-router-prefetch"] || h["next-router-segment-prefetch"]) return;
    if (new URL(r.url()).pathname === path) count++;
  });
  return () => count;
}

/** The id in the last `/segment/<id>` of the current URL. */
const idAfter = (page: Page, segment: string) => Number(new URL(page.url()).pathname.match(new RegExp(`/${segment}/(\\d+)`))![1]);

test("deleting a set in a workout does not fetch the set list again", async ({ page }) => {
  await openWorkout(page);
  await openFirstExercise(page);
  // During the slide the workout's own Edit is still on screen; wait it out.
  const edit = page.getByRole("button", { name: "Edit", exact: true }).filter({ visible: true });
  await expect(edit).toHaveCount(1);
  await edit.click();
  const rows = page.getByTestId("set-row").filter({ visible: true });
  const before = await rows.count();
  const peId = idAfter(page, "exercises");

  const reads = pageReads(page);
  const settled = trackActions(page);
  await page.getByRole("button", { name: "Delete set 1" }).click();
  await settled();
  await page.waitForLoadState("networkidle");

  await expect(rows).toHaveCount(before - 1);
  const live = await testDb().select({ deletedAt: programSets.deletedAt }).from(programSets).where(eq(programSets.programExerciseId, peId));
  expect(live.filter((s) => s.deletedAt === null)).toHaveLength(before - 1);
  expect(reads(), "the set list was fetched again after the delete").toBe(0);
});

test("changing the exercise type in the set editor does not fetch the editor again", async ({ page }) => {
  await openWorkout(page);
  await openFirstExercise(page);
  const peId = idAfter(page, "exercises");
  await openFirstSetEditor(page);

  await page.getByRole("button", { name: /^Type/ }).click();
  const reads = pageReads(page);
  const settled = trackActions(page);
  await page.getByRole("button", { name: "Isolation", exact: true }).click();
  await settled();
  await page.waitForLoadState("networkidle");

  await expect(page.getByRole("button", { name: /^Type/ })).toContainText("Isolation");
  const [pe] = await testDb().select({ type: programExercises.exerciseType }).from(programExercises).where(eq(programExercises.id, peId));
  expect(pe.type).toBe("isolation");
  expect(reads(), "the set editor was fetched again after the save").toBe(0);
});

test("removing an exercise from the workout does not fetch the workout again", async ({ page }) => {
  await openWorkout(page);
  const link = page.locator('a[href*="/exercises/"]').first();
  const peId = Number((await link.getAttribute("href"))!.match(/\/exercises\/(\d+)/)![1]);
  const name = (await link.innerText()).split("\n")[0].trim();

  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const reads = pageReads(page);
  const settled = trackActions(page);
  await page.getByRole("button", { name: `Remove ${name}` }).click();
  await settled();
  await page.waitForLoadState("networkidle");

  await expect(page.getByRole("button", { name: `Remove ${name}` })).toHaveCount(0);
  const [pe] = await testDb().select({ deletedAt: programExercises.deletedAt }).from(programExercises).where(eq(programExercises.id, peId));
  expect(pe.deletedAt).not.toBeNull();
  expect(reads(), "the workout was fetched again after the remove").toBe(0);
});
