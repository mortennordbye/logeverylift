import { test as base, expect } from "@playwright/test";
import { isLoopPush } from "../../src/lib/utils/back-nav";
import { authFile, e2eUser, signUpClientIp } from "./env";
import { closeResetPool, resetE2EUser } from "./reset";

/**
 * The `test` every spec imports. Its automatic fixtures:
 *
 * - **resetData** puts this worker's e2e account back to the seeded state
 *   before the spec, so specs are independent and order doesn't matter.
 * - **failOnPageError** fails the spec on any uncaught exception in the page.
 *   A crash in an effect or event handler often leaves the screen looking fine
 *   while the feature behind it is dead, and no assertion about the UI notices.
 *   That is the class of bug that used to pass the suite and then break in a
 *   real workout.
 * - **failOnLoopPush** fails the spec when the app pushes a history entry for
 *   the page it is on, or for a page above it (`isLoopPush` in
 *   src/lib/utils/back-nav.ts). Back then loops between the two. A set delete
 *   that pushed its own list made the program's Back loop (PR #330); this
 *   catches the pattern in every flow the suite walks, not only in Back specs.
 * - **failOnActionLoop** fails the spec when one Server Action is sent more
 *   than ACTION_LOOP_MAX times inside ACTION_LOOP_MS (page time) with no tap
 *   or key in between. The Friends page sent its "seen" save without end:
 *   the save's own refresh re-rendered the page, which sent it again.
 *   Nothing on screen shows such a loop.
 */

/** No flow sends one action this often; a loop does it in about a second. */
const ACTION_LOOP_MAX = 20;
const ACTION_LOOP_MS = 5_000;
export const test = base.extend<
  { resetData: void; failOnPageError: void; failOnLoopPush: void; failOnActionLoop: void },
  { resetPool: void }
>({
  resetPool: [
    async ({}, use) => {
      await use();
      await closeResetPool();
    },
    { scope: "worker", auto: true },
  ],
  // Each worker logs in as, and resets, its own account (fixtures/env.ts), so
  // specs in different workers never see each other's data.
  // `provide`, not `use`: React's hooks lint rule reads a named `use` call as a hook.
  storageState: async ({}, provide, testInfo) => {
    await provide(authFile(testInfo.parallelIndex));
  },
  // The guided player beeps through Web Audio, and WebKit has no mute flag
  // (Chromium gets --mute-audio in playwright.config.ts). Each audio context's
  // `destination` becomes a gain node at 0 in front of the real one, so the
  // app's audio code still runs in full and nothing reaches the speakers.
  //
  // Better Auth also rate limits per client IP (100 session checks per 10 s),
  // and every worker reaches the server from 127.0.0.1, so a busy run could
  // push one spec's session check into a 429. Each test's auth calls carry a
  // client IP of its own. A spec that sets its own (signup, invite) keeps it.
  context: async ({ context }, provide, testInfo) => {
    const ip = signUpClientIp(testInfo);
    await context.route("**/api/auth/**", (route) => {
      const headers = route.request().headers();
      if (headers["x-forwarded-for"]) return route.continue();
      return route.continue({ headers: { ...headers, "x-forwarded-for": ip } });
    });
    await context.addInitScript(() => {
      const Base = (window as unknown as { BaseAudioContext?: typeof BaseAudioContext }).BaseAudioContext;
      const real = Base ? Object.getOwnPropertyDescriptor(Base.prototype, "destination")?.get : undefined;
      if (!Base || !real) return;
      const silent = new WeakMap<BaseAudioContext, GainNode>();
      Object.defineProperty(Base.prototype, "destination", {
        configurable: true,
        get(this: BaseAudioContext) {
          let gain = silent.get(this);
          if (!gain) {
            gain = this.createGain();
            gain.gain.value = 0;
            gain.connect(real.call(this) as AudioDestinationNode);
            silent.set(this, gain);
          }
          return gain;
        },
      });
    });
    // framer-motion starts its Web Animations (the page slide's fade) at its own
    // frame time, which is `performance.now`. A spec that moves the page clock
    // (`page.clock`) puts that ahead of the animation timeline, so the fade of
    // the page being left waited out the jump, about 30 s, and that page stayed
    // mounted with its effects running. Start such an animation now instead.
    // On a real clock the two times agree and this changes nothing.
    await context.addInitScript(() => {
      const desc = Object.getOwnPropertyDescriptor(Animation.prototype, "startTime");
      if (!desc?.set || !desc.get) return;
      const { get, set } = desc;
      Object.defineProperty(Animation.prototype, "startTime", {
        configurable: true,
        get,
        set(this: Animation, value: CSSNumberish | null) {
          const now = this.timeline?.currentTime;
          const ahead = typeof value === "number" && typeof now === "number" && value > now;
          set.call(this, ahead ? now : value);
        },
      });
    });
    // The browser takes `navigator.onLine` from the host's network, but the
    // server it talks to is on loopback. When the host's Wi-Fi drops for a
    // moment, the app decides it is offline and queues its writes (the finish
    // page, the set writers), although the server would answer. A spec then
    // reads the database before the queue replays: cycle-day.spec.ts once saw
    // a finished workout still open. So the browser is online unless a spec
    // says otherwise with `context.setOffline`. The flag is set before the
    // real call, so the `online` and `offline` events it fires see it.
    await context.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "onLine", {
        configurable: true,
        get: () => (window as unknown as { __e2eOffline?: boolean }).__e2eOffline !== true,
      });
    });
    const setOffline = context.setOffline.bind(context);
    context.setOffline = async (offline: boolean) => {
      await Promise.all(
        context.pages().map((p) =>
          p.evaluate((v) => {
            (window as unknown as { __e2eOffline?: boolean }).__e2eOffline = v;
          }, offline),
        ),
      );
      await setOffline(offline);
    };
    await provide(context);
  },
  resetData: [
    async ({}, use, testInfo) => {
      await resetE2EUser(e2eUser(testInfo.parallelIndex).email);
      await use();
    },
    { auto: true },
  ],
  failOnPageError: [
    async ({ page }, use) => {
      const errors: string[] = [];
      // WebKit reports every request a navigation cancels as an uncaught
      // "Fetch API cannot load <url> due to access control checks" (or "Cannot
      // load blob:<url> ..." for a blob read, as MapLibre does), whether or
      // not the code that made it handles the failure (a genuinely unhandled
      // rejection shows up separately, as "Unhandled Promise Rejection"). When
      // the spec itself loaded a page just before, the cancellation is the
      // spec's doing and not a finding; so is a cancelled router read. When
      // the app cancelled one of its own writes, that is a bug: it is how the
      // set editor's router.back() killing its own write was found.
      let lastPageLoad = 0;
      page.on("request", (r) => {
        if (r.isNavigationRequest() && r.frame() === page.mainFrame()) lastPageLoad = Date.now();
      });
      page.on("pageerror", (err) => {
        // WebKit can leave this text out of `message` and put it in `stack`.
        const cancelled = /(?:Fetch API cannot|Cannot) load (\S+) due to access control checks/.exec(`${err.message}\n${err.stack ?? ""}`);
        // `?_rsc=` is the router fetching a page payload: a read, nothing lost.
        if (cancelled && (cancelled[1].includes("?_rsc=") || Date.now() - lastPageLoad < 3_000)) return;
        errors.push(err.stack ?? err.message);
      });
      await use();
      expect(errors, "uncaught exceptions in the page").toEqual([]);
    },
    { auto: true },
  ],
  failOnLoopPush: [
    async ({ context }, use) => {
      const loops: string[] = [];
      await context.exposeBinding("__e2ePush", (_source, from: string, to: string) => {
        if (isLoopPush(from, to)) loops.push(`${from} → ${to}`);
      });
      // Runs before the app's own scripts, so the app's history tag script
      // (nav-history.ts) wraps this wrapper and every router push passes here.
      await context.addInitScript(() => {
        const h = window.history;
        const push = h.pushState;
        h.pushState = function (data: unknown, unused: string, url?: string | URL | null) {
          if (url != null) {
            const to = new URL(String(url), location.href);
            if (to.origin === location.origin) {
              void (window as unknown as { __e2ePush: (from: string, to: string) => Promise<void> }).__e2ePush(
                location.pathname + location.search,
                to.pathname + to.search,
              );
            }
          }
          return push.call(h, data, unused, url);
        };
      });
      await use();
      expect(
        loops,
        "Back loop: the app pushed a page that is already behind it in history. " +
          "Refresh the same page in place (router.refresh), and leave for a page above with BackLink, useReturnTo or router.replace",
      ).toEqual([]);
    },
    { auto: true },
  ],
  failOnActionLoop: [
    async ({ context }, use) => {
      const loops = new Set<string>();
      await context.exposeBinding("__e2eActionLoop", (_source, id: string, path: string) => {
        loops.add(`${id} from ${path}`);
      });
      // In the page, before the app: a send of an action counts when no tap or
      // key came since its last send. Time is the page's own: a loop waits a
      // round trip per send, so its sends are at different times, while a
      // test's fake clock jump fires the timers it skipped (a ride's
      // heartbeats) all at one time, which counts once.
      await context.addInitScript(
        ({ max, ms }) => {
          let input = 0;
          for (const type of ["pointerdown", "keydown", "input"]) addEventListener(type, () => input++, true);
          const last = new Map<string, { input: number; times: number[] }>();
          const realFetch = window.fetch;
          window.fetch = function (req: RequestInfo | URL, init?: RequestInit) {
            const headers = init?.headers;
            const id =
              headers instanceof Headers
                ? headers.get("next-action")
                : headers && !Array.isArray(headers)
                  ? (headers as Record<string, string>)["Next-Action"] ?? (headers as Record<string, string>)["next-action"]
                  : null;
            if (id) {
              const now = Date.now();
              const seen = last.get(id);
              const times = seen && seen.input === input ? seen.times.filter((t) => now - t < ms) : [];
              if (times.at(-1) !== now) times.push(now);
              last.set(id, { input, times });
              if (times.length > max) {
                void (window as unknown as { __e2eActionLoop: (id: string, path: string) => Promise<void> }).__e2eActionLoop(
                  id,
                  location.pathname,
                );
              }
            }
            return realFetch.call(this, req, init);
          };
        },
        { max: ACTION_LOOP_MAX, ms: ACTION_LOOP_MS },
      );
      await use();
      expect(
        [...loops],
        `Server Action loop: one action sent more than ${ACTION_LOOP_MAX} times in ${ACTION_LOOP_MS / 1000} s with no tap or key in between. ` +
          "An effect that saves and then refreshes runs again on the refreshed props; send it once",
      ).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
