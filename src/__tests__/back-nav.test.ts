import { globSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { backLabelFor, isLoopPush, planLeave, resolveBack, returnsByPop } from "@/lib/utils/back-nav";

const MORE = { href: "/more", label: "More" };

describe("backLabelFor", () => {
  it.each([
    ["/", "Home"],
    ["/more", "More"],
    ["/history", "History"],
    ["/history/12", "Session"],
    ["/more/metrics", "Progress"],
    ["/more/metrics?tab=records", "Progress"],
    ["/more/calendar", "Calendar"],
    ["/exercises", "Exercises"],
    ["/exercises/4", "Exercise"],
    ["/more/friends", "Friends"],
    ["/more/friends/abc-123", "Profile"],
    ["/week?w=2026-11-09", "Week"],
    ["/planned/7", "Session"],
    ["/cycles", "Plan"],
    ["/cycles/deleted", "Recently deleted"],
    ["/cycles/3", "Cycle"],
    ["/seasons/2", "Season"],
    ["/programs", "Programs"],
    ["/programs/5", "Program"],
    ["/programs/5?editing=true", "Program"],
    ["/programs/5/workout", "Workout"],
    ["/programs/5/workout/exercises/9", "Sets"],
    ["/programs/5/exercises/9?edit=true", "Sets"],
    ["/more/garmin?tab=day", "Garmin"],
    ["/more/garmin/activity/8", "Activity"],
    ["/settings", "Settings"],
    ["/more/account", "Account"],
    ["/more/account/goals-and-training", "Goals and training"],
    ["/more/account/your-data", "Your data"],
    ["/more/gyms", "Gym map"],
    ["/more/assistants", "Connection"],
    ["/more/admin", "Admin"],
    ["/more/nutrition", "Nutrition"],
    ["/more/friends/search", "Add friends"],
    ["/more/friends/shared-programs", "Shared programs"],
    ["/more/friends/abc/sessions/4", "Workout"],
    ["/more/feedback", "Feedback"],
    ["/more/coach-memory", "Memory"],
    ["/more/ai-setup", "Your plan"],
    ["/more/ai-coach", "AI coach"],
    ["/more/ai-coach/connect", "Connect an assistant"],
    ["/more/ai-coach/own-chat", "Your own AI chat"],
    ["/more/install", "Add to iPhone"],
    ["/more/assistants/changes", "Changes"],
    ["/more/admin/users", "Admin"],
    ["/cycles/3/history", "Change history"],
    ["/programs/5/history", "Change history"],
    ["/seasons/2/history", "Change history"],
    ["/planned/7/pool", "Pool view"],
    ["/privacy", "Privacy"],
    ["/terms", "Terms"],
    ["/new-workout", "New workout"],
  ])("%s is %s", (path, label) => {
    expect(backLabelFor(path)).toBe(label);
  });

  it("has no label for a route it does not know", () => {
    expect(backLabelFor("/more/unknown-page")).toBeNull();
    expect(backLabelFor("/programs/5/history/extra")).toBeNull();
  });
});

describe("resolveBack", () => {
  it("links to the fallback when there is no previous in-app page", () => {
    // Cold start, a pasted URL, the login redirect: a full page load.
    expect(resolveBack(null, "/more/metrics", MORE)).toEqual({ kind: "link", href: "/more", label: "More" });
  });

  it("pops to the previous page and names it", () => {
    expect(resolveBack("/", "/more/metrics", MORE)).toEqual({ kind: "pop", label: "Home" });
    expect(resolveBack("/history", "/history/12", { href: "/history", label: "History" })).toEqual({ kind: "pop", label: "History" });
  });

  it("keeps the fallback's own label when Back goes to the fallback", () => {
    // A friend's name or a plan name says more than the route noun.
    const parent = { href: "/more/friends/abc", label: "Ada" };
    expect(resolveBack("/more/friends/abc", "/more/friends/abc/sessions/4", parent)).toEqual({ kind: "pop", label: "Ada" });
    expect(resolveBack("/more/garmin?tab=activities", "/more/garmin/activity/8", { href: "/more/garmin?tab=activities", label: "Activities" })).toEqual({
      kind: "pop",
      label: "Activities",
    });
  });

  it("names the page it pops to when only the path matches the fallback", () => {
    // Opened from the Overview tab, Back returns to Overview, so it must not say "Activities".
    expect(resolveBack("/more/garmin?tab=overview", "/more/garmin/activity/8", { href: "/more/garmin?tab=activities", label: "Activities" })).toEqual({
      kind: "pop",
      label: "Garmin",
    });
  });

  it("says Back for a previous page it has no name for", () => {
    expect(resolveBack("/more/unknown-page", "/more/metrics", MORE)).toEqual({ kind: "pop", label: "Back" });
  });

  it.each(["/login", "/login?from=/more", "/signup", "/welcome?ref=x", "/consent", "/oauth/consent"])(
    "does not go back to %s",
    (prev) => {
      expect(resolveBack(prev, "/more/metrics", MORE)).toEqual({ kind: "link", href: "/more", label: "More" });
    },
  );

  it.each([
    "/cycles/new",
    "/seasons/new",
    "/cycles/3/edit",
    "/seasons/2/edit",
    "/programs/5/workout/finish?start=x",
    "/programs/5/add-exercise",
    "/programs/5/workout/add-exercise",
    "/programs/5/workout/exercises/9/sets/new",
    "/programs/5/exercises/9/sets/44",
    "/planned/7/play",
    "/cycles/triathlon",
  ])("does not go back into the form %s", (prev) => {
    expect(resolveBack(prev, "/cycles/3", { href: "/cycles", label: "Cycles" }).kind).toBe("link");
  });

  it("does not pop to the page it is on", () => {
    // A replace keeps the entry's tag, so a page can be tagged with itself.
    expect(resolveBack("/cycles/3", "/cycles/3", { href: "/cycles", label: "Cycles" }).kind).toBe("link");
    expect(resolveBack("/cycles/3?x=1", "/cycles/3", { href: "/cycles", label: "Cycles" }).kind).toBe("link");
  });

  it("ignores anything that is not an app path", () => {
    expect(resolveBack("https://evil.example/", "/more/metrics", MORE).kind).toBe("link");
    expect(resolveBack("//evil.example/x", "/more/metrics", MORE).kind).toBe("link");
    expect(resolveBack("", "/more/metrics", MORE).kind).toBe("link");
  });
});

/** Every page of the app as a URL, with 7 for each dynamic segment. */
const APP_PAGES = globSync("src/app/**/page.tsx").map(
  (file) => `/${file.split("/").slice(2, -1).filter((s) => !s.startsWith("(")).join("/").replace(/\[[^\]]+\]/g, "7")}`,
);

describe("resolveBack inside a workout", () => {
  const WORKOUT = "/programs/5/workout";
  const EXERCISE = `${WORKOUT}/exercises/9`;
  const toWorkout = { href: WORKOUT, label: "Workout" };

  it("finds the app's pages", () => {
    expect(APP_PAGES).toEqual(expect.arrayContaining(["/", "/more", "/more/friends", "/exercises/7", "/programs/7/workout"]));
  });

  // The Workout tab opens the last workout page from any page. Back to that
  // page, then the tab again, looped with no way to the workout.
  it.each(APP_PAGES)("goes up to the workout, not back to %s", (page) => {
    expect(resolveBack(page, EXERCISE, toWorkout)).toEqual({ kind: "link", ...toWorkout });
    const toSets = { href: EXERCISE, label: "Sets" };
    expect(resolveBack(page, `${EXERCISE}/sets/44`, toSets)).toEqual({ kind: "link", ...toSets });
  });

  it("still pops to a page of the same workout", () => {
    expect(resolveBack(WORKOUT, EXERCISE, toWorkout)).toEqual({ kind: "pop", label: "Workout" });
    expect(resolveBack(`${WORKOUT}?planned=3`, EXERCISE, toWorkout)).toEqual({ kind: "pop", label: "Workout" });
    expect(resolveBack(EXERCISE, `${EXERCISE}/sets/44`, { href: EXERCISE, label: "Sets" })).toEqual({ kind: "pop", label: "Sets" });
  });

  it("does not take another program's workout for this one", () => {
    expect(resolveBack("/programs/55/workout", EXERCISE, toWorkout)).toEqual({ kind: "link", ...toWorkout });
  });

  it("leaves pages outside the workout as they were", () => {
    expect(resolveBack(EXERCISE, "/exercises/4", { href: "/exercises", label: "Exercises" })).toEqual({ kind: "pop", label: "Sets" });
    expect(resolveBack("/more", "/more/friends", MORE)).toEqual({ kind: "pop", label: "More" });
  });
});

describe("returnsByPop", () => {
  it("pops when the page before is the target, so no duplicate entry is left", () => {
    expect(returnsByPop("/seasons/2", "/seasons/2")).toBe(true);
    expect(returnsByPop("/programs/5/workout?planned=3", "/programs/5/workout")).toBe(true);
  });

  it("replaces otherwise", () => {
    expect(returnsByPop(null, "/seasons/2")).toBe(false);
    expect(returnsByPop("/cycles", "/seasons/2")).toBe(false);
    expect(returnsByPop("//evil.example/seasons/2", "/seasons/2")).toBe(false);
  });
});

describe("planLeave", () => {
  const SEASON = ["/seasons/5"];

  it("steps back past every page of the deleted record to the page before them", () => {
    // Cycles > season > Edit > Delete: back two, to Cycles.
    expect(planLeave(["/seasons/5", "/cycles", "/more"], "/cycles", SEASON)).toEqual({ kind: "pop", steps: 2 });
    // Home > Race countdown > season > Edit > Delete: back two, to the home.
    expect(planLeave(["/seasons/5", "/"], "/cycles", SEASON)).toEqual({ kind: "pop", steps: 2 });
  });

  it("on a cold start at the record, pops to its oldest page and replaces it with the target", () => {
    expect(planLeave(["/seasons/5"], "/cycles", SEASON)).toEqual({ kind: "popThenReplace", steps: 1 });
    expect(planLeave(["/seasons/5", "/login"], "/cycles", SEASON)).toEqual({ kind: "popThenReplace", steps: 1 });
  });

  it("is a plain return when no page of the record is behind", () => {
    expect(planLeave(["/cycles"], "/cycles", SEASON)).toEqual({ kind: "pop", steps: 1 });
    expect(planLeave(["/"], "/cycles", SEASON)).toEqual({ kind: "replace" });
    expect(planLeave([], "/cycles", SEASON)).toEqual({ kind: "replace" });
  });

  it("covers the pages under the record but not a record that shares a prefix", () => {
    expect(planLeave(["/seasons/5/history", "/seasons/5", "/cycles"], "/cycles", SEASON)).toEqual({ kind: "pop", steps: 3 });
    expect(planLeave(["/seasons/55", "/cycles"], "/cycles", SEASON)).toEqual({ kind: "replace" });
  });
});

describe("isLoopPush", () => {
  it("flags a push of the same page, also with another query", () => {
    // The set delete that made the program's Back loop (PR #330).
    expect(isLoopPush("/programs/7/exercises/3", "/programs/7/exercises/3?edit=true")).toBe(true);
    expect(isLoopPush("/programs/7", "/programs/7")).toBe(true);
  });

  it("flags a push of a page above that has a Back control", () => {
    expect(isLoopPush("/programs/7/add-exercise", "/programs/7?editing=true")).toBe(true);
    expect(isLoopPush("/planned/12/play", "/planned/12")).toBe(true);
  });

  it("lets a push go to a page below, beside or elsewhere", () => {
    expect(isLoopPush("/programs/7", "/programs/7/exercises/3")).toBe(false);
    expect(isLoopPush("/programs/7/exercises/3", "/programs/7/exercises/4")).toBe(false);
    expect(isLoopPush("/programs/7/exercises/3", "/exercises/9")).toBe(false);
    expect(isLoopPush("/programs/70", "/programs/7")).toBe(false);
  });

  it("lets a push go to a tab page, which has no Back control", () => {
    expect(isLoopPush("/programs/7", "/programs")).toBe(false);
    expect(isLoopPush("/more/metrics", "/more")).toBe(false);
    expect(isLoopPush("/cycles/4", "/cycles")).toBe(false);
    expect(isLoopPush("/history/5", "/")).toBe(false);
  });

  it("lets a sign-in or welcome page push itself, as its language switch does", () => {
    expect(isLoopPush("/welcome?token=a", "/welcome?lang=no&token=a")).toBe(false);
  });

  it("ignores URLs outside the app", () => {
    expect(isLoopPush("/programs/7", "https://example.com/programs/7")).toBe(false);
  });
});
