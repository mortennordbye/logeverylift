"use client";

import dynamic from "next/dynamic";

/**
 * The phone speed component in its own chunk. Imported statically, it went into
 * the layout's shared chunk, which every user downloads; this way only a page
 * that renders it (an admin's, PhoneSpeedLoader) loads it. Its observers read
 * the browser's buffered timings, so mounting after hydration loses nothing.
 */
export const PhoneSpeedLazy = dynamic(() => import("./PhoneSpeed").then((m) => m.PhoneSpeed), { ssr: false });
