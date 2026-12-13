"use client";

import { useEffect } from "react";

/**
 * Registers the app's service worker (public/sw.js, scope "/"), which caches
 * the build's hashed static files so the app opens fast when iOS has emptied
 * its HTTP cache. Production builds only: in dev the chunk URLs are not
 * content-hashed, so a cached copy could be out of date.
 *
 * After the page's load event, so the worker's install does not compete with
 * the first load. `process.env.NODE_ENV` and not `env` from `@/lib/env`: this
 * runs in the browser, where Next inlines NODE_ENV at build time.
 */
export function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    const register = () => {
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
        // No worker (private mode, blocked): the app loads from the network as before.
      });
    };
    if (document.readyState === "complete") {
      register();
      return;
    }
    window.addEventListener("load", register, { once: true });
    return () => window.removeEventListener("load", register);
  }, []);
  return null;
}
