// Journeys of the adaptive coach's card (docs/plans/adaptive-coach.md). Data: scripts/seed-adaptive-coach-demo.ts.
// The server needs ANTHROPIC_API_KEY set (a fake one is enough). Run: pnpm journeys adaptive --seed
import type { Ctx, JourneySet } from "./types";

const PASSWORD = "adaptive-demo-password";
const account = (name: string, about: string) => ({ email: `adaptive-${name}@demo.local`, password: PASSWORD, about });

const set: JourneySet = {
  name: "adaptive",
  title: "Adaptive coach card",
  intro:
    "Screens from the real app, taken with demo accounts. The coach card on Home, its review sheet, Accept with one change unticked, a change the plan moved past, and a check with nothing to change. Each step shows the phone at 390 px and a small phone at 320 px.",
  homePath: "/",
  seed: ["npx", "tsx", "scripts/seed-adaptive-coach-demo.ts"],
  accounts: {
    owner: account("owner", "missed a key run; the coach proposes three changes"),
    stale: account("stale", "one proposed change is out of date"),
    quiet: account("quiet", "the coach saw nothing to change"),
  },
  journeys: [
    { id: 1, title: "Review and accept", summary: "The card on Home, the sheet with every change ticked, one unticked, Accept, Home after." },
    { id: 2, title: "A change that is out of date", summary: "Accept both; the out-of-date one stays in the sheet with why." },
    { id: 3, title: "Nothing to change", summary: "The card says no changes; OK closes it." },
  ],
  flows: [
    {
      name: "owner",
      account: "owner",
      journeys: [1],
      async run({ page, step, go, shot, settle }: Ctx) {
        await step("J1 card", async () => {
          await go("/");
          await page.getByTestId("coach-card").waitFor();
          await shot(1, 1, "home-card", "Home with the coach card above Today");
        });
        await step("J1 sheet", async () => {
          await page.getByTestId("coach-card").click();
          await page.getByRole("heading", { name: "Proposal from your coach" }).waitFor();
          await settle();
          await shot(1, 2, "sheet", "The review sheet, every change ticked");
        });
        await step("J1 untick", async () => {
          await page.getByRole("checkbox", { name: "Keep a note for the coach" }).click();
          await page.getByRole("button", { name: "Accept 2" }).scrollIntoViewIfNeeded();
          await shot(1, 3, "unticked", "The note unticked, Accept 2");
        });
        await step("J1 accept", async () => {
          await page.getByRole("button", { name: "Accept 2" }).click();
          await page.getByTestId("coach-card").waitFor({ state: "detached" });
          await settle();
          await shot(1, 4, "home-after", "Home after Accept, the card is gone");
        });
      },
    },
    {
      name: "stale",
      account: "stale",
      journeys: [2],
      async run({ page, step, go, shot, settle }: Ctx) {
        await step("J2 card", async () => {
          await go("/");
          await page.getByTestId("coach-card").waitFor();
          await shot(2, 1, "home-card", "Home with a card after a workout");
        });
        await step("J2 refused", async () => {
          await page.getByTestId("coach-card").click();
          await page.getByRole("button", { name: "Accept 2" }).click();
          await page.getByRole("alert").first().waitFor();
          await settle();
          await shot(2, 2, "refused", "One change done, the out-of-date one with why");
        });
      },
    },
    {
      name: "quiet",
      account: "quiet",
      journeys: [3],
      async run({ page, step, go, shot, settle }: Ctx) {
        await step("J3 card", async () => {
          await go("/");
          await page.getByTestId("coach-card").waitFor();
          await shot(3, 1, "home-card", "Home with a card that has no changes");
        });
        await step("J3 sheet", async () => {
          await page.getByTestId("coach-card").click();
          await page.getByRole("button", { name: "OK" }).waitFor();
          await settle();
          await shot(3, 2, "sheet", "The sheet with only OK");
        });
      },
    },
  ],
};

export default set;
