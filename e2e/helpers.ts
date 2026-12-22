import { expect, type Locator, type Page, type Request, type Response, type Route } from "@playwright/test";

/**
 * Tap a control that saves through Server Actions, and wait for every write it
 * starts to finish.
 *
 * The app saves optimistically everywhere — the UI shows the new value while
 * the request is still going. A spec that reloads on the strength of that
 * cancels the write mid-flight and then fails on the reloaded value, which
 * reads exactly like the action rejecting the input. Two different specs lost
 * time to it, on this branch and on main.
 *
 * Waiting on a single response is not enough either: one tap can fan out into
 * several actions (a rest change reorders the sets, then writes each set whose
 * rest moved), and they run in sequence, so "nothing in flight" is briefly true
 * between them. Hence the quiet period rather than a single await. Requests are
 * matched on the next-action header so ordinary RSC traffic doesn't count.
 */
export async function tapAndSave(
  page: Page,
  control: Locator,
  {
    bodyIncludes,
    quietMs = 500,
    startTimeoutMs = 5_000,
    timeoutMs = 20_000,
    attempts = 2,
  }: {
    /**
     * Fragment of the action's serialised arguments, e.g. `'"requiredHits":2'`.
     * Without it any action counts — including the background ones this page
     * fires on its own, which is enough to mask a tap that never landed.
     */
    bodyIncludes?: string;
    quietMs?: number;
    startTimeoutMs?: number;
    timeoutMs?: number;
    attempts?: number;
  } = {},
): Promise<void> {
  const isAction = (r: Request) =>
    r.method() === "POST" &&
    Boolean(r.headers()["next-action"]) &&
    (bodyIncludes === undefined || (r.postData() ?? "").includes(bodyIncludes));

  let inFlight = 0;
  let started = 0;
  let lastActivity = Date.now();
  // A request settles once, at whichever of the events below comes first.
  const tracked = new Set<Request>();
  const onRequest = (r: Request) => {
    if (!isAction(r)) return;
    tracked.add(r);
    inFlight++;
    started++;
    lastActivity = Date.now();
  };
  const onSettled = (r: Request) => {
    if (!tracked.delete(r)) return;
    inFlight--;
    lastActivity = Date.now();
  };
  // Settled at the response headers, as in `trackActions` below.
  const onResponse = (res: Response) => onSettled(res.request());

  page.on("request", onRequest);
  page.on("response", onResponse);
  page.on("requestfinished", onSettled);
  page.on("requestfailed", onSettled);

  try {
    for (let attempt = 0; attempt < attempts; attempt++) {
      started = 0;
      inFlight = 0;
      tracked.clear();
      await control.click();

      // A tap that lands while the route is re-rendering is accepted and then
      // lost — the repo hits this on WebKit throughout. Retrying the tap is the
      // only reliable answer; the alternative is a spec that reports a write
      // failure the app never made.
      const startBy = Date.now() + startTimeoutMs;
      while (started === 0 && Date.now() < startBy) {
        // Polls the request counters above; expect.poll can't express the
        // re-tap fallback this loop feeds.
        // eslint-disable-next-line no-restricted-syntax
        await page.waitForTimeout(100);
      }
      if (started === 0) continue;

      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (inFlight === 0 && Date.now() - lastActivity >= quietMs) return;
        // Polls the request counters above; expect.poll can't express the
        // re-tap fallback this loop feeds.
        // eslint-disable-next-line no-restricted-syntax
        await page.waitForTimeout(100);
      }
      throw new Error("Server Actions never finished");
    }
    throw new Error(
      `tap never produced a Server Action request${bodyIncludes ? ` matching ${bodyIncludes}` : ""}`,
    );
  } finally {
    page.off("request", onRequest);
    page.off("response", onResponse);
    page.off("requestfinished", onSettled);
    page.off("requestfailed", onSettled);
  }
}

/**
 * Shared navigation into a workout screen.
 *
 * Specs used to enter through the dashboard's "Start Today's Workout" link,
 * but that CTA only renders when the user's training cycle schedules a program
 * for the current weekday — the seed schedules Mon/Wed/Fri. On the other four
 * days the dashboard renders "No program today" instead and every spec failed
 * on its first assertion with "element(s) not found", which reads like a real
 * regression and isn't one. The /new-workout picker lists every program
 * regardless of the day, so it is the stable entry point.
 */

/**
 * Dismiss the readiness check-in sheet and wait until it is really gone.
 *
 * The sheet does not mount on load: `WorkoutSessionClient` decides to show it
 * from client session state, and `ReadinessSheet` then waits a further 300ms
 * before sliding in. A short probe therefore runs *before the sheet exists*,
 * finds no Skip button and returns, and the sheet arrives afterwards over its
 * `fixed inset-0 z-50` backdrop — swallowing the caller's next tap. That is
 * what made `rest-picker` fail on WebKit while passing on Chromium: the two
 * engines hydrate the dev build on different schedules, and rest-picker is the
 * only spec that *clicks* a link here instead of using `page.goto`.
 *
 * So: probe past the auto-skip deadline, then assert absence. The sheet
 * unmounts on confirm (`showReadiness && <ReadinessSheet/>`), so "hidden" is a
 * real detach and not an opacity-0 element Playwright would still call visible.
 */
export async function dismissReadinessSheet(page: Page) {
  // The sheet is triggered by the session going live, a Server Action round
  // trip after hydration, and then slides in 300ms later. Probing for it with
  // isVisible() answered at once (it ignores its timeout), so on a slow runner
  // the probe ran in that gap, found nothing, and the sheet arrived over the
  // next step of the spec. It shows exactly when no readiness answer is
  // stored, so decide from that instead of from timing.
  await waitForLiveSession(page);
  const answered = await page.evaluate(() => localStorage.getItem("workoutReadiness") !== null);
  const skipBtn = page.getByRole("button", { name: "Skip" });
  if (!answered) {
    // Wait for the readiness save, not just the tap. A spec that navigates
    // straight on cancels it client-side, `confirmReadiness` retries from the
    // page being unloaded, and that dropped retry never reports finished or
    // failed, so a `trackActions` wait started earlier never sees zero.
    const sid = await page.evaluate(() => JSON.parse(localStorage.getItem("activeWorkout") ?? "{}").sessionId);
    await tapAndSave(page, skipBtn, { bodyIncludes: `[${sid},`, attempts: 1, startTimeoutMs: 10_000 });
  }
  await expect(skipBtn).toBeHidden({ timeout: 10_000 });
}

/**
 * Track Server Action requests on `page` from now on. The returned function
 * resolves once none is in flight and none has started for `quietMs`.
 *
 * For flows that save behind the UI without a single tap to hang it on (a drag
 * fires a reorder and then rest writes). `networkidle` is no substitute: it
 * counts every request, and it can resolve before the action has started.
 */
export function trackActions(
  page: Page,
  quietMs = 500,
  isTracked = (r: Request) => r.method() === "POST" && Boolean(r.headers()["next-action"]),
): () => Promise<void> {
  let inFlight = 0;
  let lastActivity = Date.now();
  // Only requests seen starting count. One already in flight when tracking
  // began would otherwise finish as a decrement, leave the count at -1, and
  // the wait below would never see zero.
  // Each tracked request with the number of the event that started it.
  const tracked = new Map<Request, number>();
  let events = 0;
  let lastDocument = 0;
  page.on("request", (r) => {
    events++;
    if (!isTracked(r)) return;
    tracked.set(r, events);
    inFlight++;
    lastActivity = Date.now();
  });
  const done = (r: Request) => {
    if (!tracked.delete(r)) return;
    inFlight--;
    lastActivity = Date.now();
  };
  // Done at the response headers: Next sends them only after the action has
  // run, so the write is in. Waiting for the body is not safe: a client
  // navigation can drop it mid-stream, and on Playwright 1.64 that request
  // then reports neither finished nor failed.
  page.on("response", (res) => {
    events++;
    const r = res.request();
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) lastDocument = events;
    done(r);
  });
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  // A page load (goto, reload) cancels the old page's actions, and Chromium
  // reports one cancelled before its response as neither finished nor failed
  // (e2e/track-actions.spec.ts). Once the new page has loaded, every action
  // started before its document arrived is gone.
  page.on("domcontentloaded", () => {
    for (const [r, started] of tracked) if (started < lastDocument) done(r);
  });
  return async () => {
    await expect
      .poll(() => inFlight === 0 && Date.now() - lastActivity >= quietMs, { timeout: 20_000, intervals: [100] })
      .toBe(true);
  };
}

/**
 * The element's box once it has stopped moving.
 *
 * For manual pointer input (a long press, a drag). `click()` waits for the
 * element to be stable by itself; `mouse.down()` at coordinates does not, and a
 * screen that has just been pushed is still finishing its slide-in for ~120ms.
 * A press read off a box mid-slide lands beside the control.
 */
export async function stableBox(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  let previous = "";
  let box: Awaited<ReturnType<Locator["boundingBox"]>> = null;
  await expect
    .poll(
      async () => {
        box = await locator.boundingBox();
        const key = box ? `${box.x},${box.y},${box.width},${box.height}` : "";
        const still = key !== "" && key === previous;
        previous = key;
        return still;
      },
      { intervals: [50], timeout: 10_000 },
    )
    .toBe(true);
  return box!;
}

/**
 * Wait until React runs on the element. Before that a tap on a button is lost,
 * a tap on a link loads the page in full, and typed text is reset. React tags
 * hydrated nodes with its props.
 */
export async function hydrated(control: Locator): Promise<void> {
  await expect.poll(() => control.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps")))).toBe(true);
}

/**
 * Wait until the open bottom sheet stands still. On a slow runner WebKit
 * reports a control in a sliding sheet as stable, and then the tap or the
 * typed text misses it.
 */
export async function sheetAtRest(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const panel = document.querySelector('.sheet-panel[data-state="open"]');
        return panel !== null && panel.getAnimations().length === 0;
      }),
    )
    .toBe(true);
}

/** Wait until the workout page has created or restored its session. */
export async function waitForLiveSession(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      try {
        return JSON.parse(localStorage.getItem("activeWorkout") ?? "{}").sessionId != null;
      } catch {
        return false;
      }
    },
    undefined,
    { timeout: 15_000 },
  );
}

/** Every program's workout href, in picker order. */
export async function programWorkoutHrefs(page: Page): Promise<string[]> {
  await page.goto("/new-workout");
  // On a day the active cycle schedules a program, the picker leads with that
  // cycle card and collapses the full list behind "Different program"
  // (NewWorkoutClient). The seed schedules Mon/Wed/Fri, so without this the
  // whole suite finds no links three days a week and reports it as "element(s)
  // not found" — a missing prerequisite dressed up as a regression.
  const showAll = page.getByRole("button", { name: "Different program" });
  // waitFor, not isVisible: isVisible ignores its timeout and answers at once,
  // so a cycle card still rendering read as "no card" and the list stayed
  // collapsed on scheduled days.
  if (await showAll.waitFor({ state: "visible", timeout: 5_000 }).then(() => true, () => false)) {
    await showAll.click();
  }
  const links = page.locator('a[href^="/programs/"][href$="/workout"]');
  await expect(links.first()).toBeVisible({ timeout: 10_000 });
  // Read every href in one DOM pass. Resolving them one locator at a time
  // races the list's own re-render and hangs waiting for an nth() that no
  // longer exists.
  return links.evaluateAll((els) =>
    els.map((el) => el.getAttribute("href")).filter((h): h is string => h !== null),
  );
}

/** Opens the first program's exercise list, ready for a set to be tapped. */
export async function openWorkout(page: Page): Promise<void> {
  const [href] = await programWorkoutHrefs(page);
  await page.goto(href);
  // Wait for the page before probing for the sheet: the sheet is mounted from
  // client state, so probing straight after goto can beat it into existence.
  await expect(page.locator('a[href*="/exercises/"]').first()).toBeVisible({
    timeout: 10_000,
  });
  await dismissReadinessSheet(page);
}

/** Tap the first exercise on the workout page and wait for its set list. */
export async function openFirstExercise(page: Page): Promise<void> {
  const link = page.locator('a[href*="/exercises/"]').first();
  const href = await link.getAttribute("href");
  if (!href) throw new Error("No exercise link on the workout page");

  await link.click();
  await page.waitForURL(`**${href}`);
}

/** Tap the first set row to open its edit view, and wait for the route. */
export async function openFirstSetEditor(page: Page): Promise<void> {
  const row = page.getByTestId("set-prescription").first();
  await expect(row).toBeVisible({ timeout: 10_000 });
  await row.click();
  await page.waitForURL(/\/sets\/\d+$/);
}

/**
 * Opens the set list of the first timed exercise found in any program.
 *
 * Timed exercises are identified by their set summary, which renders each set
 * as mm:ss (`buildSetSummary` + `setToken`). The summary is its own line under
 * the exercise name, and the first token is always a set — so a timed exercise
 * is one whose summary line *starts* with mm:ss.
 *
 * "Contains mm:ss and no kg" is the tempting test and it is wrong: every
 * summary appends rest tokens ("8 reps; 01:30; ..."), and a bodyweight
 * exercise has no kg either, so Pull-up matched and the spec then timed out
 * hunting for a Duration control that a rep-based set does not have.
 *
 * Scanning across programs rather than only today's matters because the seed
 * puts the one timed exercise (Plank) on Upper Body, scheduled one weekday.
 *
 * Throws rather than skipping — the seed guarantees a timed exercise exists, so
 * finding none is a real failure, not a missing prerequisite.
 */
export async function openTimedExercise(page: Page): Promise<void> {
  for (const href of await programWorkoutHrefs(page)) {
    await page.goto(href);
    const exerciseLinks = page.locator('a[href*="/exercises/"]');
    await expect(exerciseLinks.first()).toBeVisible({ timeout: 10_000 });
    await dismissReadinessSheet(page);
    const timedHref = await exerciseLinks.evaluateAll((els) => {
      const timed = els.find((el) =>
        /^\d{2}:\d{2}\b/m.test((el as HTMLElement).innerText),
      );
      return timed ? timed.getAttribute("href") : null;
    });
    if (timedHref) {
      await page.goto(timedHref);
      return;
    }
  }
  throw new Error(
    "No timed exercise in any program. The seed adds Plank to Upper Body — " +
      "re-run `docker-compose exec app pnpm db:seed-fake --force`.",
  );
}

/**
 * The header's Back control (BackLink) on the current page. Filtered to the
 * visible one, last in the DOM: Next keeps recent pages mounted but hidden,
 * and during a slide the outgoing page is still on screen before the new one.
 */
export function backLink(page: Page): Locator {
  return page.getByTestId("back-link").filter({ visible: true }).last();
}

/**
 * Stop the page clock where it is: from then on only `runFor` and the like
 * move it. Playwright has no "pause now": `pauseAt` takes a time, and throws
 * "Cannot fast-forward to the past" when the page clock has already passed it.
 * On a slow machine more than the margin can pass between reading the page's
 * time and the pause, so a miss reads the time again, with a wider margin. A
 * miss has already stopped the clock, so the second try lands.
 */
export async function freezeClock(page: Page): Promise<void> {
  for (let ahead = 50; ; ahead *= 2) {
    const now = await page.evaluate(() => Date.now());
    try {
      await page.clock.pauseAt(now + ahead);
      return;
    } catch (e) {
      if (!String(e).includes("Cannot fast-forward to the past") || ahead > 5_000) throw e;
    }
  }
}

/**
 * The page clock for ride and run mode. The specs move the stored ride back
 * and run the stopped page clock forward by the same amount; the server's
 * clock does not move. So after each jump the phone's clock offset (server
 * time minus page time, `applyView` in useRide) must drop by the jump, and
 * only a Server Action reply can tell the page that. A reply measures the
 * offset by the page time its request left and its answer came in. A
 * request that leaves mid-jump (`runFor` fires the timers in it) and is
 * answered after it measures the offset wrong by half the rest of the jump,
 * and the page takes that when the old offset is further off still: the page
 * then counts ahead, which can end a step or the ride early. A reply that
 * lands mid-jump (`runFor` yields to the page between timers) is wrong too.
 *
 * So `jump(ms)` keeps every reply off the jump:
 *
 * - A heartbeat that leaves during the jump gets a 503, as from a server the
 *   phone could not reach (the app ignores a heartbeat that does not get
 *   through). Server Actions run one at a time, so held heartbeats (one per
 *   10 s) would queue up and each answer late. Not an abort: WebKit reports
 *   an aborted fetch as an uncaught page error.
 * - Any other Server Action that leaves during the jump (a step save, a tap
 *   sent after its burst) waits until the jump is over.
 * - After the jump the page gets a `pageshow` (the app's own "back in front"
 *   resync): its `getRide` leaves and is answered on the stopped clock, so
 *   it measures the exact offset and reads the moved ride.
 *
 * Until that reply the page keeps the ride it read and the old offset, so it
 * counts the jump itself, and its timers fire at their ride times.
 * `settled()` waits until no Server Action is in flight: move the stored
 * ride only then. Install it before the first page loads, and keep the page
 * clock paused across `jump`.
 */
export function rideClock(page: Page, quietMs = 200) {
  let lastActivity = Date.now();
  const tracked = new Set<Request>();
  const isAction = (r: Request) => r.method() === "POST" && Boolean(r.headers()["next-action"]);
  page.on("request", (r) => {
    // A page load drops the old page's requests, and on Playwright 1.64 one
    // dropped that way can report neither finished nor failed.
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) tracked.clear();
    if (!isAction(r)) return;
    tracked.add(r);
    lastActivity = Date.now();
  });
  const done = (r: Request) => {
    if (!tracked.delete(r)) return;
    lastActivity = Date.now();
  };
  // Done at the response headers, as in `trackActions`.
  page.on("response", (res) => done(res.request()));
  page.on("requestfinished", done);
  page.on("requestfailed", done);

  const held: (() => void)[] = [];
  // Routed only for the jump: routing every request slows page loads, and a
  // tap on a page still loading can be lost.
  const hold = async (route: Route) => {
    const r = route.request();
    if (isAction(r)) {
      if ((r.postData() ?? "").includes('"kind":"heartbeat"')) return route.fulfill({ status: 503, contentType: "text/plain", body: "Not reached" });
      await new Promise<void>((release) => held.push(release));
    }
    await route.fallback();
  };

  const settled = async () => {
    await expect
      .poll(() => tracked.size === 0 && Date.now() - lastActivity >= quietMs, { timeout: 20_000, intervals: [50] })
      .toBe(true);
  };
  const jump = async (ms: number) => {
    await page.route("**/*", hold);
    try {
      await page.clock.runFor(ms);
    } finally {
      await page.unroute("**/*", hold);
    }
    // Server Actions run in order: the held ones go first, then the resync.
    await page.evaluate(() => window.dispatchEvent(new Event("pageshow")));
    held.splice(0).forEach((release) => release());
    await settled();
  };
  return { settled, jump };
}

/**
 * Page data reads (rsc, not a prefetch, not an action) started from now on, of
 * `path` or of the URLs `path` accepts.
 */
export function pageReads(page: Page, path: string | ((url: URL) => boolean)): { count: () => number; done: () => number } {
  let started = 0;
  let finished = 0;
  const matches = typeof path === "string" ? (u: URL) => u.pathname === path : path;
  const isRead = (r: Request) => {
    const h = r.headers();
    return (
      r.method() === "GET" &&
      h["rsc"] === "1" &&
      !h["next-router-prefetch"] &&
      !h["next-router-segment-prefetch"] &&
      matches(new URL(r.url()))
    );
  };
  page.on("request", (r) => {
    if (isRead(r)) started++;
  });
  page.on("requestfinished", (r) => {
    if (isRead(r)) finished++;
  });
  return { count: () => started, done: () => finished };
}

/** One frame of a screen change, as `sampleFrames` saw it. */
export type Frame = {
  path: string;
  /** Page layers on screen: more than one while a slide runs. */
  layers: number;
  /** Set rows in the top layer. */
  rows: number;
  /** Exercise rows of the workout list on screen, outside a page that is leaving. */
  exercises: number;
  /** The page's clock (`Date.now()`) at the frame. */
  at: number;
  /** Loading skeletons (`data-skeleton`) on screen, outside a page that is leaving. */
  skeletons: number;
};

/**
 * Samples every frame from now on. The returned function stops the sampling
 * and gives the frames.
 */
export async function sampleFrames(page: Page): Promise<() => Promise<Frame[]>> {
  await page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop?: () => void };
    w.__frames = [];
    let stop = false;
    w.__stop = () => {
      stop = true;
    };
    const tick = () => {
      const layers = document.querySelectorAll(".page-layer");
      const top = layers[layers.length - 1];
      w.__frames.push({
        path: location.pathname,
        layers: layers.length,
        rows: top ? top.querySelectorAll('[data-testid="set-row"]').length : 0,
        exercises: [...document.querySelectorAll('[data-testid="exercise-row"]')].filter(
          (el) => el.getClientRects().length > 0 && !el.closest('.page-layer[data-slide^="out-"]'),
        ).length,
        at: Date.now(),
        skeletons: [...document.querySelectorAll("[data-skeleton]")].filter(
          (el) => !el.closest('.page-layer[data-slide^="out-"]'),
        ).length,
      });
      if (!stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return () =>
    page.evaluate(() => {
      const w = window as unknown as { __frames: Frame[]; __stop?: () => void };
      w.__stop?.();
      return w.__frames;
    });
}

/**
 * A lifter looks at the screen for a moment before the next tap. That moment
 * is enough for an early load to come in, so wait for it, but only as long as
 * a look takes: without an early load the tap still comes, and what it shows
 * is the test.
 */
export async function lookAtScreen(reads: { done: () => number }, before = 0) {
  await expect
    .poll(() => reads.done(), { timeout: 5_000 })
    .toBeGreaterThan(before)
    .catch(() => {});
}

/** Waits until only the new page's layer is left: the slide is over. */
export async function slideOver(page: Page) {
  await expect.poll(() => page.locator(".page-layer").count()).toBe(1);
}

/**
 * Whether `url` is `path` with exactly the query `search` ("" for none).
 *
 * Reads are matched on the query too: the same page with another query is
 * another entry in the router, and another server render.
 */
export function isPage(url: URL, path: string, search = "") {
  const params = new URLSearchParams(url.search);
  params.delete("_rsc");
  const rest = params.toString();
  return url.pathname === path && (rest ? `?${rest}` : "") === search;
}

/** The frames of the change to `path` that showed a loading skeleton. */
export function skeletonFrames(frames: Frame[], path: string) {
  return frames.filter((f) => f.path === path && f.skeletons > 0).length;
}

/**
 * Taps `control` and reports how the screen it opens came in: the frames of
 * the change that showed a loading skeleton, and the page reads of the screen
 * that started after the finger came up (a read before is a load on press).
 *
 * `hold` presses as a finger does, down and then up, and holds the press until
 * a load of the screen started on press has finished (at most 3 s), as a tap
 * of the length of that load would. Without `hold` the tap is instant.
 */
export async function tapToOpen(
  page: Page,
  control: Locator,
  {
    path,
    search = "",
    ready,
    hold = false,
  }: {
    /** The path of the screen the tap opens. */
    path: string;
    /** Its query, "" for none. */
    search?: string;
    /** Visible once the screen shows its content. */
    ready: Locator;
    hold?: boolean;
  },
): Promise<{ sampled: number; skeletons: number; readsAfterTap: number }> {
  const reads = pageReads(page, (u) => isPage(u, path, search));
  const frames = await sampleFrames(page);
  let atRelease: number;
  if (hold) {
    const box = await stableBox(control);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await expect.poll(() => reads.done(), { timeout: 3_000 }).toBeGreaterThan(0).catch(() => {});
    atRelease = reads.count();
    await page.mouse.up();
  } else {
    atRelease = 0;
    await control.click();
  }
  await page.waitForURL((u) => u.pathname === path);
  await expect(ready).toBeVisible();
  await slideOver(page);
  const seen = await frames();
  return {
    sampled: seen.filter((f) => f.path === path).length,
    skeletons: skeletonFrames(seen, path),
    readsAfterTap: reads.count() - atRelease,
  };
}
