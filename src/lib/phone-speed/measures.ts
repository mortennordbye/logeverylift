/**
 * What the phone measures (docs/plans: Phone speed numbers plan, option A,
 * admin accounts only). Each measure is a name, a screen pattern and a value:
 * ms for times, a score for cls.
 */
export const MEASURE_NAMES = [
  "ttfb", // full load: first byte of the page
  "fcp", // full load: first content painted
  "lcp", // full load: largest content painted
  "screen", // screen change: tap to the new screen shown with its content
  "skeleton", // screen change: how long a loading skeleton showed (0 when none)
  "tap", // slowest tap to screen reaction in one screen visit
  "cls", // layout shift score of one screen visit
] as const;

export type MeasureName = (typeof MEASURE_NAMES)[number];
export type Measure = { n: MeasureName; p: string; v: number };

/** The most measures in one request; the server takes no more. */
export const MAX_BATCH = 40;

/** Values over this are dropped: a phone asleep mid-change, not a slow screen. */
export const MAX_MS = 60_000;
