// Journeys between the main screens: More to Progress, History and Calendar, Plan to its cycle, Programs to a program.
// Data: scripts/seed-showcase-demo.ts. Run: pnpm journeys browse --seed --base <url>
// The shots "at the tap" are taken as the new screen comes, during its slide, to show whether it opens on its skeleton.
import type { Ctx, JourneySet } from "./types";

async function back({ page }: Ctx) {
  await page.getByTestId("back-link").filter({ visible: true }).last().click();
}

/** Taps `name` on the screen, shoots the new screen at the tap and once it is in. */
async function open(ctx: Ctx, j: number, n: number, slug: string, title: string, tap: () => Promise<void>, path: RegExp) {
  const { page, shot, settle } = ctx;
  await tap();
  await page.waitForURL((u) => path.test(u.pathname));
  await shot(j, n, `${slug}-at-tap`, `${title}, at the tap`, { raw: true });
  await page.getByTestId("back-link").filter({ visible: true }).last().waitFor();
  await settle();
  await shot(j, n + 1, slug, title);
}

const set: JourneySet = {
  name: "browse",
  title: "Between the main screens",
  intro:
    "Screens from the real app, taken with the showcase demo account. The shots at the tap are taken as the new screen comes, during its slide, to show whether the screen opens with its content or its loading skeleton. Each other step shows the phone at 390 px and a small phone at 320 px.",
  homePath: "/",
  seed: ["npx", "tsx", "scripts/seed-showcase-demo.ts"],
  accounts: {
    showcase: { email: "showcase@demo.local", password: "showcase-demo-password", about: "upper/lower programs with about 20 weeks of history" },
  },
  journeys: [
    { id: 1, title: "More to Progress and History", summary: "More, Progress, Back, History, the newest session." },
    { id: 2, title: "More to Calendar", summary: "More, a press on Calendar, Calendar." },
    { id: 3, title: "Plan to the current cycle", summary: "The Plan tab, its current cycle." },
  ],
  flows: [
    {
      name: "browse",
      account: "showcase",
      journeys: [1, 2, 3],
      async run(ctx: Ctx) {
        const { page, go, step, shot, settle } = ctx;
        await step("J1 more", async () => {
          await go("/more");
          // A look at the screen: the early loads come in.
          await settle(3000);
          await shot(1, 1, "more", "More");
        });
        await step("J1 progress", async () => {
          await open(ctx, 1, 2, "progress", "Progress", () => page.getByRole("link", { name: /^Progress/ }).click(), /^\/more\/metrics$/);
        });
        await step("J1 history", async () => {
          await back(ctx);
          await page.waitForURL((u) => u.pathname === "/more");
          await settle(3000);
          await open(ctx, 1, 4, "history", "History", () => page.getByRole("link", { name: /^History/ }).click(), /^\/history$/);
        });
        await step("J1 session", async () => {
          await settle(3000);
          await open(ctx, 1, 6, "session", "The newest session", () => page.locator('a[href^="/history/"]').first().click(), /^\/history\/\d+$/);
        });
        await step("J2 calendar", async () => {
          await go("/more");
          await settle(3000);
          const row = page.getByRole("link", { name: /^Calendar/ });
          const box = (await row.boundingBox())!;
          // A finger on the row for as long as a tap takes.
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await open(
            ctx,
            2,
            1,
            "calendar",
            "Calendar",
            async () => {
              await page.mouse.down();
              await settle(150);
              await page.mouse.up();
            },
            /^\/more\/calendar$/,
          );
        });
        await step("J3 plan", async () => {
          await go("/cycles");
          await settle(3000);
          await shot(3, 1, "plan", "The Plan tab");
        });
        await step("J3 cycle", async () => {
          await open(ctx, 3, 2, "cycle", "The current cycle", () => page.getByTestId("plan-hero").click(), /^\/cycles\/\d+$/);
        });
      },
    },
  ],
};

export default set;
