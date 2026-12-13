import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The app's service worker (public/sw.js): it answers only GETs for this
 * site's /_next/static/ files, from its cache first, and leaves every other
 * request (pages, page data, /api, Server Actions) to the network, so no user
 * data is ever cached. The cache keeps at most MAX_ENTRIES files.
 */

const code = readFileSync(path.resolve(__dirname, "../../public/sw.js"), "utf8");
const ORIGIN = "https://app.example";

type Req = { method: string; url: string };
type Res = { status: number; type: string; body: string; clone: () => Res };
type Handler = (event: Record<string, unknown>) => void;

const res = (body: string, status = 200, type = "basic"): Res => ({ status, type, body, clone: () => res(body, status, type) });
const get = (p: string, origin = ORIGIN): Req => ({ method: "GET", url: origin + p });

function fakeCaches() {
  const stores = new Map<string, Map<string, Res>>();
  const open = async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const s = stores.get(name)!;
    return {
      match: async (r: Req) => s.get(r.url),
      put: async (r: Req, v: Res) => void s.set(r.url, v),
      keys: async () => [...s.keys()].map((url) => ({ url })),
      delete: async (r: { url: string }) => s.delete(r.url),
    };
  };
  return {
    stores,
    api: {
      open,
      keys: async () => [...stores.keys()],
      delete: async (name: string) => stores.delete(name),
    },
  };
}

function worker() {
  const handlers: Record<string, Handler> = {};
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: Handler) => (handlers[type] = fn),
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn(async () => undefined) },
  };
  const c = fakeCaches();
  const fetch = vi.fn(async (r: Req) => res(`net:${r.url}`));
  new Function("self", "caches", "fetch", code)(self, c.api, fetch);
  return { self, handlers, caches: c, fetch };
}

/** Fire a fetch event: what the worker answered (undefined when it left the request alone). */
async function request(w: ReturnType<typeof worker>, req: Req): Promise<Res | undefined> {
  let answer: Promise<Res> | undefined;
  const pending: Promise<unknown>[] = [];
  w.handlers.fetch({
    request: req,
    respondWith: (p: Promise<Res>) => (answer = p),
    waitUntil: (p: Promise<unknown>) => pending.push(p),
  });
  const out = await answer;
  await Promise.all(pending);
  return out;
}

const cached = (w: ReturnType<typeof worker>) => [...(w.caches.stores.get("app-static-v1")?.keys() ?? [])];

let w: ReturnType<typeof worker>;
beforeEach(() => {
  w = worker();
});

describe("what the worker answers", () => {
  it("leaves pages, page data, /api, Server Actions and other sites to the network", async () => {
    const left: Req[] = [
      get("/"),
      get("/programs/1/workout?_rsc=abc"),
      get("/api/health"),
      get("/api/coach/chat"),
      { method: "POST", url: `${ORIGIN}/programs/1/workout` },
      { method: "POST", url: `${ORIGIN}/_next/static/chunks/a.js` },
      get("/_next/image?url=%2Ficon-192x192.png&w=64&q=75"),
      get("/icon-192x192.png"),
      get("/sw.js"),
      get("/_next/static/chunks/a.js", "https://cdn.example"),
      get("/x/_next/static/chunks/a.js"),
    ];
    for (const r of left) expect(await request(w, r), `${r.method} ${r.url}`).toBeUndefined();
    expect(w.fetch).not.toHaveBeenCalled();
    expect(cached(w)).toEqual([]);
  });

  it("serves a static file from the network once, then from the cache", async () => {
    const r = get("/_next/static/chunks/0abc123.js");
    expect((await request(w, r))?.body).toBe(`net:${r.url}`);
    expect(cached(w)).toEqual([r.url]);
    expect((await request(w, r))?.body).toBe(`net:${r.url}`);
    expect(w.fetch).toHaveBeenCalledTimes(1);
  });

  it("caches CSS and fonts under /_next/static/ too", async () => {
    await request(w, get("/_next/static/chunks/0abc.css"));
    await request(w, get("/_next/static/media/inter.0abc.woff2"));
    expect(cached(w)).toHaveLength(2);
  });

  it("does not cache an error or a partial answer", async () => {
    w.fetch.mockResolvedValueOnce(res("gone", 404)).mockResolvedValueOnce(res("part", 206)).mockResolvedValueOnce(res("x", 0, "opaque"));
    await request(w, get("/_next/static/chunks/old.js"));
    await request(w, get("/_next/static/chunks/part.js"));
    await request(w, get("/_next/static/chunks/opaque.js"));
    expect(cached(w)).toEqual([]);
  });
});

describe("cache size", () => {
  it("keeps the newest 400 files and drops the oldest", async () => {
    for (let i = 0; i < 405; i++) await request(w, get(`/_next/static/chunks/${i}.js`));
    const urls = cached(w);
    expect(urls).toHaveLength(400);
    expect(urls[0]).toBe(`${ORIGIN}/_next/static/chunks/5.js`);
    expect(urls.at(-1)).toBe(`${ORIGIN}/_next/static/chunks/404.js`);
  });
});

describe("install and activate", () => {
  it("takes over at once and deletes caches of older workers", async () => {
    w.handlers.install({});
    expect(w.self.skipWaiting).toHaveBeenCalled();
    await w.caches.api.open("serwist-precache-v2");
    await w.caches.api.open("pages");
    await w.caches.api.open("app-static-v1");
    let done: Promise<unknown> = Promise.resolve();
    w.handlers.activate({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
    expect(await w.caches.api.keys()).toEqual(["app-static-v1"]);
    expect(w.self.clients.claim).toHaveBeenCalled();
  });
});
