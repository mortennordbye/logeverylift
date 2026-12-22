import type { Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { programs, users, workoutSessions } from "../src/db/schema";
import { e2eUser } from "./fixtures/env";
import { testDb } from "./fixtures/reset";
import { expect, test } from "./fixtures/test";
import { backLink, hydrated } from "./helpers";

/**
 * Back to a list opens it where the user left it, as on iOS. The bug: every
 * page scrolls in its own container (the body is fixed) and PageTransition
 * mounts a page again when it comes back, so History, Programs and the other
 * lists opened at the top after Back. The same list opened fresh (a tab, a
 * link) still starts at the top. src/lib/utils/scroll-memory.ts
 */

/** How far a restored list may be off, in px. */
const NEAR = 3;

async function userId(parallelIndex: number) {
  const [user] = await testDb().select({ id: users.id }).from(users).where(eq(users.email, e2eUser(parallelIndex).email));
  return user.id;
}

/** Thirty finished sessions, one a day, so History scrolls well past a screen. */
async function seedSessions(parallelIndex: number) {
  const id = await userId(parallelIndex);
  const day = 24 * 60 * 60_000;
  await testDb()
    .insert(workoutSessions)
    .values(
      Array.from({ length: 30 }, (_, i) => {
        const startTime = new Date(Date.now() - (i + 2) * day);
        return {
          userId: id,
          date: startTime.toISOString().slice(0, 10),
          startTime,
          endTime: new Date(startTime.getTime() + 45 * 60_000),
          isCompleted: true,
        };
      }),
    );
}

async function seedPrograms(parallelIndex: number) {
  const id = await userId(parallelIndex);
  await testDb()
    .insert(programs)
    .values(Array.from({ length: 30 }, (_, i) => ({ userId: id, name: `Scroll program ${String(i).padStart(2, "0")}` })));
}

/** No page is mid-slide. */
async function slidesDone(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll(".page-layer")).every((el) => {
          const t = getComputedStyle(el as HTMLElement).transform;
          return t === "none" || /^matrix\(1, 0, 0, 1, 0, 0\)$/.test(t);
        }),
      ),
    )
    .toBe(true);
}

/**
 * Scrolls the list that holds the links matching `links` (and starting with
 * `text`) down by `by` px. Returns the link nearest the top of the list's
 * view, its offset from the list's top edge, and its centre to tap.
 *
 * The tap goes to that point, not through `locator.click()`: Playwright
 * scrolls a link it clicks, which would move the list the test measures.
 */
async function scrollList(page: Page, links: string, text: string, by: number) {
  // Measured at rest: mid-slide, the tap point would be off.
  await slidesDone(page);
  type Left = { scrollTop: number; href: string; offset: number; x: number; y: number };
  let left: Left | null = null;
  // Polled: the list may still be streaming in, too short to scroll.
  await expect
    .poll(async () => {
      left = await page.evaluate(
        async ({ links, text, by }) => {
          // Next keeps recent pages mounted but hidden: the rows on screen.
          const rows = Array.from(document.querySelectorAll<HTMLElement>(links)).filter(
            (a) => a.getClientRects().length > 0 && (a.textContent ?? "").trim().startsWith(text),
          );
          let list: HTMLElement | null = rows[0]?.parentElement ?? null;
          while (list && !(list.scrollHeight > list.clientHeight + by && /auto|scroll/.test(getComputedStyle(list).overflowY))) {
            list = list.parentElement;
          }
          if (!list) return null;
          list.scrollTop = by;
          // The scroll event fires on the next frame.
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const top = list.getBoundingClientRect().top;
          const item = rows.find((a) => a.getBoundingClientRect().top >= top)!;
          const box = item.getBoundingClientRect();
          return {
            scrollTop: list.scrollTop,
            href: item.getAttribute("href")!,
            offset: box.top - top,
            x: box.left + box.width / 2,
            y: box.top + box.height / 2,
          };
        },
        { links, text, by },
      );
      return left !== null;
    })
    .toBe(true);
  // A tap before React runs loads the page in full, and the position is gone.
  const { href } = left! as Left;
  await hydrated(page.locator(`a[href="${href}"]`).filter({ visible: true }).first());
  return left! as Left;
}

/**
 * From now on, records each frame where the link `href` is on the current
 * page: its list's scroll offset and the link's offset from the list's top.
 */
async function watchFrames(page: Page, href: string) {
  await page.evaluate((href) => {
    const w = window as unknown as { __frames: { scrollTop: number; offset: number }[]; __stop: boolean };
    w.__frames = [];
    w.__stop = false;
    const tick = () => {
      const layer = Array.from(document.querySelectorAll<HTMLElement>(".page-layer")).find(
        (el) => !el.dataset.slide?.startsWith("out-"),
      );
      // Next keeps recent pages mounted but hidden: the copy on screen.
      const item = Array.from(layer?.querySelectorAll<HTMLElement>(`a[href="${href}"]`) ?? []).find(
        (a) => a.getClientRects().length > 0,
      );
      if (item) {
        let list: HTMLElement | null = item.parentElement;
        while (list && !/auto|scroll/.test(getComputedStyle(list).overflowY)) list = list.parentElement;
        if (list) {
          w.__frames.push({
            scrollTop: list.scrollTop,
            offset: item.getBoundingClientRect().top - list.getBoundingClientRect().top,
          });
        }
      }
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, href);
}

/**
 * Every frame since `watchFrames`, taken once the link is on screen and no
 * page is mid-slide, plus a few frames more.
 */
async function framesAfterSlide(page: Page, href: string) {
  await expect(page.locator(`a[href="${href}"]`).filter({ visible: true }).first()).toBeVisible();
  await slidesDone(page);
  return page.evaluate(async () => {
    const w = window as unknown as { __frames: { scrollTop: number; offset: number }[]; __stop: boolean };
    for (let i = 0; i < 5; i++) await new Promise((r) => requestAnimationFrame(r));
    w.__stop = true;
    return w.__frames;
  });
}

/** The list came back where it was, in every frame it was on screen. */
function expectRestored(frames: { scrollTop: number; offset: number }[], left: { scrollTop: number; offset: number }) {
  expect(frames.length, "the list was on screen").toBeGreaterThan(0);
  for (const f of frames) {
    expect(Math.abs(f.scrollTop - left.scrollTop), `scrollTop ${f.scrollTop}, left at ${left.scrollTop}`).toBeLessThanOrEqual(NEAR);
    expect(Math.abs(f.offset - left.offset), `item offset ${f.offset}, left at ${left.offset}`).toBeLessThanOrEqual(NEAR);
  }
}

async function listScrollTop(page: Page, links: string) {
  await expect(page.locator(links).filter({ visible: true }).first()).toBeVisible();
  return page.evaluate((links) => {
    const row = Array.from(document.querySelectorAll<HTMLElement>(links)).find((a) => a.getClientRects().length > 0);
    let list = row?.parentElement ?? null;
    while (list && !/auto|scroll/.test(getComputedStyle(list).overflowY)) list = list.parentElement;
    return list?.scrollTop ?? -1;
  }, links);
}

const SESSION_LINKS = 'a[href^="/history/"]';

test("History: Back returns to the spot in the list, a fresh open starts at the top", async ({ page }, testInfo) => {
  await seedSessions(testInfo.parallelIndex);
  await page.goto("/more");
  await page.locator('a[href="/history"]').first().click();
  await page.waitForURL((u) => u.pathname === "/history");

  const left = await scrollList(page, SESSION_LINKS, "", 600);
  expect(left.scrollTop).toBe(600);
  await page.mouse.click(left.x, left.y);
  await page.waitForURL((u) => u.pathname === left.href);

  // Our Back control.
  await watchFrames(page, left.href);
  await backLink(page).click();
  await page.waitForURL((u) => u.pathname === "/history");
  expectRestored(await framesAfterSlide(page, left.href), left);

  // The edge swipe's pop.
  await page.goForward();
  await page.waitForURL((u) => u.pathname === left.href);
  await expect(backLink(page)).toBeVisible();
  await watchFrames(page, left.href);
  await page.goBack();
  await page.waitForURL((u) => u.pathname === "/history");
  expectRestored(await framesAfterSlide(page, left.href), left);

  // Opened fresh from the More tab: the top.
  await page.getByRole("navigation").locator('a[href="/more"]').click();
  await page.waitForURL((u) => u.pathname === "/more");
  await page.locator('a[href="/history"]').first().click();
  await page.waitForURL((u) => u.pathname === "/history");
  expect(await listScrollTop(page, SESSION_LINKS)).toBe(0);
});

test("a list scrolled before React runs keeps its spot too", async ({ page }, testInfo) => {
  await seedPrograms(testInfo.parallelIndex);
  let start = () => {};
  const scrolled = new Promise<void>((r) => (start = r));
  await page.route("**/_next/static/**/*.js*", async (route) => {
    await scrolled;
    await route.continue().catch(() => {});
  });
  await page.goto("/programs", { waitUntil: "commit" });
  const row = page.locator('a[href^="/programs/"]').filter({ hasText: "Scroll program", visible: true }).first();
  await expect(row).toBeVisible();
  await row.evaluate((el) => {
    let list = el.parentElement!;
    while (!/auto|scroll/.test(getComputedStyle(list).overflowY)) list = list.parentElement!;
    list.scrollTop = 500;
  });
  start();
  const left = await scrollList(page, 'a[href^="/programs/"]', "Scroll program", 500);
  await page.mouse.click(left.x, left.y);
  await page.waitForURL((u) => u.pathname === left.href);
  await watchFrames(page, left.href);
  await backLink(page).click();
  await page.waitForURL((u) => u.pathname === "/programs");
  expectRestored(await framesAfterSlide(page, left.href), left);
});

test("Programs: Back returns to the spot in the list, the tab starts at the top", async ({ page }, testInfo) => {
  await seedPrograms(testInfo.parallelIndex);
  await page.goto("/programs");
  const left = await scrollList(page, 'a[href^="/programs/"]', "Scroll program", 500);
  expect(left.scrollTop).toBe(500);
  await page.mouse.click(left.x, left.y);
  await page.waitForURL((u) => u.pathname === left.href);

  // Our Back control.
  await watchFrames(page, left.href);
  await backLink(page).click();
  await page.waitForURL((u) => u.pathname === "/programs");
  expectRestored(await framesAfterSlide(page, left.href), left);

  // The edge swipe's pop.
  await page.goForward();
  await page.waitForURL((u) => u.pathname === left.href);
  await expect(backLink(page)).toBeVisible();
  await watchFrames(page, left.href);
  await page.goBack();
  await page.waitForURL((u) => u.pathname === "/programs");
  expectRestored(await framesAfterSlide(page, left.href), left);

  // The Programs tab from inside a program: the list from the top.
  await page.goForward();
  await page.waitForURL((u) => u.pathname === left.href);
  await expect(backLink(page)).toBeVisible();
  await page.getByRole("navigation").locator('a[href="/programs"]').click();
  await page.waitForURL((u) => u.pathname === "/programs");
  expect(await listScrollTop(page, `a[href="${left.href}"]`)).toBe(0);
});
