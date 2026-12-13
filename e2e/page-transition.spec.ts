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

/**
 * Samples every frame while two page layers are on screen: whether the page
 * that should be on top is the one drawn at a point both pages cover, and
 * whether the leaving page shows at a point only it covers. Returns the frames
 * where either was wrong.
 *
 * By paint order (`elementsFromPoint`), not hit testing: the layers' container
 * is hit above a leaving page, but draws nothing there.
 */
async function stackingDuring(page: Page, action: () => Promise<void>, topPath: string): Promise<string[]> {
  await page.evaluate((topPath) => {
    const w = window as unknown as { __bad: string[]; __frames: number; __stopStack?: () => void };
    w.__bad = [];
    w.__frames = 0;
    let stop = false;
    w.__stopStack = () => {
      stop = true;
    };
    // The first page layer drawn at the point, and whether anything drawn over
    // it there has a colour.
    const layerAt = (x: number, y: number) => {
      const stack = document.elementsFromPoint(x, y);
      const i = stack.findIndex((el) => el.closest(".page-layer"));
      if (i < 0) return null;
      const covered = stack.slice(0, i).some((el) => {
        const style = getComputedStyle(el);
        return style.backgroundImage !== "none" || !/rgba\(.*,\s*0\)$|transparent/.test(style.backgroundColor);
      });
      return covered ? null : stack[i].closest(".page-layer");
    };
    const tick = () => {
      const all = Array.from(document.querySelectorAll<HTMLElement>(".page-layer"));
      const top = location.pathname === topPath ? all.find((l) => !l.dataset.slide?.startsWith("out-")) : undefined;
      const under = all.find((l) => l.dataset.slide?.startsWith("out-"));
      if (all.length === 2 && top && under) {
        const a = top.getBoundingClientRect();
        const b = under.getBoundingClientRect();
        const y = Math.min(a.bottom, b.bottom, innerHeight) / 2;
        const left = Math.max(a.left, b.left, 0);
        const right = Math.min(a.right, b.right, innerWidth);
        if (right - left > 4) {
          w.__frames++;
          if (layerAt((left + right) / 2, y) !== top) w.__bad.push(`overlap ${Math.round(a.left)}/${Math.round(b.left)}`);
          // The strip only the leaving page covers, if there is one on screen.
          const only = b.left < a.left ? [Math.max(b.left, 0), Math.min(a.left, b.right)] : [Math.max(a.right, b.left), Math.min(b.right, innerWidth)];
          if (only[1] - only[0] > 4 && layerAt((only[0] + only[1]) / 2, y) !== under) w.__bad.push(`under ${Math.round(a.left)}/${Math.round(b.left)}`);
        }
      }
      if (!stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, topPath);
  await action();
  // A sampling window, as in maxSlide: it must outlast the 240ms slide.
  // eslint-disable-next-line no-restricted-syntax
  await page.waitForTimeout(700);
  const { bad, frames } = await page.evaluate(() => {
    const w = window as unknown as { __bad: string[]; __frames: number; __stopStack?: () => void };
    w.__stopStack?.();
    return { bad: w.__bad, frames: w.__frames };
  });
  expect(frames, "the slide was sampled").toBeGreaterThan(0);
  return bad;
}

test("the incoming page is drawn over the leaving one, both ways", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/more");
  await transitionsSettled(page);

  const forward = await stackingDuring(
    page,
    async () => {
      await page.getByRole("link", { name: /Settings/ }).first().click();
      await page.waitForURL((u) => u.pathname === "/settings");
    },
    "/settings",
  );
  expect(forward, "forward slide").toEqual([]);
  await transitionsSettled(page);

  const back = await stackingDuring(
    page,
    async () => {
      await backLink(page).click();
      await page.waitForURL((u) => u.pathname === "/more");
    },
    "/more",
  );
  expect(back, "back slide").toEqual([]);
});

test("Back during a slide turns the page around where it is", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/more");
  // Once there and back first, so the second visit shows Settings, and its
  // Back control, from the router cache while the slide still runs.
  await page.getByRole("link", { name: /Settings/ }).first().click();
  await backLink(page).click();
  await page.waitForURL((u) => u.pathname === "/more");
  await transitionsSettled(page);
  await expect(page.locator(".page-layer")).toHaveCount(1);

  // In the page, not through Playwright, so Back lands while the slide runs:
  // tap Settings, and as soon as /more has started to slide, tap Back. When
  // /more turns current again, read its state in the same task as the
  // commit, so a slow frame cannot hide the difference.
  const result = await page.evaluate(
    () =>
      new Promise<{ moved: number; before: number; at: number; turning: boolean }>((resolve) => {
        const more = document.querySelector<HTMLElement>(".page-layer")!;
        let moved = 0;
        const tx = () => {
          const m = getComputedStyle(more).transform.match(/matrix\(([^)]+)\)/);
          return m ? parseFloat(m[1].split(",")[4]) : 0;
        };
        let before = 0;
        const done = (at: number, turning: boolean) => {
          children.disconnect();
          slide.disconnect();
          resolve({ moved, before, at, turning });
        };
        const children = new MutationObserver((records) => {
          for (const r of records) {
            for (const n of Array.from(r.removedNodes)) if (n === more && more.isConnected) moved++;
          }
          if (!more.isConnected) done(0, false);
        });
        children.observe(more.parentElement!, { childList: true });
        // A page that turns around has a transform transition running from
        // where it was. A moved node starts none: it snaps to rest.
        const slide = new MutationObserver(() => {
          if (more.dataset.slide !== "in") return;
          const turning = more
            .getAnimations()
            .some((a) => (a as CSSTransition).transitionProperty === "transform");
          done(tx(), turning);
        });
        slide.observe(more, { attributes: true, attributeFilter: ["data-slide"] });
        Array.from(document.querySelectorAll<HTMLAnchorElement>("a"))
          .find((a) => /Settings/.test(a.textContent ?? ""))!
          .click();
        const waitToGoBack = () => {
          const back = document.querySelector<HTMLElement>('.page-layer:last-child [data-testid="back-link"]');
          if (location.pathname === "/settings" && back && Math.abs(tx()) > 1) {
            before = tx();
            back.click();
          } else requestAnimationFrame(waitToGoBack);
        };
        requestAnimationFrame(waitToGoBack);
      }),
  );

  console.log(`TRANSITION back mid-slide: ${JSON.stringify(result)}`);
  expect(result.moved, "the page coming back keeps its place in the DOM").toBe(0);
  expect(result.turning, "it turns around from where it was, no snap to rest").toBe(true);
  expect(Math.abs(result.at)).toBeGreaterThan(1);
  await expect(page.locator(".page-layer")).toHaveCount(1);
});
