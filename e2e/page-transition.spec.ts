import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures/test";
import { backLink, openFirstExercise, openFirstSetEditor, openWorkout } from "./helpers";

/**
 * Page transitions animate what we drive, and stand down for what the platform
 * drives.
 *
 * The bug this guards: in a standalone PWA on iOS an edge swipe runs the
 * system's own interactive back transition. The app then ran its slide as well,
 * so one gesture moved the screen twice. The system gesture cannot be cancelled
 * from JavaScript, so the fix is for the app to stand down on `popstate`.
 *
 * `router.back()` also arrives as `popstate` and must be exempt, or every Back
 * control we draw goes dead. Those call sites mark their intent.
 *
 * Playwright cannot perform the iOS edge gesture, but `goBack()` produces the
 * same `popstate` the gesture does, which is the signal the app branches on.
 * The gesture's feel still wants a check on a real device.
 */

/** Largest horizontal translation applied to a page layer while `action` runs. */
async function maxSlide(page: Page, action: () => Promise<void>): Promise<number> {
  await page.evaluate(() => {
    const w = window as unknown as { __tx: number[]; __stop?: () => void };
    w.__tx = [];
    let stop = false;
    w.__stop = () => {
      stop = true;
    };
    const tick = () => {
      for (const el of Array.from(document.querySelectorAll(".page-layer"))) {
        const t = getComputedStyle(el as HTMLElement).transform;
        if (t && t !== "none") {
          // matrix(a, b, c, d, tx, ty)
          const m = t.match(/matrix\(([^)]+)\)/);
          if (m) {
            const parts = m[1].split(",").map((n) => parseFloat(n.trim()));
            if (parts.length >= 5) w.__tx.push(Math.abs(parts[4]));
          }
        }
      }
      if (!stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  await action();
  // A sampling window, not a wait for a condition: the frames are recorded
  // above while this runs, and it must outlast the 240ms slide.
  // eslint-disable-next-line no-restricted-syntax
  await page.waitForTimeout(700);

  return page.evaluate(() => {
    const w = window as unknown as { __tx: number[]; __stop?: () => void };
    w.__stop?.();
    return w.__tx.length ? Math.max(...w.__tx) : 0;
  });
}

/**
 * Wait until no page layer is mid-slide, so a measurement starts from rest
 * rather than catching the tail of the previous transition.
 */
async function transitionsSettled(page: Page) {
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

// A real slide crosses most of a 390px viewport; anything under this is either
// no animation at all or sub-pixel noise.
const SLID = 50;

test("a push into a deeper route animates", async ({ page }) => {
  test.setTimeout(120_000);
  await openWorkout(page);
  await transitionsSettled(page);

  const slide = await maxSlide(page, async () => {
    await openFirstExercise(page);
  });

  console.log(`TRANSITION push: maxSlide=${Math.round(slide)}px`);
  expect(slide, "an in-app push should slide").toBeGreaterThan(SLID);
});

test("a platform history navigation does not animate on top of the system", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openWorkout(page);
  await openFirstExercise(page);
  await transitionsSettled(page);

  // goBack() raises the same popstate the iOS edge swipe raises.
  const slide = await maxSlide(page, async () => {
    await page.goBack();
    // Part of the sampling window (see maxSlide).
    // eslint-disable-next-line no-restricted-syntax
    await page.waitForTimeout(300);
  });

  console.log(`TRANSITION history-pop: maxSlide=${Math.round(slide)}px`);
  expect(slide, "the app must not slide over the system's own gesture").toBeLessThan(
    SLID,
  );
});

test("our own Back still animates even though it is also a popstate", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openWorkout(page);
  await openFirstExercise(page);
  await transitionsSettled(page);
  await openFirstSetEditor(page);
  await transitionsSettled(page);

  // Save runs markProgrammaticBack() then router.back().
  const save = page.getByRole("button", { name: /^Save$/ }).first();
  await expect(save).toBeVisible({ timeout: 10_000 });

  const slide = await maxSlide(page, async () => {
    await save.click();
    // Part of the sampling window (see maxSlide).
    // eslint-disable-next-line no-restricted-syntax
    await page.waitForTimeout(300);
  });

  console.log(`TRANSITION programmatic-back: maxSlide=${Math.round(slide)}px`);
  expect(slide, "a Back control we drew should keep its slide").toBeGreaterThan(SLID);
});

test("Back to a tab root slides back, though both pages sit at tab depth", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/more");
  await page.getByRole("link", { name: /Settings/ }).first().click();
  await page.waitForURL((u) => u.pathname === "/settings");
  await transitionsSettled(page);

  // BackLink pops history: a back we initiated, so ours to animate. By depth
  // alone /settings to /more is a tab switch, which does not slide.
  const back = backLink(page);
  await expect(back).toHaveText("More");
  const slide = await maxSlide(page, async () => {
    await back.click();
    await page.waitForURL((u) => u.pathname === "/more");
  });

  console.log(`TRANSITION back-link pop: maxSlide=${Math.round(slide)}px`);
  expect(slide, "Back should slide back").toBeGreaterThan(SLID);
});

/**
 * Where the incoming page comes from while `action` runs: the signed
 * horizontal offset of the newest page layer that is furthest from rest.
 * Positive is from the right (forward), negative from the left (back), 0 none.
 */
async function incomingFrom(page: Page, action: () => Promise<void>): Promise<number> {
  await page.evaluate(() => {
    const w = window as unknown as { __in: number[]; __stopIn?: () => void };
    w.__in = [];
    let stop = false;
    w.__stopIn = () => {
      stop = true;
    };
    const tick = () => {
      const layer = Array.from(document.querySelectorAll(".page-layer")).at(-1);
      const m = layer && getComputedStyle(layer as HTMLElement).transform.match(/matrix\(([^)]+)\)/);
      if (m) w.__in.push(parseFloat(m[1].split(",")[4]));
      if (!stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await action();
  // A sampling window, as in maxSlide: it must outlast the 240ms slide.
  // eslint-disable-next-line no-restricted-syntax
  await page.waitForTimeout(700);
  return page.evaluate(() => {
    const w = window as unknown as { __in: number[]; __stopIn?: () => void };
    w.__stopIn?.();
    return w.__in.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0);
  });
}

test("opening the exercise page from a set list slides forward, though its URL is higher", async ({ page }) => {
  test.setTimeout(120_000);
  await openWorkout(page);
  await openFirstExercise(page);
  await transitionsSettled(page);

  const from = await incomingFrom(page, async () => {
    await page.locator('a[href^="/exercises/"]').first().click();
    await page.waitForURL(/\/exercises\/\d+$/);
  });

  console.log(`TRANSITION set list > exercise page: incoming x=${Math.round(from)}px`);
  expect(from, "a page the user opens comes in from the right").toBeGreaterThan(SLID);
  // The old page is gone once the slide ends: a page left behind keeps its effects running.
  await expect(page.locator(".page-layer")).toHaveCount(1);
});

test("a tab bar tap from inside a workout does not slide", async ({ page }) => {
  test.setTimeout(120_000);
  await openWorkout(page);
  await openFirstExercise(page);
  await transitionsSettled(page);

  const slide = await maxSlide(page, async () => {
    await page.getByRole("link", { name: "Programs" }).click();
    await page.waitForURL((u) => u.pathname === "/programs");
  });

  console.log(`TRANSITION tab from workout: maxSlide=${Math.round(slide)}px`);
  expect(slide, "a tab switch does not slide, as in iOS").toBeLessThan(SLID);
});
