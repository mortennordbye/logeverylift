import type { Page, Request, TestInfo } from "@playwright/test";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import {
  exercises,
  programExercises,
  programSets,
  programs,
  seasons,
  trainingCycles,
  users,
  workoutSessions,
} from "../src/db/schema";
import { e2eUser } from "./fixtures/env";
import { testDb } from "./fixtures/reset";
import { expect, test } from "./fixtures/test";
import { trackActions, waitForLiveSession } from "./helpers";

/**
 * A page's skeleton looks like the page: the same title, in the same place and
 * the same font.
 *
 * The bugs: Finish workout showed the workout list's skeleton, a set editor
 * showed the set list again, History's title jumped down when the page came
 * (its skeleton had no Back row), and a season form showed a list page. Each
 * screen here is opened the way a user opens it, from its parent page, with
 * the page's data held back, so the skeleton stays up to be measured. Then the
 * data is let through and the page's title must sit where the skeleton's did.
 *
 * src/__tests__/page-skeletons.test.ts checks that every page has a skeleton.
 */

type Ids = Awaited<ReturnType<typeof ids>>;
type Case = { from: string; to: string; title: string };

/** Soft, so one run lists every screen that is off, not only the first. */
const soft = expect.configure({ soft: true });

/** Ids of the seeded account's data, and a season of its own (the seed has none). */
async function ids(workerIndex: number) {
  const db = testDb();
  const user = await db.query.users.findFirst({ where: eq(users.email, e2eUser(workerIndex).email) });
  const userId = user!.id;
  const [program] = await db
    .select({ id: programs.id })
    .from(programs)
    .where(and(eq(programs.userId, userId), isNull(programs.deletedAt)))
    .orderBy(asc(programs.id))
    .limit(1);
  const [pe] = await db
    .select({ id: programExercises.id })
    .from(programExercises)
    .where(and(eq(programExercises.programId, program.id), isNull(programExercises.deletedAt)))
    .orderBy(asc(programExercises.orderIndex))
    .limit(1);
  const [set] = await db
    .select({ id: programSets.id })
    .from(programSets)
    .where(and(eq(programSets.programExerciseId, pe.id), isNull(programSets.deletedAt)))
    .limit(1);
  const [cycle] = await db
    .select({ id: trainingCycles.id })
    .from(trainingCycles)
    .where(eq(trainingCycles.userId, userId))
    .limit(1);
  const [bench] = await db
    .select({ id: exercises.id })
    .from(exercises)
    .where(and(eq(exercises.name, "Bench Press"), eq(exercises.isCustom, false)));
  const [session] = await db
    .select({ id: workoutSessions.id })
    .from(workoutSessions)
    .where(eq(workoutSessions.userId, userId))
    .orderBy(desc(workoutSessions.date))
    .limit(1);
  const [season] = await db
    .insert(seasons)
    .values({ userId, name: "Spring block", startDate: "2027-01-04", endDate: "2027-04-25" })
    .returning({ id: seasons.id });
  return { userId, p: program.id, pe: pe.id, s: set.id, c: cycle.id, ex: bench.id, h: session.id, se: season.id };
}

/**
 * Holds every page data request until `release()`; prefetches pass, and the
 * paths they were for are noted, since the skeleton comes with the prefetch.
 */
async function holdPageData(page: Page) {
  let held = false;
  let release: () => void = () => {};
  let gate = Promise.resolve();
  let waiting = 0;
  // Prefetches: the paths asked for, how many are open, when the last one moved.
  const prefetched = new Set<string>();
  let open = 0;
  let moved = 0;
  const isPrefetch = (req: Request) => !!req.headers()["next-router-prefetch"];
  page.on("request", (req) => {
    if (!isPrefetch(req)) return;
    prefetched.add(new URL(req.url()).pathname);
    open++;
    moved = Date.now();
  });
  const done = (req: Request) => {
    if (!isPrefetch(req)) return;
    open--;
    moved = Date.now();
  };
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  await page.route("**/*", async (route) => {
    const h = route.request().headers();
    if (held && h.rsc === "1" && !h["next-router-prefetch"]) {
      waiting++;
      await gate;
      waiting--;
    }
    await route.continue().catch(() => {});
  });
  return {
    /**
     * The prefetch of `path` has come in full: asked for, and no prefetch open
     * or started for a moment (the route tree comes first, then its segments).
     */
    prefetchedQuietly: (path: string) => prefetched.has(path) && open === 0 && Date.now() - moved > 300,
    /** Page data requests held now. */
    waiting: () => waiting,
    hold() {
      held = true;
      gate = new Promise((r) => (release = r));
    },
    release() {
      held = false;
      release();
    },
  };
}

type TitleBox = { x: number; y: number; size: string; family: string; transform: string } | null;

/**
 * The topmost element on the visible page whose own text is `title`, with
 * where it is drawn and in which font. Text is compared before CSS upper case,
 * so a display title written "Change history" matches.
 */
function readTitle(page: Page, title: string): Promise<TitleBox> {
  return page.evaluate((title) => {
    const layers = Array.from(document.querySelectorAll(".page-layer"));
    const layer = layers.at(-1);
    if (!layer) return null;
    const norm = (s: string | null) => (s ?? "").replace(/\s+/g, " ").trim();
    let best: { x: number; y: number; size: string; family: string; transform: string } | null = null;
    for (const el of Array.from(layer.querySelectorAll<HTMLElement>("*"))) {
      if (norm(el.textContent) !== title) continue;
      // The innermost element with the text, not each of its wrappers.
      if (Array.from(el.children).some((c) => norm(c.textContent) === title)) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const cs = getComputedStyle(el);
      if (!best || r.top < best.y) {
        best = { x: Math.round(r.left), y: Math.round(r.top), size: cs.fontSize, family: cs.fontFamily, transform: cs.textTransform };
      }
    }
    return best;
  }, title);
}

/**
 * The slide is over: only the new page's layer is left, and it is at rest.
 * One layer is not enough. A leaving page is also removed by a timer
 * (PageLayer in src/components/features/PageTransition.tsx), and when WebKit
 * holds back a frame (CI) that timer fires before the new page's slide has
 * started, so the new page is still off screen to the right.
 */
const slideOver = (page: Page) =>
  page.evaluate(() => {
    const layers = document.querySelectorAll<HTMLElement>(".page-layer");
    if (layers.length !== 1) return false;
    const [layer] = layers;
    if (layer.dataset.slide !== "in" && layer.dataset.slide !== "rest") return false;
    return !layer.getAnimations().some((a) => (a as CSSTransition).transitionProperty === "transform");
  });
const layerHtml = (page: Page) =>
  page.evaluate(() => Array.from(document.querySelectorAll(".page-layer")).at(-1)?.innerHTML ?? "");
const here = (page: Page) => page.evaluate(() => location.pathname + location.search);

async function checkSkeleton(page: Page, gate: Awaited<ReturnType<typeof holdPageData>>, c: Case, testInfo: TestInfo) {
  const actionsDone = trackActions(page);
  await page.goto(c.from);
  // "load", not "networkidle": some pages keep a request open (Friends polls).
  await page.waitForLoadState("load");
  // Pages that save as they open (Friends marks what it read, a workout starts
  // its session) refresh the router, which drops what was prefetched. The
  // workout's start can come after a quiet moment, so wait for the session.
  if (c.from.includes("/workout")) await waitForLiveSession(page);
  await actionsDone();
  // As a link on the page would: the skeleton comes with the prefetch.
  await page.evaluate((to) => (window as unknown as { next: { router: { prefetch(u: string): void } } }).next.router.prefetch(to), c.to);
  const path = new URL(c.to, "http://x").pathname;
  await expect.poll(() => gate.prefetchedQuietly(path), { message: `${c.to}: no prefetch` }).toBe(true);

  gate.hold();
  await page.evaluate((to) => (window as unknown as { next: { router: { push(u: string): void } } }).next.router.push(to), c.to);
  // With a skeleton the new page shows at once; without one the old page
  // stays until the data comes.
  const shown = await expect
    .poll(() => here(page), { timeout: 5_000 })
    .toBe(c.to)
    .then(() => true, () => false);
  soft(shown, `${c.to} (from ${c.from}): no skeleton; the old page stays until the data comes`).toBe(true);
  if (!shown) {
    gate.release();
    await expect.poll(() => here(page)).toBe(c.to);
    return;
  }
  // The slide is over: only the new page's layer is left, showing its skeleton.
  await expect.poll(() => slideOver(page)).toBe(true);
  // A page with no data to wait for came whole with the prefetch: no skeleton to check.
  if (gate.waiting() === 0) {
    gate.release();
    return;
  }
  const skeletonHtml = await layerHtml(page);
  const skeleton = await readTitle(page, c.title);
  await testInfo.attach("skeleton", { body: await page.screenshot(), contentType: "image/png" });
  soft(skeleton, `${c.to} (from ${c.from}): the skeleton shows no "${c.title}"`).not.toBeNull();

  // A held request can be another one (a refresh) while the page came whole:
  // then the layer has no placeholders and does not change.
  const placeholders = await page.locator(".page-layer").last().locator(".animate-pulse").count();
  gate.release();
  const came = await expect
    .poll(() => layerHtml(page), { timeout: placeholders ? 10_000 : 3_000 })
    .not.toBe(skeletonHtml)
    .then(() => true, () => false);
  if (!came && !placeholders) return;
  expect(came, `${c.to}: the page never came`).toBe(true);
  if (!skeleton) return;
  await soft
    .poll(async () => {
      const loaded = await readTitle(page, c.title);
      if (!loaded) return "no title on the page";
      const off = [];
      if (Math.abs(loaded.y - skeleton.y) > 4) off.push(`y ${skeleton.y} → ${loaded.y}`);
      if (Math.abs(loaded.x - skeleton.x) > 4) off.push(`x ${skeleton.x} → ${loaded.x}`);
      if (loaded.size !== skeleton.size) off.push(`size ${skeleton.size} → ${loaded.size}`);
      if (loaded.family !== skeleton.family) off.push(`font ${skeleton.family} → ${loaded.family}`);
      if (loaded.transform !== skeleton.transform) off.push(`case ${skeleton.transform} → ${loaded.transform}`);
      return off.join(", ") || "same";
    }, { message: `${c.to} (from ${c.from}): the title moves or changes when the page comes` })
    .toBe("same");
}

/** Each screen, opened from the page a user opens it from. */
const CASES: { name: string; admin?: boolean; make: (i: Ids) => Case }[] = [
  // Workout
  { name: "workout add exercise", make: ({ p }) => ({ from: `/programs/${p}/workout`, to: `/programs/${p}/workout/add-exercise`, title: "Add Exercise" }) },
  { name: "workout finish", make: ({ p }) => ({ from: `/programs/${p}/workout`, to: `/programs/${p}/workout/finish`, title: "Workout Complete" }) },
  { name: "workout edit set", make: ({ p, pe, s }) => ({ from: `/programs/${p}/workout/exercises/${pe}`, to: `/programs/${p}/workout/exercises/${pe}/sets/${s}`, title: "Edit Set" }) },
  { name: "workout add set", make: ({ p, pe }) => ({ from: `/programs/${p}/workout/exercises/${pe}`, to: `/programs/${p}/workout/exercises/${pe}/sets/new`, title: "Add Set" }) },
  { name: "new workout", make: () => ({ from: "/", to: "/new-workout", title: "New Workout" }) },
  // Programs
  { name: "program edit set", make: ({ p, pe, s }) => ({ from: `/programs/${p}/exercises/${pe}`, to: `/programs/${p}/exercises/${pe}/sets/${s}`, title: "Edit Set" }) },
  { name: "program add set", make: ({ p, pe }) => ({ from: `/programs/${p}/exercises/${pe}`, to: `/programs/${p}/exercises/${pe}/sets/new`, title: "Add Set" }) },
  { name: "program add exercise", make: ({ p }) => ({ from: `/programs/${p}`, to: `/programs/${p}/add-exercise`, title: "Exercises" }) },
  // More
  { name: "exercises", make: () => ({ from: "/more", to: "/exercises", title: "Exercises" }) },
  { name: "history", make: () => ({ from: "/more", to: "/history", title: "History" }) },
  { name: "history session", make: ({ h }) => ({ from: "/history", to: `/history/${h}`, title: "History" }) },
  { name: "settings", make: () => ({ from: "/more", to: "/settings", title: "Settings" }) },
  { name: "add to iPhone", make: () => ({ from: "/settings", to: "/more/install", title: "Add to iPhone" }) },
  { name: "calendar", make: () => ({ from: "/more", to: "/more/calendar", title: "Calendar" }) },
  { name: "progress", make: () => ({ from: "/more", to: "/more/metrics", title: "Progress" }) },
  { name: "account", make: () => ({ from: "/more", to: "/more/account", title: "Account" }) },
  { name: "profile", make: () => ({ from: "/more/account", to: "/more/account/profile", title: "Profile" }) },
  { name: "measurement log", make: () => ({ from: "/more/account/measurements", to: "/more/account/measurements/log", title: "Cancel" }) },
  { name: "friends", make: () => ({ from: "/more", to: "/more/friends", title: "Friends" }) },
  { name: "add friends", make: () => ({ from: "/more/friends", to: "/more/friends/search", title: "Add Friends" }) },
  { name: "shared programs", make: () => ({ from: "/more/friends", to: "/more/friends/shared-programs", title: "Shared Programs" }) },
  { name: "feedback", make: () => ({ from: "/more", to: "/more/feedback", title: "Feedback" }) },
  // Plan
  { name: "cycle change history", make: ({ c }) => ({ from: `/cycles/${c}`, to: `/cycles/${c}/history`, title: "Change history" }) },
  { name: "weekly template", make: ({ c }) => ({ from: `/cycles/${c}`, to: `/cycles/${c}/template`, title: "Weekly template" }) },
  { name: "recently deleted", make: () => ({ from: "/cycles", to: "/cycles/deleted", title: "Recently deleted" }) },
  { name: "new season", make: () => ({ from: "/cycles", to: "/seasons/new", title: "New season" }) },
  { name: "edit season", make: ({ se }) => ({ from: `/seasons/${se}`, to: `/seasons/${se}/edit`, title: "Edit season" }) },
  { name: "add a phase", make: ({ se }) => ({ from: `/seasons/${se}`, to: `/seasons/${se}/phases/new`, title: "Add a phase" }) },
  // Admin
  { name: "admin tools", admin: true, make: () => ({ from: "/more", to: "/more/admin", title: "Admin Tools" }) },
  { name: "admin users", admin: true, make: () => ({ from: "/more/admin", to: "/more/admin/users", title: "Users" }) },
  { name: "admin insights", admin: true, make: () => ({ from: "/more/admin", to: "/more/admin/insights", title: "Insights" }) },
  { name: "admin invite tokens", admin: true, make: () => ({ from: "/more/admin", to: "/more/admin/tokens", title: "Invite Tokens" }) },
  { name: "admin feedback", admin: true, make: () => ({ from: "/more/admin", to: "/more/admin/feedback", title: "Feedback" }) },
  { name: "admin AI models", admin: true, make: () => ({ from: "/more/admin", to: "/more/admin/ai-models", title: "AI Models" }) },
];

test.describe("skeleton matches its page", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  for (const { name, admin, make } of CASES) {
    test(name, async ({ page, context }, testInfo) => {
      const data = await ids(testInfo.parallelIndex);
      if (admin) {
        await testDb().update(users).set({ role: "admin" }).where(eq(users.id, data.userId));
        await context.clearCookies({ name: /session_data/ });
      }
      try {
        const gate = await holdPageData(page);
        await checkSkeleton(page, gate, make(data), testInfo);
      } finally {
        // The reset runs before a spec, not after: an account left admin would
        // log in as admin at the next run's setup, and keep that role in its
        // session cookie for the first minutes of the run.
        if (admin) await testDb().update(users).set({ role: "user" }).where(eq(users.id, data.userId));
      }
    });
  }
});
