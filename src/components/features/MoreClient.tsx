"use client";

import { OpenDot } from "@/components/features/account/CoachProposals";
import { IdlePrefetch, fullLoadsAllowed } from "@/components/features/IdlePrefetch";
import { useToast } from "@/contexts/toast-context";
import { authClient } from "@/lib/auth-client";
import { DEMO_USER_EMAIL } from "@/lib/constants/demo";
import { liveFriendsBadge, subscribeFriendsBadge } from "@/lib/utils/friends-news";
import { shareApp } from "@/lib/utils/share";
import { Activity, BarChart2, CalendarDays, ChevronRight, Clock, Droplets, FileText, Library, LogOut, MapPin, MessageSquare, Settings, Share2, Shield, Sparkles, UserCircle, Users } from "lucide-react";
import Link from "next/link";
import { useState, useSyncExternalStore } from "react";

/**
 * More loads the screen of every row in full as it opens, so each opens with
 * its data and no skeleton: first the two most often opened from here (the
 * owner's phone), the rest `REST_AFTER_MS` later, Garmin, the slowest to
 * render, last.
 *
 * The router asks for the route tree of every queued load before the data of
 * any (compareQueuePriority in next's segment-cache/scheduler.js), four
 * requests at a time. With all rows at once, on a phone network (150 ms a
 * request) History came in 1 s after the tap on More; with the rest held back
 * 500 ms, by when the first two have sent their data requests, 0.4 s. For the
 * same reason the rows do not load their static shell when they come into
 * view: those shell loads went ahead of History before.
 */
const MORE_FIRST = ["/more/metrics", "/history"];
const REST_AFTER_MS = 500;

// A row either links to a page or runs an action in place.
type MoreItem = {
  label: string;
  icon: typeof Settings;
  description: string;
} & ({ href: string } | { action: "share" });

const groups: { title: string; items: MoreItem[] }[] = [
  {
    title: "Training",
    items: [
      {
        label: "History",
        href: "/history",
        icon: Clock,
        description: "All your workouts",
      },
      {
        label: "Progress",
        href: "/more/metrics",
        icon: BarChart2,
        description: "Stats, trends and personal records",
      },
      {
        label: "Calendar",
        href: "/more/calendar",
        icon: CalendarDays,
        description: "Visualise your training cycles",
      },
      {
        label: "Exercises",
        href: "/exercises",
        icon: Library,
        description: "Browse and manage exercises",
      },
    ],
  },
  {
    title: "Plan & share",
    items: [
      {
        label: "AI coach",
        href: "/more/ai-coach",
        icon: Sparkles,
        description: "Get a plan and change it",
      },
      {
        label: "Friends",
        href: "/more/friends",
        icon: Users,
        description: "Connect and share programs with friends",
      },
      {
        label: "Gym map",
        href: "/more/gyms",
        icon: MapPin,
        description: "See who trains at your gym",
      },
      {
        label: "Invite a friend",
        action: "share",
        icon: Share2,
        description: "Send a link to someone who trains",
      },
    ],
  },
  {
    title: "App",
    items: [
      {
        label: "Settings",
        href: "/settings",
        icon: Settings,
        description: "Appearance and preferences",
      },
      {
        label: "Account",
        href: "/more/account",
        icon: UserCircle,
        description: "Profile and sign out",
      },
      {
        label: "Feedback",
        href: "/more/feedback",
        icon: MessageSquare,
        description: "Report issues or suggest features",
      },
      {
        label: "Privacy & Terms",
        href: "/privacy",
        icon: FileText,
        description: "How your data is handled",
      },
    ],
  },
];

// Under Training after Progress, where the Garmin feature is enabled.
const GARMIN = "/more/garmin";
const garminItem: MoreItem = {
  label: "Garmin",
  href: GARMIN,
  icon: Activity,
  description: "HRV, sleep, activities and more",
};

// At the end of Training, with the endurance switch on (docs/plans/nutrition-and-race-day.md, 6).
const nutritionItem: MoreItem = {
  label: "Nutrition",
  href: "/more/nutrition",
  icon: Droplets,
  description: "Fuel logs, gut training, sweat tests, race plans",
};

const adminItem: MoreItem = {
  label: "Admin Tools",
  href: "/more/admin",
  icon: Shield,
  description: "Users, insights, and test data",
};

export function MoreClient({
  role,
  friendsBadge: renderedBadge,
  accountDot = false,
  friendCode,
  showGarmin,
  showAthlete = false,
}: {
  role: string;
  showGarmin: boolean;
  showAthlete?: boolean;
  friendsBadge: number;
  accountDot?: boolean;
  friendCode: string | null;
}) {
  const isAdmin = role === "admin";
  const friendsBadge = useSyncExternalStore(subscribeFriendsBadge, liveFriendsBadge, () => null) ?? renderedBadge;
  const { data: session } = authClient.useSession();
  const [stopping, setStopping] = useState(false);
  const { showToast } = useToast();
  const isImpersonating = !!session?.session.impersonatedBy;
  const isDemoMode = isImpersonating && session?.user.email === DEMO_USER_EMAIL;

  async function handleStopImpersonating() {
    setStopping(true);
    if (isDemoMode) {
      // Restore admin's active workout state that was backed up on enter
      const workoutBackup = localStorage.getItem("adminWorkoutBackup");
      const timersBackup = localStorage.getItem("adminRestTimersBackup");
      localStorage.removeItem("adminWorkoutBackup");
      localStorage.removeItem("adminRestTimersBackup");
      if (workoutBackup !== null) {
        localStorage.setItem("activeWorkout", workoutBackup);
      } else {
        localStorage.removeItem("activeWorkout");
      }
      if (timersBackup !== null) {
        localStorage.setItem("restTimerEnds", timersBackup);
      } else {
        localStorage.removeItem("restTimerEnds");
      }
    }
    await authClient.admin.stopImpersonating();
    window.location.href = "/more/admin";
  }

  async function handleShare() {
    if ((await shareApp(window.location.origin, friendCode)) === "copied") {
      showToast({ message: "Link copied" });
    }
  }

  const sections = groups.map((group) => {
    // Admin Tools sits at the end of the App group, for admins only.
    let items = isAdmin && group.title === "App" ? [...group.items, adminItem] : group.items;
    if (showGarmin && group.title === "Training") {
      const at = items.findIndex((i) => i.label === "Progress") + 1;
      items = [...items.slice(0, at), garminItem, ...items.slice(at)];
    }
    if (showAthlete && group.title === "Training") {
      items = [...items, nutritionItem];
    }
    return { title: group.title, items };
  });
  const rows = sections.flatMap((s) => s.items.flatMap((i) => ("href" in i ? [i.href] : [])));
  // The rows' own frame loads would go out before History's full load, so
  // they are off while full loads run. Where full loads are off (Data Saver,
  // 2G, 3G), the rows keep them, as before.
  const fullLoads = fullLoadsAllowed();
  const rest = [...rows.filter((href) => !MORE_FIRST.includes(href) && href !== GARMIN), ...(showGarmin ? [GARMIN] : [])];

  return (
    <div className="h-[100dvh] bg-background flex flex-col overflow-hidden">
      <IdlePrefetch paths={MORE_FIRST} full={MORE_FIRST} startAfterMs={0} />
      <IdlePrefetch paths={rest} full={rest} startAfterMs={REST_AFTER_MS} />
      <header className="flex-none px-4 pt-6 pb-4 border-b border-border">
        <h1 className="text-3xl font-bold tracking-tight">More</h1>
      </header>

      <main className="flex-1 overflow-y-auto pb-nav-safe">
        {isImpersonating && (
          <div className="px-4 pt-4 pb-2">
            <button
              onClick={handleStopImpersonating}
              disabled={stopping}
              className="flex items-center gap-3 w-full rounded-2xl bg-orange-500/10 border border-orange-500/30 px-4 py-3.5 active:opacity-70 disabled:opacity-50"
            >
              <LogOut className="w-5 h-5 text-orange-500 flex-none" />
              <div className="flex-1 text-left">
                <div className="font-medium text-orange-500">
                  {stopping ? "Returning…" : isDemoMode ? "Exit Demo Mode" : "Return to your account"}
                </div>
                <div className="text-sm text-orange-500/70">
                  {isDemoMode ? "Return to your own account" : `Viewing as ${session?.user.name}`}
                </div>
              </div>
            </button>
          </div>
        )}
        {sections.map(({ title, items }) => {
          return (
            <section key={title} className="pt-6">
              <h2 className="px-4 pb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {title}
              </h2>
              <div className="divide-y divide-border border-y border-border">
                {items.map((item) => {
                  const Icon = item.icon;
                  const rowClass =
                    "flex items-center gap-4 px-4 min-h-[56px] w-full text-left active:bg-muted/50 transition-colors";
                  const content = (
                    <>
                      <Icon className="w-5 h-5 text-muted-foreground flex-none" />
                      <div className="flex-1 min-w-0">
                        <div className="font-medium">{item.label}</div>
                        <div className="text-sm text-muted-foreground">
                          {item.description}
                        </div>
                      </div>
                      {"href" in item && item.href === "/more/friends" && friendsBadge > 0 && (
                        <span
                          aria-label={`${friendsBadge} new`}
                          className="min-w-5 h-5 px-1.5 rounded-full bg-primary text-primary-foreground text-xs font-semibold flex items-center justify-center flex-none"
                        >
                          {friendsBadge}
                        </span>
                      )}
                      {/* A coach proposal waits in Account › Training numbers (docs/plans/strict-targets.md, decision 9). */}
                      {"href" in item && item.href === "/more/account" && accountDot && <OpenDot label="Coach proposal open" />}
                      <ChevronRight className="w-4 h-4 text-muted-foreground flex-none" />
                    </>
                  );
                  return "href" in item ? (
                    <Link key={item.href} href={item.href} prefetch={fullLoads ? false : null} className={rowClass}>
                      {content}
                    </Link>
                  ) : (
                    <button key={item.label} onClick={handleShare} className={rowClass}>
                      {content}
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}
      </main>
    </div>
  );
}
