import { BottomNav } from "@/components/ui/bottom-nav";
import { ForegroundRefresh } from "@/components/features/ForegroundRefresh";
import { ImpersonationBanner } from "@/components/features/ImpersonationBanner";
import { PhoneSpeedLoader } from "@/components/features/PhoneSpeedLoader";
import { PressPrefetch } from "@/components/features/PressPrefetch";
import { OnboardingTutorialLoader } from "@/components/features/OnboardingTutorialLoader";
import { PageTransition } from "@/components/features/PageTransition";
import { ServiceWorkerRegistrar } from "@/components/features/ServiceWorkerRegistrar";
import { StaleWorkoutHealer } from "@/components/features/StaleWorkoutHealer";
import { UserSettingsLoader } from "@/components/features/UserSettingsLoader";
import { ViewportFix } from "@/components/features/ViewportFix";
import { ThemeProvider } from "@/components/ui/theme-provider";
import { prePaintThemeScript } from "@/lib/utils/accent";
import { PendingQueueProvider } from "@/contexts/pending-queue-context";
import { ToastProvider } from "@/contexts/toast-context";
import { WorkoutSessionProvider } from "@/contexts/workout-session-context";
import { HISTORY_TAG_SCRIPT } from "@/lib/utils/nav-history";
import { startupImages } from "@/lib/pwa-shell";
import type { Metadata, Viewport } from "next";
import { Inter, Geist_Mono } from "next/font/google";
import { Suspense } from "react";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  // Only admin screens, the MCP card and error.tsx use font-mono: no page needs it preloaded.
  preload: false,
});

export const viewport: Viewport = {
  viewportFit: "cover",
  width: "device-width",
  initialScale: 1,
  // "resizes-visual": the LAYOUT viewport stays full-screen (h-[100dvh] pages
  // never shrink, so no content reflow), but the VISUAL viewport shrinks to
  // exclude the keyboard. This allows visualViewport.height to reflect the
  // visible area, which our BottomSheet uses to lift above the keyboard and
  // ViewportFix uses to scroll inputs into view. The horizontal shift that
  // used to occur is prevented by font-size ≥ 16px on all inputs (globals.css),
  // which stops iOS from auto-zooming and panning the visual viewport.
  interactiveWidget: "resizes-visual",
  // No themeColor here: the theme is the user's choice in localStorage, so the
  // pre-paint script sets the theme-color meta to the chosen theme's
  // background and ThemeProvider updates it (setThemeColor in
  // src/lib/pwa-shell.ts). A meta from here would stay dark in light mode.
};

export const metadata: Metadata = {
  title: "LogEveryLift",
  applicationName: "LogEveryLift",
  description: "Log your sets, follow a plan built for you and see what to lift next time.",
  icons: {
    apple: "/apple-touch-icon.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* iPhone launch screens, one per screen size and colour scheme
            (scripts/generate-splash.ts). Here, not in metadata.appleWebApp:
            a page with generateMetadata (/welcome, /login) streams its
            metadata into <body>, and these belong in <head> on every page,
            where iOS looks when the app is added to the home screen. */}
        {startupImages().map((s) => (
          <link key={s.url} rel="apple-touch-startup-image" href={s.url} media={s.media} />
        ))}
        {/* Prevent flash of light mode and of the default accent — runs
            before first paint. Sets the theme class and the home's accent
            (data-accent, custom tokens) as the theme provider does. */}
        <script
          dangerouslySetInnerHTML={{
            __html: prePaintThemeScript(),
          }}
        />
        {/* Records that a route change came from the history stack — the iOS
            edge swipe or a Back button — so PageTransition can stand down and
            let the system's own gesture animation own the motion.

            This has to be a pre-hydration script, not a useEffect. The App
            Router registers its own popstate listener during hydration, and
            listeners fire in registration order, so a listener added later can
            run *after* React has already re-rendered with the new pathname.
            Whether that render is flushed synchronously varies with load, so
            the effect version misclassified swipes as pushes intermittently.
            Registering here, while the document is still parsing, is always
            first. Read and cleared in `PageTransition`. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){window.__lelHistoryNav=false;window.addEventListener('popstate',function(){window.__lelHistoryNav=true},true)})()`,
          }}
        />
        {/* Tags each history entry with the app URL it was pushed from, so
            Back can return there (BackLink). It must wrap pushState before
            Next's router loads. See src/lib/utils/nav-history.ts. */}
        <script dangerouslySetInnerHTML={{ __html: HISTORY_TAG_SCRIPT }} />
      </head>
      <body
        className={`${inter.variable} ${geistMono.variable} antialiased pb-nav-safe`}
      >
        <ThemeProvider>
          <div className="portrait-only-overlay fixed inset-0 z-[9999] items-center justify-center bg-background text-foreground text-base font-semibold text-center px-8">
            ↩ Rotate your phone to portrait mode
          </div>
          <ViewportFix />
          <ForegroundRefresh />
          <PressPrefetch />
          <ServiceWorkerRegistrar />
          {/* Reads the session (request data): its own Suspense, as the loaders below. */}
          <Suspense fallback={null}>
            <ImpersonationBanner />
          </Suspense>
          <Suspense fallback={null}>
            <PhoneSpeedLoader />
          </Suspense>
          <ToastProvider>
            <PendingQueueProvider>
              <WorkoutSessionProvider>
                {/* PageTransition and BottomNav both read usePathname(),
                    which on a dynamic-param route is request data. Under
                    cacheComponents that has to sit inside Suspense or the
                    whole route is excluded from the prerendered shell.
                    Static routes resolve the pathname at build time and are
                    unaffected; param routes stream this part in. The fallback
                    is a bare background rather than null so the shell paints
                    the right colour instead of flashing white.

                    BottomNav shares the page's boundary so the tab bar is
                    never live while the page is not hydrated. In separate
                    boundaries a tab tapped in that gap navigated, and React
                    then hydrated the old page's HTML with the new page
                    (#418). e2e/tab-before-hydration.spec.ts */}
                <Suspense fallback={<div className="h-[100dvh] bg-background" />}>
                  <PageTransition>{children}</PageTransition>
                  <BottomNav />
                </Suspense>
                <Suspense fallback={null}>
                  <OnboardingTutorialLoader />
                </Suspense>
                <Suspense fallback={null}>
                  <StaleWorkoutHealer />
                </Suspense>
                <Suspense fallback={null}>
                  <UserSettingsLoader />
                </Suspense>
              </WorkoutSessionProvider>
            </PendingQueueProvider>
          </ToastProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
