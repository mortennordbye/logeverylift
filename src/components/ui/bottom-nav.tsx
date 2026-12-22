"use client";

import { markTabSwitch } from "@/lib/utils/nav-intent";
import { useWorkoutSession } from "@/contexts/workout-session-context";
import { useToast } from "@/contexts/toast-context";
import { getFriendsNews } from "@/lib/actions/friends";
import { setLiveFriendsBadge, takeFriendsNews } from "@/lib/utils/friends-news";
import { isAiGenerating, subscribeAiGenerating } from "@/lib/utils/ai-generating";
import { Activity, Dumbbell, MoreHorizontal, LayoutList } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { LEGAL_PATHS } from "@/lib/constants/legal";

/** The Plan form routes: each pins its primary button where the tab bar sits. */
const PLAN_FORM = /^\/(cycles\/new|cycles\/\d+\/edit|seasons\/new|seasons\/\d+\/edit|seasons\/\d+\/phases\/new|seasons\/\d+\/phases\/\d+\/week)$/;
const GUIDED = /^\/planned\/\d+\/(play|pool)$/;
/** The body measurement log flow: a full screen with the keypad open. */
const MEASURE_LOG = "/more/account/measurements/log";

const staticNavItems = [
  {
    label: "Workout",
    defaultHref: "/",
    icon: Dumbbell,
  },
  {
    label: "Plan",
    href: "/cycles",
    icon: Activity,
  },
  {
    label: "Programs",
    href: "/programs",
    icon: LayoutList,
  },
  {
    label: "More",
    href: "/more",
    icon: MoreHorizontal,
  },
];

export function BottomNav() {
  const pathname = usePathname();
  const workoutSession = useWorkoutSession();
  const workoutPath = workoutSession?.workoutPath ?? null;
  const lastWorkoutPath = workoutSession?.lastWorkoutPath ?? null;
  const [isGenerating, setIsGenerating] = useState(false);
  const [friendsBadge, setFriendsBadge] = useState(0);
  const { showToast, isToastOpen } = useToast();

  // Only match real workout routes like /programs/[id]/workout/..., not /new-workout
  const isWorkoutRoute = pathname.startsWith("/programs") && pathname.includes("/workout");

  // Keep lastWorkoutPath in context up to date as the user navigates deeper.
  // Both effects must run on every render (Rules of Hooks); the conditional
  // null-return below them comes AFTER all hooks have been called.
  useEffect(() => {
    if (isWorkoutRoute && workoutSession) {
      workoutSession.updateLastWorkoutPath(pathname);
    }
  }, [pathname, isWorkoutRoute, workoutSession]);

  // Event-driven, not polled. This used to run setInterval(500ms) for the
  // lifetime of the app to watch a localStorage key that changes a handful of
  // times ever — a permanent wakeup on a phone. See lib/utils/ai-generating.
  useEffect(() => {
    const check = () => setIsGenerating(isAiGenerating());
    check();
    return subscribeAiGenerating(check);
  }, []);

  // Friend requests, nudges and reactions waiting on the Friends page. Checked
  // when the app opens or comes back to the foreground, and when moving
  // between More, Friends and the rest, where the count changes. On Friends
  // itself it is all on screen, so the dot is off and nothing is fetched: the
  // page marks it seen in its streamed part, which can land after this effect.
  // Plan form screens with a pinned bottom bar (cycle setup, Edit details, the
  // season forms and Add phase) show no tab bar.
  // The guided player and the pool view fill the screen, and their own buttons sit where the bar would.
  const hideNav = PLAN_FORM.test(pathname) || GUIDED.test(pathname) || pathname === MEASURE_LOG || pathname === "/login" || pathname === "/signup" || pathname === "/welcome" || pathname.startsWith("/welcome/") || LEGAL_PATHS.includes(pathname);
  const badgeScope = pathname === "/more" ? "more" : pathname.startsWith("/more/friends") ? "friends" : "other";
  useEffect(() => {
    if (badgeScope === "friends") setLiveFriendsBadge(null);
    if (hideNav || badgeScope === "friends") return;
    let left = false;
    const refresh = () => {
      getFriendsNews()
        .then((r) => {
          if (!r.success) return;
          setFriendsBadge(r.data.count);
          // On Friends by now: it is all on screen there.
          if (left) return;
          setLiveFriendsBadge(r.data.count);
          // Not over a workout's Save and timer buttons. One toast at a time, and
          // a failed save matters more. Told at the next check instead.
          if (isWorkoutRoute || isToastOpen()) return;
          const message = takeFriendsNews(r.data.items);
          if (message) showToast({ message, link: { label: "View", href: "/more/friends" } });
        })
        .catch(() => {});
    };
    refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      left = true;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [hideNav, badgeScope, isWorkoutRoute, showToast, isToastOpen]);

  if (hideNav) return null;

  const isActive = (label: string, href: string) => {
    if (label === "Workout") {
      return isWorkoutRoute || pathname === "/" || pathname.startsWith("/new-workout");
    }
    if (isWorkoutRoute) {
      return false; // on workout routes only the Workout tab is active
    }
    if (href === "/more") {
      return (
        pathname.startsWith("/more") ||
        pathname.startsWith("/settings") ||
        pathname.startsWith("/history") ||
        pathname.startsWith("/exercises")
      );
    }
    // Seasons live in the Plan tab.
    if (label === "Plan") return pathname.startsWith(href) || pathname.startsWith("/seasons");
    return pathname.startsWith(href);
  };

  return (
    <nav className="fixed bottom-0 left-0 right-0 bg-background border-t border-border" style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}>
      <div className="flex items-center justify-around h-16 max-w-lg mx-auto">
        {staticNavItems.map((item) => {
          const Icon = item.icon;
          // Only use saved workout paths while there's actually an active workout.
          // After discard/finish, workoutPath is null and the tab should go home.
          const href = item.label === "Workout"
            ? (workoutPath !== null ? (lastWorkoutPath ?? workoutPath) : "/")
            : (item.href ?? "/");
          const active = isActive(item.label, href);
          const showDot = item.label === "Workout" && workoutPath !== null;
          const showGeneratingDot = item.label === "More" && isGenerating;
          const showFriendsDot = item.label === "More" && !isGenerating && friendsBadge > 0 && badgeScope !== "friends";

          return (
            <Link
              key={item.label}
              href={href}
              // Each tab loads its page in full, and again after every save
              // drops it, except the page on screen: the Workout tab's href
              // is the workout page the user is on, without its query
              // (?planned=), and loading that was a server render for nothing.
              prefetch={href !== pathname}
              // A tab switch does not slide, even to a deep workout page.
              onClick={markTabSwitch}
              suppressHydrationWarning
              aria-current={active ? "page" : undefined}
              className={`
                flex flex-col items-center justify-center gap-1 flex-1 h-full
                transition-colors
                ${
                  active
                    ? "text-primary"
                    : "text-muted-foreground active:text-foreground"
                }
              `}
            >
              {/* Both dots are always in the DOM, hidden by class rather than
                  conditionally rendered. They derive from client-only state
                  (the active-workout pointer and the AI-generating flag, both
                  localStorage), and this nav hydrates inside a Suspense
                  boundary, which React may hydrate *after* those effects have
                  run — so a conditional render made the client tree differ
                  structurally from the server HTML. A differing attribute is
                  suppressible; a missing child is not. */}
              <div className="relative">
                <Icon className="w-5 h-5" />
                <span
                  suppressHydrationWarning
                  className={`absolute -top-0.5 -right-1 w-1.5 h-1.5 bg-primary rounded-full${showDot ? "" : " hidden"}`}
                />
                <span
                  suppressHydrationWarning
                  className={`absolute -top-0.5 -right-1 w-1.5 h-1.5 bg-primary rounded-full animate-pulse${showGeneratingDot ? "" : " hidden"}`}
                />
                <span
                  suppressHydrationWarning
                  data-testid={item.label === "More" ? "friends-badge" : undefined}
                  className={`absolute -top-0.5 -right-1 w-2 h-2 bg-red-500 rounded-full${showFriendsDot ? "" : " hidden"}`}
                />
              </div>
              <span className="text-xs font-medium">{item.label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
