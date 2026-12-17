"use client";

/**
 * The bike and run screens of the exercise page, in a chunk per sport. A
 * static import put all of them, and zod through useRide.ts, in the chunks
 * every exercise downloads, strength too. With `ssr` on and no `loading`,
 * next/dynamic renders them on the server and preloads their chunk, and adds
 * no Suspense boundary of its own, so each screen looks the same as before.
 * The screens of a sport share one chunk, so Start ride, Start run and the
 * summary and results after them open without another download.
 * src/__tests__/client-bundle.test.ts keeps them out of the static imports.
 */
import dynamic from "next/dynamic";

/**
 * The workout page loads a sport's chunk early with these
 * (EnduranceScreensPreload.tsx). The next/dynamic calls below compile their
 * import() with the "next-dynamic" transition, and these must too: a plain
 * import() of the same module gets other chunk files from Turbopack, and the
 * screen then downloads its own chunk again on its first open. With the same
 * transition both use one loader module, so the screen finds it loaded.
 */
export const loadScreens = {
  bike: () => import("./bike/screens", { with: { "turbopack-transition": "next-dynamic" } }),
  run: () => import("./run/screens", { with: { "turbopack-transition": "next-dynamic" } }),
};

export const BikeExercise = dynamic(() => import("./bike/screens").then((m) => m.BikeExercise));
export const RideMode = dynamic(() => import("./bike/screens").then((m) => m.RideMode));
export const RideResults = dynamic(() => import("./bike/screens").then((m) => m.RideResults));
export const RideSummary = dynamic(() => import("./bike/screens").then((m) => m.RideSummary));
export const RunExercise = dynamic(() => import("./run/screens").then((m) => m.RunExercise));
export const RunMode = dynamic(() => import("./run/screens").then((m) => m.RunMode));
export const RunResults = dynamic(() => import("./run/screens").then((m) => m.RunResults));
export const RunSummary = dynamic(() => import("./run/screens").then((m) => m.RunSummary));
