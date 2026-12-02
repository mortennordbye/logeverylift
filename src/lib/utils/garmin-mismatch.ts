/**
 * Does an app ride or run fit the Garmin activity it matched? A ride or run
 * that ran far shorter in the app than on the watch and than its own plan (an
 * app run of 65 min ended after 9 s while the watch recorded 65 min) is
 * "app_short": two full app rides in one long watch activity are not. The fill then takes
 * the steps from the activity, split as on the watch alone. A watch stopped
 * early is "garmin_short": the app keeps its own times and only says so.
 */

/** Far shorter: under this share of the other... */
export const MISMATCH_SHARE = 0.5;
/** ...and at least this many seconds less, so a short ride never flags on a few minutes. */
export const MISMATCH_MIN_GAP_S = 600;

export type GarminMismatch = { kind: "app_short" | "garmin_short"; appSeconds: number; garminSeconds: number };

export function garminMismatch(appSeconds: number, garminSeconds: number, plannedSeconds: number): GarminMismatch | null {
  const app = Math.max(0, Math.round(appSeconds));
  const garmin = Math.max(0, Math.round(garminSeconds));
  const short = (a: number, b: number) => a < MISMATCH_SHARE * b && b - a >= MISMATCH_MIN_GAP_S;
  if (short(app, garmin) && short(app, plannedSeconds)) return { kind: "app_short", appSeconds: app, garminSeconds: garmin };
  if (short(garmin, app)) return { kind: "garmin_short", appSeconds: app, garminSeconds: garmin };
  return null;
}

const clock = (s: number) => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
};

/** "App 0:09 · Garmin 1:05:00" */
export const mismatchTimes = (m: GarminMismatch) => `App ${clock(m.appSeconds)} · Garmin ${clock(m.garminSeconds)}`;

/** What the app did about it, in one line under the times. */
export function mismatchText(m: GarminMismatch, noun: "run" | "ride"): string {
  return m.kind === "app_short"
    ? `The app ${noun} was much shorter than your watch. The steps use the Garmin activity.`
    : `Your watch stopped early. The steps keep the app's times.`;
}
