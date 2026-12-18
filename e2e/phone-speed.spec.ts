import { eq } from "drizzle-orm";
import type { Page } from "@playwright/test";
import { users } from "../src/db/schema";
import { e2eUser } from "./fixtures/env";
import { testDb } from "./fixtures/reset";
import { expect, test } from "./fixtures/test";

/**
 * Phone speed numbers (Phone speed numbers plan, option A): an admin's phone
 * times its screens and sends the numbers, with route patterns and never a
 * path, when the app goes to the background. Any other account loads none of
 * that code and sends nothing.
 */

async function setRole(page: Page, parallelIndex: number, role: "admin" | "user") {
  await testDb().update(users).set({ role }).where(eq(users.email, e2eUser(parallelIndex).email));
  // Better Auth caches the session, role included, in a cookie for 5 minutes; drop it so the new role is read.
  await page.context().clearCookies({ name: /session_data/ });
}

/** Keeps a copy of each beacon's body in the page: Playwright cannot read one in WebKit. */
const recordBeacons = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as { __beacons: Promise<string>[] };
    w.__beacons = [];
    const send = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (url, data) => {
      if (String(url).includes("/api/phone-speed") && data instanceof Blob) w.__beacons.push(data.text());
      return send(url, data);
    };
  });
const beaconBodies = (page: Page) => page.evaluate(() => Promise.all((window as unknown as { __beacons: Promise<string>[] }).__beacons));

/** What the app does when the phone locks or another app opens. */
const goToBackground = (page: Page) =>
  page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });

test("an admin's phone sends its screen times by route pattern when the app goes to the background", async ({ page }, testInfo) => {
  await setRole(page, testInfo.parallelIndex, "admin");
  await recordBeacons(page);
  await page.goto("/");
  await page.waitForLoadState("networkidle");

  await page.getByRole("link", { name: "Programs" }).click();
  await expect(page).toHaveURL(/\/programs$/);
  await expect(page.getByRole("heading", { name: "Programs", level: 1 })).toBeVisible();
  // The screen is timed one frame after it shows: let that frame pass first.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))));

  await goToBackground(page);
  const bodies = await beaconBodies(page);
  expect(bodies).toHaveLength(1);
  const { m } = JSON.parse(bodies[0]) as { m: { n: string; p: string; v: number }[] };

  expect(m).toContainEqual({ n: "ttfb", p: "/", v: expect.any(Number) });
  expect(m).toContainEqual({ n: "fcp", p: "/", v: expect.any(Number) });
  expect(m).toContainEqual({ n: "screen", p: "/programs", v: expect.any(Number) });
  expect(m).toContainEqual({ n: "skeleton", p: "/programs", v: expect.any(Number) });
  expect(m).toContainEqual({ n: "cls", p: "/", v: expect.any(Number) });
  const screen = m.find((x) => x.n === "screen")!;
  expect(screen.v).toBeGreaterThan(0);
  expect(screen.v).toBeLessThan(10_000);
  // Patterns only: no ids, no query.
  for (const x of m) expect(x.p).not.toMatch(/\d|\?/);
  // The server takes that body as it is.
  const status = await page.evaluate((body) => fetch("/api/phone-speed", { method: "POST", body }).then((r) => r.status), bodies[0]);
  expect(status).toBe(204);
});

test("any other account loads no phone speed code and sends nothing", async ({ page }, testInfo) => {
  await setRole(page, testInfo.parallelIndex, "user");
  await recordBeacons(page);
  const scripts: Promise<string>[] = [];
  page.on("response", (r) => {
    if (r.request().resourceType() === "script") scripts.push(r.text().catch(() => ""));
  });
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await page.getByRole("link", { name: "Programs" }).click();
  await expect(page.getByRole("heading", { name: "Programs", level: 1 })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await goToBackground(page);

  const code = await Promise.all(scripts);
  expect(code.length).toBeGreaterThan(0);
  expect(code.filter((b) => b.includes("/api/phone-speed")).length).toBe(0);
  expect(await beaconBodies(page)).toEqual([]);
});
