/**
 * The colours and launch screens of the installed app (the home-screen PWA).
 *
 * APP_BACKGROUND is `--background` from src/app/globals.css as sRGB hex:
 * `oklch(1 0 0)` in light and `oklch(0.145 0 0)` in dark. The manifest, the
 * theme-color meta (prePaintThemeScript, ThemeProvider) and the launch screens
 * use it, so the launch, the status bar and the first paint are one colour.
 * src/__tests__/pwa-shell.test.ts fails when it no longer matches globals.css.
 */
export const APP_BACKGROUND = { light: "#ffffff", dark: "#0a0a0a" } as const;

export type ColorScheme = keyof typeof APP_BACKGROUND;

/**
 * iPhone screens in portrait, in CSS pixels (points) and pixel ratio, from
 * the iPhone SE (2nd gen) to the iPhone 17 Pro Max. iOS shows a launch screen
 * only when its media query matches the device exactly.
 * Source: https://useyourloaf.com/blog/iphone-17-screen-sizes/ (2025).
 */
export const SPLASH_SCREENS = [
  { width: 375, height: 667, ratio: 2 }, // SE 2nd and 3rd gen, 8, 7, 6s
  { width: 414, height: 736, ratio: 3 }, // 8 Plus, 7 Plus, 6s Plus
  { width: 375, height: 812, ratio: 3 }, // X, XS, 11 Pro, 12 mini, 13 mini
  { width: 414, height: 896, ratio: 2 }, // XR, 11
  { width: 414, height: 896, ratio: 3 }, // XS Max, 11 Pro Max
  { width: 390, height: 844, ratio: 3 }, // 12, 12 Pro, 13, 13 Pro, 14, 16e
  { width: 428, height: 926, ratio: 3 }, // 12 Pro Max, 13 Pro Max, 14 Plus
  { width: 393, height: 852, ratio: 3 }, // 14 Pro, 15, 15 Pro, 16
  { width: 430, height: 932, ratio: 3 }, // 14 Pro Max, 15 Plus, 15 Pro Max, 16 Plus
  { width: 402, height: 874, ratio: 3 }, // 16 Pro, 17, 17 Pro
  { width: 420, height: 912, ratio: 3 }, // Air
  { width: 440, height: 956, ratio: 3 }, // 16 Pro Max, 17 Pro Max
] as const;

export type SplashScreen = (typeof SPLASH_SCREENS)[number];

/** The launch screen image of a screen, served from public/splash/ (scripts/generate-splash.ts). */
export function splashPath(screen: SplashScreen, scheme: ColorScheme): string {
  return `/splash/${scheme}-${screen.width * screen.ratio}x${screen.height * screen.ratio}.png`;
}

/** `appleWebApp.startupImage` for the root layout: one image per screen and colour scheme. */
export function startupImages(): { url: string; media: string }[] {
  return SPLASH_SCREENS.flatMap((s) =>
    (["dark", "light"] as const).map((scheme) => ({
      url: splashPath(s, scheme),
      media:
        `(device-width: ${s.width}px) and (device-height: ${s.height}px) and ` +
        `(-webkit-device-pixel-ratio: ${s.ratio}) and (orientation: portrait) and ` +
        `(prefers-color-scheme: ${scheme})`,
    })),
  );
}

/**
 * Sets the theme-color meta to the app background of `theme`, adding the meta
 * if it is not there. The pre-paint script does the same before the first
 * paint (prePaintThemeScript in src/lib/utils/accent.ts); keep the two in step.
 */
export function setThemeColor(theme: ColorScheme): void {
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.appendChild(meta);
  }
  meta.content = APP_BACKGROUND[theme];
}
