import { expect, test } from "./fixtures/test";

// The front page is prerendered (src/app/welcome/welcome-content.tsx); what
// depends on the request is decided in src/middleware.ts. These pin that the
// visitor still gets what the page gave them when it rendered per request.

test.describe("signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("?lang=no serves the Norwegian page under the same address, and the switch back keeps the invite", async ({ page }) => {
    await page.goto("/welcome?lang=no&ref=abc_DEF-1");
    await expect(page.getByRole("heading", { name: /Vit hva som kommer/, level: 1 })).toBeVisible();
    expect(new URL(page.url()).searchParams.get("lang")).toBe("no");
    // Both sign-up buttons keep the share link (the sign-in panel's link
    // carries only an admin token, as before).
    const signup = page.getByRole("link", { name: "Få tidlig tilgang" });
    await expect(signup).toHaveCount(2);
    // The query reaches the links once React runs.
    for (const link of await signup.all()) await expect(link).toHaveAttribute("href", "/signup?ref=abc_DEF-1");

    await page.getByRole("link", { name: "EN" }).click();
    await expect(page.getByRole("heading", { name: /Know the next one/, level: 1 })).toBeVisible();
    await expect(page).toHaveURL((url) => url.pathname === "/welcome" && url.search === "?ref=abc_DEF-1");
    await expect(page.getByRole("link", { name: "NO" })).toHaveAttribute("href", "/welcome?lang=no&ref=abc_DEF-1");
  });

  test("a tap on the other language before its page is loaded early shows the page, not a blank one", async ({ page }) => {
    // Both languages share the path /welcome. With the early load still on its
    // way, the router showed the new address with nothing in it.
    await page.route(/\/welcome\?.*_rsc/, async (route) => {
      await new Promise((r) => setTimeout(r, 300));
      await route.continue().catch(() => {});
    });
    for (let i = 0; i < 8; i++) {
      await page.goto(`/welcome?token=t${i}`, { waitUntil: "commit" });
      await page.getByRole("link", { name: "NO" }).click();
      await expect(page.getByRole("heading", { name: /Vit hva som kommer/, level: 1 })).toBeVisible();
      await expect(page).toHaveURL((url) => url.searchParams.get("lang") === "no");
    }
  });

  test("the server's page has the invite in its sign-up links, in both languages", async ({ request }) => {
    for (const lang of ["", "lang=no&"]) {
      const html = await (await request.get(`/welcome?${lang}ref=abc_DEF-1`)).text();
      expect(html, lang).toContain('href="/signup?ref=abc_DEF-1"');
      // What React sends when it gives up on a part and leaves it to the browser.
      expect(html, lang).not.toContain("$RX(\"");
    }
  });

  test("the iPhone launch screens load without a session", async ({ page }) => {
    await page.goto("/welcome");
    const links = await page.locator('head link[rel="apple-touch-startup-image"]').evaluateAll((ls) =>
      ls.map((l) => l.getAttribute("href")!),
    );
    expect(links).toHaveLength(24);
    for (const href of [links[0], links[links.length - 1]]) {
      const res = await page.request.get(href, { maxRedirects: 0 });
      expect(res.status(), href).toBe(200);
      expect(res.headers()["content-type"]).toBe("image/png");
    }
  });
});

test("a signed-in visitor on the front page goes to the app, as before", async ({ page }) => {
  for (const path of ["/welcome", "/welcome?token=abc", "/welcome?lang=no"]) {
    await page.goto(path);
    await expect(page, path).toHaveURL((url) => url.pathname === "/");
  }
});
