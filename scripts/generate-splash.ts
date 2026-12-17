/**
 * Generates the iPhone launch screens in public/splash/: the app background
 * with the app icon in the middle, at a quarter of the screen width, one PNG
 * per screen size (SPLASH_SCREENS) in a dark and a light version. The root
 * layout links them (appleWebApp.startupImage).
 *
 * Run after changing the icon, the background colour or the screen list:
 *   pnpm exec tsx scripts/generate-splash.ts
 */
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { APP_BACKGROUND, SPLASH_SCREENS, splashPath, type ColorScheme } from "../src/lib/pwa-shell";

// sharp is not a direct dependency; Next.js brings it for image optimisation.
// Its types are not resolvable from the repo root, hence the `any`.
const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const sharp: any = createRequire(require.resolve("next/package.json"))("sharp");

const root = join(__dirname, "..");
const icon = join(root, "public/icon-512x512.png");

/** The icon at `size` px with the iOS home-screen corner radius (about 22.5 % of the side). */
async function roundedIcon(size: number): Promise<Buffer> {
  const r = Math.round(size * 0.225);
  const mask = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${r}" ry="${r}"/></svg>`,
  );
  return sharp(icon)
    .resize(size, size)
    .composite([{ input: mask, blend: "dest-in" }])
    .png()
    .toBuffer();
}

async function main() {
  mkdirSync(join(root, "public/splash"), { recursive: true });
  for (const screen of SPLASH_SCREENS) {
    const width = screen.width * screen.ratio;
    const height = screen.height * screen.ratio;
    const size = Math.round(width / 4);
    const logo = await roundedIcon(size);
    for (const scheme of ["dark", "light"] as ColorScheme[]) {
      const out = join(root, "public", splashPath(screen, scheme));
      await sharp({ create: { width, height, channels: 3, background: APP_BACKGROUND[scheme] } })
        .composite([{ input: logo, left: Math.round((width - size) / 2), top: Math.round((height - size) / 2) }])
        .png({ compressionLevel: 9, palette: false })
        .toFile(out);
      console.log(`  ${out.replace(root, ".")}`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
