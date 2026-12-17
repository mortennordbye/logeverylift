import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Page } from "@playwright/test";
import { users } from "../src/db/schema";
import { e2eUser, signUpClientIp } from "./fixtures/env";
import { expect, test } from "./fixtures/test";
import { testDb } from "./fixtures/reset";

// Signed out, with a client IP of its own (signUpClientIp).
test.use({
  storageState: { cookies: [], origins: [] },
  extraHTTPHeaders: async ({}, provide, testInfo) => {
    await provide({ "x-forwarded-for": signUpClientIp(testInfo) });
  },
});

// WebKit keeps the page's streamed body hidden (<div hidden id="S:...">) while
// the scripts are held, so nothing can be tapped there before hydration. The
// prod journey check runs Chromium, which shows the form at once.
test.skip(({ browserName }) => browserName === "webkit", "WebKit shows no form before the scripts load");

/**
 * Holds back the page's JavaScript until the returned function is called, as a
 * slow phone does. Until then the form is server HTML only: a tap on its button
 * was a native POST that came back as an empty form, and text typed into a
 * controlled field was reset when React hydrated. The prod journey check failed
 * on both.
 */
async function holdScripts(page: Page): Promise<() => void> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/_next/static/**/*.js", async (route) => {
    await gate;
    await route.continue().catch(() => {});
  });
  return release;
}

/**
 * Fills the form and taps its button on the server HTML, and lets the scripts
 * load once that is done or the form shows it cannot take it yet (a field or
 * the button disabled). Either way the sign-in must go through, with what the
 * user typed.
 */
async function typeBeforeHydration(
  page: Page,
  path: string,
  submit: string,
  fill: () => Promise<void>,
): Promise<void> {
  const release = await holdScripts(page);
  await page.goto(path, { waitUntil: "commit" });
  const button = page.getByRole("button", { name: submit });
  await expect(button).toBeVisible();
  let filled = false;
  const typing = (async () => {
    await fill();
    filled = true;
    await button.click();
  })();
  const blocked = expect
    .poll(() => (filled ? button.isDisabled() : page.getByLabel("Email").isDisabled()), { timeout: 10_000 })
    .toBe(true)
    .catch(() => {});
  await Promise.race([typing, blocked]);
  release();
  await typing;
  // Not waitForURL: Next can restart the navigation to / when the redirect
  // cancels its own RSC fetch, and waitForURL fails on "Frame load interrupted".
  await expect(page).toHaveURL((url) => url.pathname === "/");
}

test("sign-in typed and tapped before the page is ready still signs in", async ({ page }, testInfo) => {
  const { email, password } = e2eUser(testInfo.parallelIndex);
  await typeBeforeHydration(page, "/login", "Sign In", async () => {
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
  });
});

test("sign-in fields take input before the page is ready", async ({ page }) => {
  const release = await holdScripts(page);
  await page.goto("/login", { waitUntil: "commit" });
  await expect(page.getByRole("button", { name: "Sign In" })).toBeVisible();
  // Read once, with the scripts still held: browsers skip disabled fields when
  // they fill a saved password on load, and do not try again after hydration.
  expect(await page.getByLabel("Email").isEnabled()).toBe(true);
  expect(await page.getByLabel("Password").isEnabled()).toBe(true);
  expect(await page.getByRole("button", { name: "Sign In" }).isDisabled()).toBe(true);
  release();
});

test("sign-up typed and tapped before the page is ready still creates the account", async ({ page }, testInfo) => {
  const email = `early-${testInfo.parallelIndex}-${randomUUID()}@test.local`;
  try {
    await typeBeforeHydration(page, "/signup", "Create Account", async () => {
      await page.getByLabel("Name").fill("Early Lifter");
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password").fill("correct-horse-battery");
      await page.getByRole("checkbox", { name: /I accept the terms of use/ }).check();
      await page.getByRole("checkbox", { name: /I consent to LogEveryLift storing/ }).check();
    });
    const [row] = await testDb().select({ id: users.id }).from(users).where(eq(users.email, email));
    expect(row).toBeDefined();
  } finally {
    await testDb().delete(users).where(eq(users.email, email));
  }
});
