import { expect, test } from "./fixtures/test";

/**
 * The home title keeps its size while Big Shoulders loads. next/font has no
 * metrics for it, so the title first painted in system-ui, about half as wide
 * again, and shrank when the font came. globals.css now declares a fallback
 * face ("Big Shoulders Fallback") scaled to the same width and baseline.
 *
 * The spec sets the fallback face on a copy of the title, next to it, rather
 * than blocking the font: WebKit keeps a failed font load across reloads.
 */

test("the home title has the same size with the fallback face as with Big Shoulders", async ({ page }) => {
  await page.goto("/");
  const title = page.getByTestId("home-title");
  await expect(title).toBeVisible();

  const hasLocal = await page.evaluate(() =>
    new FontFace("probe", 'local("Arial Bold"), local("Arial-BoldMT"), local("Liberation Sans Bold"), local("LiberationSans-Bold")').load().then(
      () => true,
      () => false,
    ),
  );
  test.skip(!hasLocal, "no Arial or Liberation Sans on this machine for the fallback face");
  await page.evaluate(() => Promise.all([document.fonts.load('800 38px "Big Shoulders"'), document.fonts.load('800 38px "Big Shoulders Fallback"')]));

  const { family, real, fallback } = await title.evaluate((h1: HTMLElement) => {
    /** Text width, box height and baseline from the top of the box. */
    const measure = (el: HTMLElement) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const probe = document.createElement("span");
      probe.style.display = "inline-block";
      el.append(probe);
      const box = el.getBoundingClientRect();
      const out = { width: range.getBoundingClientRect().width, height: box.height, baseline: probe.getBoundingClientRect().bottom - box.top };
      probe.remove();
      return out;
    };
    const copy = h1.cloneNode(true) as HTMLElement;
    copy.removeAttribute("data-testid");
    copy.style.fontFamily = '"Big Shoulders Fallback"';
    h1.after(copy);
    const out = { family: getComputedStyle(h1).fontFamily, real: measure(h1), fallback: measure(copy) };
    copy.remove();
    return out;
  });

  // The title asks for the fallback face straight after Big Shoulders.
  expect(family.replace(/"/g, "")).toMatch(/^Big Shoulders, Big Shoulders Fallback,/);
  // Within 0.1 px on macOS. Linux rounds each glyph advance to whole pixels at
  // the two font sizes, which adds up to a few px over the title, so allow 3 %.
  // Without the fallback face the title was about 50 % wider.
  expect(Math.abs(fallback.width - real.width)).toBeLessThan(real.width * 0.03);
  expect(fallback.height).toBeCloseTo(real.height, 1);
  expect(Math.abs(fallback.baseline - real.baseline)).toBeLessThan(1);
});
