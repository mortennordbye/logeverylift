import manifest from "@/app/manifest";
import { APP_BACKGROUND, SPLASH_SCREENS, splashPath, startupImages } from "@/lib/pwa-shell";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Next.js brings sharp; it is not a direct dependency (scripts/generate-splash.ts).
const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const sharp: any = createRequire(require.resolve("next/package.json"))("sharp");

/**
 * The installed app's launch: the manifest colours, the theme-color and the
 * iPhone launch screens all use the app background from globals.css, and
 * every launch screen the layout links exists at the size its query names.
 */

const ROOT = process.cwd();

/** `--background` of a block in globals.css (`:root {` or `.dark {`), as sRGB hex. */
function cssBackground(selector: string): string {
  const css = readFileSync(join(ROOT, "src/app/globals.css"), "utf8");
  const block = css.slice(css.indexOf(`\n${selector} {`));
  const m = block.match(/--background:\s*oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)\)/);
  if (!m) throw new Error(`no --background in ${selector}`);
  const [l, c] = [Number(m[1]), Number(m[2])];
  // A grey (chroma 0) in OKLab is linear sRGB l³ in every channel.
  expect(c).toBe(0);
  const lin = l ** 3;
  const srgb = lin <= 0.0031308 ? 12.92 * lin : 1.055 * lin ** (1 / 2.4) - 0.055;
  const byte = Math.round(srgb * 255).toString(16).padStart(2, "0");
  return `#${byte}${byte}${byte}`;
}

/** Width and height from a PNG's IHDR chunk. */
function pngSize(file: string): { width: number; height: number } {
  const buf = readFileSync(file);
  expect(buf.subarray(1, 4).toString("ascii")).toBe("PNG");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

describe("app background", () => {
  it("is --background from globals.css in both themes", () => {
    expect(APP_BACKGROUND.light).toBe(cssBackground(":root"));
    expect(APP_BACKGROUND.dark).toBe(cssBackground(".dark"));
  });

  it("the manifest launches in the dark theme's background, the theme a new install starts in", () => {
    const m = manifest();
    expect(m.background_color).toBe(APP_BACKGROUND.dark);
    expect(m.theme_color).toBe(APP_BACKGROUND.dark);
  });
});

describe("iPhone launch screens", () => {
  const images = startupImages();
  const QUERY =
    /^\(device-width: (\d+)px\) and \(device-height: (\d+)px\) and \(-webkit-device-pixel-ratio: ([23])\) and \(orientation: portrait\) and \(prefers-color-scheme: (dark|light)\)$/;

  it("one dark and one light image per screen, from the SE to the 17 Pro Max", () => {
    expect(images).toHaveLength(SPLASH_SCREENS.length * 2);
    expect(new Set(images.map((i) => i.url)).size).toBe(images.length);
    expect(new Set(images.map((i) => i.media)).size).toBe(images.length);
    const sizes = SPLASH_SCREENS.map((s) => `${s.width}x${s.height}@${s.ratio}`);
    expect(sizes).toContain("375x667@2"); // iPhone SE
    expect(sizes).toContain("402x874@3"); // iPhone 17, 17 Pro
    expect(sizes).toContain("420x912@3"); // iPhone Air
    expect(sizes).toContain("440x956@3"); // iPhone 17 Pro Max
    for (const s of SPLASH_SCREENS) {
      expect(images.map((i) => i.url)).toEqual(expect.arrayContaining([splashPath(s, "dark"), splashPath(s, "light")]));
    }
  });

  it.each(images)("$url exists at the pixel size its media query names, on its scheme's background", async ({ url, media }) => {
    const m = media.match(QUERY);
    expect(m, media).not.toBeNull();
    const [, w, h, ratio, scheme] = m!;
    expect(url).toBe(`/splash/${scheme}-${Number(w) * Number(ratio)}x${Number(h) * Number(ratio)}.png`);
    const file = join(ROOT, "public", url);
    expect(pngSize(file)).toEqual({ width: Number(w) * Number(ratio), height: Number(h) * Number(ratio) });
    const corner: Buffer = await sharp(file).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer();
    const hex = "#" + [...corner.subarray(0, 3)].map((v) => v.toString(16).padStart(2, "0")).join("");
    expect(hex).toBe(APP_BACKGROUND[scheme as "dark" | "light"]);
  });
});
