/**
 * Every page of the app, as its route pattern. Phone speed numbers are kept
 * per pattern, so a measurement never carries a real path: no program, session
 * or user id. src/__tests__/phone-speed.test.ts keeps this list equal to the
 * page.tsx files under src/app.
 */
export const PAGE_ROUTES = [
  "/",
  "/consent",
  "/cycles",
  "/cycles/[id]",
  "/cycles/[id]/edit",
  "/cycles/[id]/history",
  "/cycles/[id]/template",
  "/cycles/deleted",
  "/cycles/new",
  "/cycles/triathlon",
  "/exercises",
  "/exercises/[id]",
  "/history",
  "/history/[sessionId]",
  "/history/[sessionId]/check",
  "/login",
  "/more",
  "/more/account",
  "/more/account/[section]",
  "/more/account/gym",
  "/more/account/measurements",
  "/more/account/measurements/[part]",
  "/more/account/measurements/log",
  "/more/admin",
  "/more/admin/ai-models",
  "/more/admin/feedback",
  "/more/admin/insights",
  "/more/admin/tokens",
  "/more/admin/users",
  "/more/ai-coach",
  "/more/ai-coach/chat",
  "/more/ai-coach/connect",
  "/more/ai-coach/own-chat",
  "/more/ai-setup",
  "/more/assistants",
  "/more/assistants/changes",
  "/more/calendar",
  "/more/coach-memory",
  "/more/feedback",
  "/more/friends",
  "/more/friends/[userId]",
  "/more/friends/[userId]/sessions/[sessionId]",
  "/more/friends/search",
  "/more/friends/shared-programs",
  "/more/garmin",
  "/more/garmin/activity/[id]",
  "/more/garmin/race",
  "/more/gyms",
  "/more/install",
  "/more/metrics",
  "/more/nutrition",
  "/new-workout",
  "/oauth/consent",
  "/planned/[id]",
  "/planned/[id]/check",
  "/planned/[id]/play",
  "/planned/[id]/pool",
  "/planned/[id]/results",
  "/privacy",
  "/programs",
  "/programs/[id]",
  "/programs/[id]/add-exercise",
  "/programs/[id]/exercises/[programExerciseId]",
  "/programs/[id]/exercises/[programExerciseId]/sets/[setId]",
  "/programs/[id]/exercises/[programExerciseId]/sets/new",
  "/programs/[id]/history",
  "/programs/[id]/workout",
  "/programs/[id]/workout/add-exercise",
  "/programs/[id]/workout/exercises/[programExerciseId]",
  "/programs/[id]/workout/exercises/[programExerciseId]/sets/[setId]",
  "/programs/[id]/workout/exercises/[programExerciseId]/sets/new",
  "/programs/[id]/workout/finish",
  "/races/[id]/plan",
  "/seasons",
  "/seasons/[id]",
  "/seasons/[id]/edit",
  "/seasons/[id]/history",
  "/seasons/[id]/phases/[cycleId]/week",
  "/seasons/[id]/phases/new",
  "/seasons/new",
  "/settings",
  "/signup",
  "/terms",
  "/week",
  "/welcome",
  "/welcome/no",
] as const;

export type PageRoute = (typeof PAGE_ROUTES)[number];

const isParam = (segment: string) => segment.startsWith("[");
const split = (path: string) => path.split("/").filter(Boolean);
const PARSED = PAGE_ROUTES.map((route) => ({ route, segments: split(route) }));

/**
 * The route pattern of a path, or null when no page matches. A static segment
 * wins over a param, so /more/friends/search is not /more/friends/[userId].
 */
export function routePattern(pathname: string): PageRoute | null {
  const parts = split(pathname);
  let best: { route: PageRoute; statics: number } | null = null;
  for (const { route, segments } of PARSED) {
    if (segments.length !== parts.length) continue;
    let statics = 0;
    let ok = true;
    for (let i = 0; i < segments.length; i++) {
      if (isParam(segments[i])) continue;
      if (segments[i] !== parts[i]) {
        ok = false;
        break;
      }
      statics++;
    }
    if (ok && (!best || statics > best.statics)) best = { route, statics };
  }
  return best?.route ?? null;
}
