/*
 * Service worker for the app's code (scope "/").
 *
 * It caches only the build's static files under /_next/static/: JS chunks,
 * CSS and fonts. Their names hold a hash of their content, and the server
 * sends them as immutable, so a cached copy is never out of date. iOS can
 * empty the HTTP cache of a home-screen app; this cache stays, so the app
 * still opens without downloading its code again.
 *
 * Everything else goes to the network as if there were no worker: pages,
 * page data (RSC), /api, Server Actions and every request other than GET.
 * Nothing that holds user data is cached.
 *
 * A deploy never leaves the app on old code: the page comes from the network
 * and names the new chunk URLs, which this worker has not seen, so it fetches
 * them. Old chunks stay until the cache holds more than MAX_ENTRIES files, then
 * the oldest go first. No precache: a deploy downloads only the chunks a page
 * asks for.
 *
 * Plain JavaScript in public/, served as it is (the Turbopack build does not
 * emit a Serwist worker). Registered by src/components/features/ServiceWorkerRegistrar.tsx.
 * The step alerts' worker (public/push-sw.js, scope "/push/") is separate.
 */

const CACHE = "app-static-v1";
const MAX_ENTRIES = 400;

/** Whether this worker answers the request: a GET for a file under /_next/static/ on this site. */
function isAppStatic(request) {
  if (request.method !== "GET") return false;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }
  return url.origin === self.location.origin && url.pathname.startsWith("/_next/static/");
}

let trimming = null;

/** Drop the oldest entries (the cache keeps the order they were put in) past MAX_ENTRIES. */
function trim() {
  trimming ??= (async () => {
    const cache = await caches.open(CACHE);
    const keys = await cache.keys();
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) await cache.delete(key);
  })()
    .catch(() => undefined)
    .finally(() => {
      trimming = null;
    });
  return trimming;
}

/** The cached copy, or the network's answer, cached when it is a full 200 from this site. */
async function cacheFirst(event) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(event.request);
  if (hit) return hit;
  const response = await fetch(event.request);
  if (response.status === 200 && response.type === "basic") {
    event.waitUntil(cache.put(event.request, response.clone()).then(trim).catch(() => undefined));
  }
  return response;
}

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  // Other caches on this site are from older workers (an earlier version of
  // this one, or Serwist, which cached pages). Only this one is kept.
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  if (!isAppStatic(event.request)) return;
  event.respondWith(cacheFirst(event));
});
