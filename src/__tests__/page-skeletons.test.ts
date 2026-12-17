import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every page has a skeleton of its own: a `loading.tsx` in its own folder.
 *
 * Without one the page borrows the nearest parent's skeleton (Friends › Add
 * friends showed the Friends list), or a tap shows nothing until the page is
 * ready. e2e/skeletons.spec.ts checks that a skeleton matches its page.
 */

const APP = join(process.cwd(), "src/app");

/** Pages that load without a session or have nothing to wait for. */
const NO_SKELETON = new Set([
  "(auth)/login",
  "(auth)/signup",
  "welcome",
  "welcome/no",
  "consent",
  "oauth/consent",
  "privacy",
  "terms",
  // Redirects only: to /cycles and to /seasons/new.
  "seasons",
  "cycles/triathlon",
]);

function pageFolders(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...pageFolders(path));
    else if (name === "page.tsx") out.push(relative(APP, dir));
  }
  return out;
}

describe("page skeletons", () => {
  it("every page has its own loading.tsx", () => {
    const missing = pageFolders(APP)
      .map((f) => f || "/")
      .filter((f) => !NO_SKELETON.has(f) && !existsSync(join(APP, f, "loading.tsx")));
    expect(missing).toEqual([]);
  });

  it("the list of pages without a skeleton names only real pages", () => {
    const pages = new Set(pageFolders(APP));
    expect([...NO_SKELETON].filter((f) => !pages.has(f))).toEqual([]);
  });
});
