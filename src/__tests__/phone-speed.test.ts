// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { markNavStart, takeNavStart } from "@/lib/phone-speed/nav-start";
import { PAGE_ROUTES, routePattern } from "@/lib/phone-speed/routes";

/** Every page.tsx under src/app as a route, route groups left out. */
function pageRoutes(): string[] {
  const app = path.resolve(__dirname, "../app");
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === "page.tsx") {
        const route = "/" + path.relative(app, dir).split(path.sep).filter((s) => s && !s.startsWith("(")).join("/");
        if (!route.startsWith("/api")) out.push(route);
      }
    }
  };
  walk(app);
  return [...new Set(out)].sort();
}

describe("phone speed route patterns", () => {
  it("lists every page of the app, and nothing else", () => {
    expect([...PAGE_ROUTES].sort()).toEqual(pageRoutes());
  });

  it("turns a path into its pattern, so no id is sent", () => {
    expect(routePattern("/")).toBe("/");
    expect(routePattern("/programs/97/workout")).toBe("/programs/[id]/workout");
    expect(routePattern("/programs/97/workout/exercises/1203")).toBe("/programs/[id]/workout/exercises/[programExerciseId]");
    expect(routePattern("/more/friends/2b1c-uuid")).toBe("/more/friends/[userId]");
  });

  it("takes a static segment over a param", () => {
    expect(routePattern("/more/friends/search")).toBe("/more/friends/search");
    expect(routePattern("/more/account/gym")).toBe("/more/account/gym");
    expect(routePattern("/more/account/profile")).toBe("/more/account/[section]");
    expect(routePattern("/cycles/new")).toBe("/cycles/new");
  });

  it("gives no pattern for a path that is no page", () => {
    expect(routePattern("/nope/1/2/3")).toBeNull();
    expect(routePattern("/api/health")).toBeNull();
  });
});

describe("phone speed navigation start", () => {
  it("hands the start to the matching screen once", () => {
    markNavStart("http://localhost/history?tab=1");
    expect(takeNavStart("/programs")).toBeNull();
    expect(takeNavStart("/history")).toBeTypeOf("number");
    expect(takeNavStart("/history")).toBeNull();
  });
});
