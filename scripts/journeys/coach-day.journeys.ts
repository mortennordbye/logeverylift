// Journeys of the coach chat's day card (docs/plans/coach-gaps.md, package 4a). Data:
// scripts/seed-coach-day-demo.ts, which stores the cards on a turn through the chat tool. Asking
// "ride" goes to scripts/e2e-fake-model.mjs behind COACH_CHAT_BASE_URL (ANTHROPIC_API_KEY set to
// any value). Run: pnpm journeys coach-day --seed --base <url>
import type { Ctx, JourneySet } from "./types";

const PASSWORD = "day-demo-password";
const account = (name: string, about: string) => ({ email: `day-${name}@demo.local`, password: PASSWORD, about });

/** Send one message and wait for the answer to be read back. */
async function send({ page }: Ctx, text: string) {
  await page.getByRole("textbox", { name: "Message" }).fill(text);
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByTestId("coach-chat-live").waitFor({ state: "detached" });
}

/** The chat with the stored card in view. */
async function openCard({ page, go, settle }: Ctx) {
  await go("/more/ai-coach/chat");
  const card = page.getByTestId("coach-chat-card").last();
  await card.waitFor();
  await card.scrollIntoViewIfNeeded();
  await settle();
  return card;
}

/** Today's planned session page, found on the week by the name it shows. */
async function todayPage({ page, go, settle }: Ctx, name: string) {
  await go("/week");
  const link = page.locator('a[href^="/planned/"]', { hasText: name }).first();
  await link.waitFor();
  await go((await link.getAttribute("href"))!.split("?")[0]);
  await settle();
}

const set: JourneySet = {
  name: "coach-day",
  title: "Coach chat day card",
  intro:
    "Screens from the real app, taken with demo accounts. The cards were made by the chat tool and stored on a turn; questions typed here go to a test model with fixed answers. Each step shows the phone at 390 px and a small phone at 320 px.",
  homePath: "/more/ai-coach",
  seed: ["npx", "tsx", "scripts/seed-coach-day-demo.ts"],
  accounts: {
    owner: account("owner", "an HR-only run today, three indoor rides at more watts than the card, a ride card"),
    hronly: account("hronly", "a run with a long name today, a card for a shorter easy run"),
    swapped: account("swapped", "today's run made easy by the readiness swap, a short ride card"),
    done: account("done", "a ride card, then the run done on Garmin this morning"),
    nothr: account("nothr", "a run today and no thresholds"),
    brick: account("brick", "a ride then a run today, as a brick"),
    rotation: account("rotation", "a rotation cycle, sessions with no date"),
  },
  journeys: [
    { id: 1, title: "A ride for today", summary: "The card with steps, thresholds, times and the ride check; Apply; today's session; Undo in Changes." },
    { id: 2, title: "A shorter run, heart rate only", summary: "A card with HR targets only, under a long session name." },
    { id: 3, title: "After the readiness swap", summary: "The card names the plan and the day now; Apply." },
    { id: 4, title: "Done before Apply", summary: "The run was done on Garmin after the card: Could not apply." },
    { id: 5, title: "Refused before a card", summary: "No thresholds, a brick leg, a rotation cycle: the coach answers in words, with no card." },
  ],
  flows: [
    {
      name: "owner",
      account: "owner",
      journeys: [1],
      async run(ctx: Ctx) {
        const { page, step, shot, settle } = ctx;
        await step("J1 card", async () => {
          await openCard(ctx);
          await shot(1, 1, "card", "The card: scope, steps in watts and bpm, thresholds, times and the ride check");
        });
        await step("J1 applied", async () => {
          const card = page.getByTestId("coach-chat-card").last();
          await card.getByRole("button", { name: "Apply" }).click();
          await card.getByRole("link", { name: "Undo in Changes" }).waitFor();
          await settle();
          await shot(1, 2, "applied", "After Apply: Applied, the lines stay, Undo in Changes");
        });
        await step("J1 session", async () => {
          await todayPage(ctx, "Easy ride Z2");
          await shot(1, 3, "session", "Today's session runs the easy ride");
        });
        await step("J1 changes", async () => {
          await ctx.go("/more/assistants/changes");
          await page.getByTestId("change-set").first().waitFor();
          await settle();
          await shot(1, 4, "changes", "Changes lists the Coach chat change with Undo");
        });
        await step("J1 undone", async () => {
          const set = page.getByTestId("change-set").filter({ hasText: "Coach chat" });
          await set.getByRole("button", { name: "Undo" }).click();
          await settle();
          await shot(1, 5, "undo-confirm", "Undo asks first");
          await page.getByRole("button", { name: "Undo", exact: true }).last().click();
          await settle(800);
          await todayPage(ctx, "Run aerobic");
          await shot(1, 6, "undone", "After Undo today runs the planned run again");
        });
        await step("J1 changes undone", async () => {
          await ctx.go("/more/assistants/changes");
          await page.getByTestId("change-set").filter({ hasText: "Undone" }).first().waitFor();
          await settle();
          await shot(1, 7, "changes-undone", "Changes marks the set Undone, with no Undo");
        });
      },
    },
    {
      name: "hronly",
      account: "hronly",
      journeys: [2],
      async run(ctx: Ctx) {
        await ctx.step("J2 card", async () => {
          await openCard(ctx);
          await ctx.shot(2, 1, "card", "A run card with heart rate only, under a long session name");
        });
      },
    },
    {
      name: "swapped",
      account: "swapped",
      journeys: [3],
      async run(ctx: Ctx) {
        const { page, step, shot, settle } = ctx;
        await step("J3 card", async () => {
          await openCard(ctx);
          await shot(3, 1, "card", "The card names the plan (65 min) and the day now (40 min)");
        });
        await step("J3 applied", async () => {
          const card = page.getByTestId("coach-chat-card").last();
          await card.getByRole("button", { name: "Apply" }).click();
          await card.getByRole("link", { name: "Undo in Changes" }).waitFor();
          await settle();
          await shot(3, 2, "applied", "After Apply", { small: false });
        });
      },
    },
    {
      name: "done",
      account: "done",
      journeys: [4],
      async run(ctx: Ctx) {
        const { step, shot, settle } = ctx;
        await step("J4 refused", async () => {
          const card = await openCard(ctx);
          await card.getByRole("button", { name: "Apply" }).click();
          await card.getByText("Could not apply").waitFor();
          await settle();
          await shot(4, 1, "refused", "Apply after the run was done: Could not apply, with why");
        });
      },
    },
    {
      name: "nothr",
      account: "nothr",
      journeys: [5],
      async run(ctx: Ctx) {
        await ctx.step("J5 no thresholds", async () => {
          await ctx.go("/more/ai-coach/chat");
          await send(ctx, "I forgot my running shoes. Can I ride?");
          await ctx.settle();
          await ctx.shot(5, 1, "no-thresholds", "No thresholds: the coach says why, no card");
        });
      },
    },
    {
      name: "brick",
      account: "brick",
      journeys: [5],
      async run(ctx: Ctx) {
        await ctx.step("J5 brick", async () => {
          await ctx.go("/more/ai-coach/chat");
          await send(ctx, "Can I ride easy instead?");
          await ctx.settle();
          await ctx.shot(5, 2, "brick", "A brick leg: the coach says why, no card", { small: false });
        });
      },
    },
    {
      name: "rotation",
      account: "rotation",
      journeys: [5],
      async run(ctx: Ctx) {
        await ctx.step("J5 rotation", async () => {
          await ctx.go("/more/ai-coach/chat");
          await send(ctx, "Can I ride instead today?");
          await ctx.settle();
          await ctx.shot(5, 3, "rotation", "A rotation cycle: nothing dated today, no card", { small: false });
        });
      },
    },
  ],
};

export default set;
