// Journeys of "Did another sport" (docs/plans/coach-chat-and-swap.md, A1). Data: scripts/seed-swap-demo.ts.
// The server needs GARMIN_KEY_ENCRYPTION_KEY set for the owner's Garmin list. Run: pnpm journeys swap --seed
import type { Ctx, JourneySet } from "./types";

const PASSWORD = "swap-demo-password";
const account = (name: string, about: string) => ({ email: `swap-${name}@demo.local`, password: PASSWORD, about });

/** The first planned session page linked from the week page whose text matches `name`. */
async function sessionHref({ page, go }: Ctx, name: string): Promise<string> {
  await go("/week");
  const link = page.locator('a[href^="/planned/"]', { hasText: name }).first();
  await link.waitFor();
  const href = await link.getAttribute("href");
  if (!href) throw new Error(`No session link for ${name}`);
  return href.split("?")[0];
}

const set: JourneySet = {
  name: "swap",
  title: "Did another sport",
  intro:
    "Screens from the real app, taken with demo accounts. Today's brick bike leg answered with the Garmin run done instead, Change the answer, Missed on Home with the shared reason sheet, and the same answer for an account with no Garmin. Each step shows the phone at 390 px and a small phone at 320 px.",
  homePath: "/",
  seed: ["npx", "tsx", "scripts/seed-swap-demo.ts"],
  accounts: {
    owner: account("owner", "Garmin on; today's brick and a run at 07:42 and a swim at 18:30; yesterday's ride not answered"),
    plain: account("plain", "no Garmin; today's ride and yesterday's ride not answered"),
  },
  journeys: [
    { id: 1, title: "Swap today's bike leg", summary: "The bike leg, Did another sport, the run picked, Save, the answer, Change the answer." },
    { id: 2, title: "Missed on Home", summary: "Did you do these, Missed, the reason sheet, Another sport." },
    { id: 3, title: "No Garmin", summary: "Did another sport shows the text field only; the evening check-in has Another sport too." },
    { id: 4, title: "From Home", summary: "Did another sport under today's open sessions in Endurance today opens the same sheet." },
    { id: 5, title: "Swapped everywhere", summary: "A swapped session reads Swapped on the session page, the week, the calendar, the cycle and Home (A2)." },
  ],
  flows: [
    {
      name: "owner",
      account: "owner",
      journeys: [1, 2, 4, 5],
      async run(ctx: Ctx) {
        const { page, step, go, shot, settle } = ctx;
        await step("J4 home", async () => {
          await go("/");
          await page.getByTestId("endurance-today").scrollIntoViewIfNeeded();
          await shot(4, 1, "home", "Endurance today with Did another sport under each open session");
        });
        await step("J4 sheet", async () => {
          await page.getByTestId("endurance-today").getByRole("button", { name: "Did another sport" }).first().click();
          await page.getByTestId("another-sport-activities").waitFor();
          await settle();
          await shot(4, 2, "sheet", "The same sheet, opened from Home");
          await page.keyboard.press("Escape");
        });
        let bike = "";
        await step("J1 session", async () => {
          bike = await sessionHref(ctx, "Brick bike");
          await go(bike);
          await page.getByRole("button", { name: "Did another sport" }).waitFor();
          await shot(1, 1, "session", "Today's bike leg with Did another sport");
        });
        await step("J1 sheet", async () => {
          await page.getByRole("button", { name: "Did another sport" }).click();
          await page.getByTestId("another-sport-activities").waitFor();
          await settle();
          await shot(1, 2, "sheet", "The sheet lists the run and the swim, Save is off");
        });
        await step("J1 picked", async () => {
          await page.getByText("Run · 07:42").click();
          await settle();
          await shot(1, 3, "picked", "The run picked");
        });
        await step("J1 saved", async () => {
          await page.getByTestId("missed-sheet").getByRole("button", { name: "Save" }).click();
          await page.getByTestId("missed-answer").waitFor();
          await settle();
          await shot(1, 4, "saved", "The bike leg reads Missed with the reason, and Change the answer");
        });
        await step("J1 changed", async () => {
          await page.getByRole("button", { name: "Change the answer" }).click();
          await page.getByRole("button", { name: "Did another sport" }).waitFor();
          await settle();
          await shot(1, 5, "changed", "The bike leg is open again");
        });
        await step("J2 home", async () => {
          await go("/");
          await page.getByTestId("did-you-do-it").waitFor();
          await shot(2, 1, "home", "Did you do these, yesterday's ride");
        });
        await step("J2 sheet", async () => {
          await page.getByRole("button", { name: /^I missed/ }).first().click();
          await page.getByTestId("missed-sheet").waitFor();
          await settle();
          await shot(2, 2, "sheet", "The reason sheet");
        });
        await step("J2 another sport", async () => {
          await page.getByTestId("missed-sheet").getByRole("button", { name: "Another sport" }).click();
          await page.getByPlaceholder("For example Ski 1 h").waitFor();
          await settle();
          await shot(2, 3, "another-sport", "Another sport with no other sport that day: the text field");
        });
        await step("J5 yesterday saved", async () => {
          await page.getByPlaceholder("For example Ski 1 h").fill("Run 40 min");
          await page.getByTestId("missed-sheet").getByRole("button", { name: "Save" }).click();
          await page.getByTestId("missed-sheet").waitFor({ state: "detached" });
          await go("/");
          await page.getByTestId("week-strip").waitFor();
          await settle();
          await shot(5, 1, "home", "Yesterday's ride answered as another sport. The strip and the missed key card show this week only, so on a Monday they show nothing of it");
        });
        await step("J5 last week", async () => {
          await go("/week");
          await page.getByRole("link", { name: "Previous week" }).click();
          await page.getByText("swapped").first().waitFor();
          await settle();
          await shot(5, 6, "last-week", "Yesterday's ride reads swapped on its week page");
        });
        await step("J5 session", async () => {
          await go(bike);
          await page.getByRole("button", { name: "Did another sport" }).click();
          await page.getByText("Run · 07:42").click();
          await page.getByTestId("missed-sheet").getByRole("button", { name: "Save" }).click();
          await page.getByTestId("missed-answer").waitFor();
          await settle();
          await shot(5, 2, "session", "Today's bike leg swapped: the header and the answer read Swapped");
        });
        await step("J5 week", async () => {
          await go("/week");
          await page.getByTestId("week-day").first().waitFor();
          await settle();
          await shot(5, 3, "week", "The week page reads swapped for both rides");
        });
        await step("J5 calendar", async () => {
          await go("/more/calendar");
          await page.getByTestId(`day-${new Date().toLocaleDateString("sv-SE")}`).click();
          await page.getByTestId("session-band").first().waitFor();
          await settle();
          await shot(5, 4, "calendar", "The calendar's day sheet reads Swapped");
          await page.keyboard.press("Escape");
        });
        await step("J5 cycle", async () => {
          await go("/cycles");
          await page.locator('a[href^="/cycles/"]').first().click();
          await page.getByText(/Swapped/).first().waitFor();
          await settle();
          await shot(5, 5, "cycle", "The cycle's sessions read Swapped");
        });
      },
    },
    {
      name: "plain",
      account: "plain",
      journeys: [3],
      async run(ctx: Ctx) {
        const { page, step, go, shot, settle } = ctx;
        let ride = "";
        await step("J3 sheet", async () => {
          ride = await sessionHref(ctx, "Tempo ride");
          await go(ride);
          await page.getByRole("button", { name: "Did another sport" }).click();
          await page.getByPlaceholder("For example Ski 1 h").waitFor();
          await settle();
          await shot(3, 1, "sheet", "No Garmin: the text field only");
        });
        await step("J3 checkin", async () => {
          await go(`/?checkin=${ride.split("/").pop()}`);
          await page.getByTestId("checkin-sheet").waitFor();
          await page.getByRole("button", { name: "No" }).click();
          await page.getByRole("button", { name: "Another sport" }).click();
          await settle();
          await shot(3, 2, "checkin", "The evening check-in, No, Another sport");
        });
      },
    },
  ],
};

export default set;
