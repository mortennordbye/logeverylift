// Journeys of the coach chat's threshold card (docs/plans/coach-gaps.md, package 4b). Data:
// scripts/seed-coach-threshold-demo.ts, which stores the cards on a turn through the chat tool, so
// no model is called. Run: pnpm journeys coach-threshold --seed --base <url>
import type { Ctx, JourneySet } from "./types";

const PASSWORD = "thr-demo-password";
const account = (name: string, about: string) => ({ email: `thr-${name}@demo.local`, password: PASSWORD, about });

/** The chat with the stored card in view. */
async function openCard({ page, go, settle }: Ctx) {
  await go("/more/ai-coach/chat");
  const card = page.getByTestId("coach-chat-card").last();
  await card.waitFor();
  await card.scrollIntoViewIfNeeded();
  await settle();
  return card;
}

async function apply({ page, settle }: Ctx) {
  const card = page.getByTestId("coach-chat-card").last();
  await card.getByRole("button", { name: "Apply" }).click();
  await card.getByText(/^(Applied|Could not apply)$/).waitFor();
  await settle();
  return card;
}

/** Account › Training numbers. */
async function trainingNumbers({ go, settle }: Ctx) {
  await go("/more/account/training-numbers");
  await settle();
}

const set: JourneySet = {
  name: "coach-threshold",
  title: "Coach chat threshold card",
  intro:
    "Screens from the real app, taken with demo accounts and made-up values. The cards were made by the chat tool and stored on a turn; no model was called. Each step shows the phone at 390 px and a small phone at 320 px.",
  homePath: "/more/ai-coach",
  seed: ["npx", "tsx", "scripts/seed-coach-threshold-demo.ts"],
  accounts: {
    garmin: account("garmin", "FTP from a Garmin estimate, two programs on FTP, two Garmin rides, a card for a higher FTP"),
    manual: account("manual", "a run threshold HR typed in, a done threshold run and a Garmin run, a card for a higher value"),
    none: account("none", "no bike threshold HR yet, two Garmin rides, a card for a first value"),
    changed: account("changed", "a card for FTP, then an FTP typed in before Apply, and an assistant change to a bench press weight"),
  },
  journeys: [
    { id: 1, title: "A higher FTP over a Garmin estimate", summary: "The card with scope, rides, the current value and the Garmin note; Apply; Training numbers; Undo in Changes." },
    { id: 2, title: "A run threshold HR typed in", summary: "A card that rests on a done session and a Garmin run; Apply." },
    { id: 3, title: "No value yet", summary: "A card for a first bike threshold HR; Apply." },
    { id: 4, title: "The value changed before Apply", summary: "An FTP typed in after the card: Could not apply. Changes keeps 70 kg on one line." },
  ],
  flows: [
    {
      name: "garmin",
      account: "garmin",
      journeys: [1],
      async run(ctx: Ctx) {
        const { page, step, shot, settle } = ctx;
        await step("J1 before", async () => {
          await trainingNumbers(ctx);
          await shot(1, 1, "numbers-before", "Training numbers before: FTP 190 W from a Garmin estimate");
        });
        await step("J1 card", async () => {
          await openCard(ctx);
          await shot(1, 2, "card", "The card: what it reaches, the rides with dates, the value before and that Garmin no longer changes it");
        });
        await step("J1 applied", async () => {
          await apply(ctx);
          await shot(1, 3, "applied", "After Apply: Applied, the card lines stay, the reason goes, Undo in Changes");
        });
        await step("J1 numbers", async () => {
          await trainingNumbers(ctx);
          await shot(1, 4, "numbers-after", "Training numbers: FTP 203 W from your coach, today");
        });
        await step("J1 changes", async () => {
          await ctx.go("/more/assistants/changes");
          await page.getByTestId("change-set").first().waitFor();
          await settle();
          await shot(1, 5, "changes", "Changes lists the Coach chat change as FTP 190 → 203 W · coach · date, with Undo");
        });
        await step("J1 undone", async () => {
          const set = page.getByTestId("change-set").filter({ hasText: "Coach chat" });
          await set.getByRole("button", { name: "Undo" }).click();
          await settle();
          await shot(1, 6, "undo-confirm", "Undo asks first");
          await page.getByRole("button", { name: "Undo", exact: true }).last().click();
          await page.getByTestId("change-set").filter({ hasText: "Undone" }).first().waitFor();
          await settle();
          await shot(1, 7, "changes-undone", "Changes marks the set Undone; the banner names plans and training numbers");
          await trainingNumbers(ctx);
          await shot(1, 8, "numbers-undone", "Training numbers after Undo: FTP 190 W from Garmin again, no Recently deleted");
        });
      },
    },
    {
      name: "manual",
      account: "manual",
      journeys: [2],
      async run(ctx: Ctx) {
        await ctx.step("J2 card", async () => {
          await openCard(ctx);
          await ctx.shot(2, 1, "card", "A run threshold HR card from a done threshold run and a Garmin run, over a typed value, so no Garmin line");
        });
        await ctx.step("J2 applied", async () => {
          await apply(ctx);
          await ctx.shot(2, 2, "applied", "After Apply");
        });
      },
    },
    {
      name: "none",
      account: "none",
      journeys: [3],
      async run(ctx: Ctx) {
        await ctx.step("J3 card", async () => {
          await openCard(ctx);
          await ctx.shot(3, 1, "card", "A first bike threshold HR, not set before");
        });
        await ctx.step("J3 applied", async () => {
          await apply(ctx);
          await trainingNumbers(ctx);
          await ctx.shot(3, 2, "numbers", "Training numbers with the new bike threshold HR");
        });
      },
    },
    {
      name: "changed",
      account: "changed",
      journeys: [4],
      async run(ctx: Ctx) {
        await ctx.step("J4 refused", async () => {
          await openCard(ctx);
          await apply(ctx);
          await ctx.shot(4, 1, "refused", "Apply after FTP was typed in: Could not apply, with why and the coach's reason");
        });
        await ctx.step("J4 changes", async () => {
          await ctx.go("/more/assistants/changes");
          await ctx.page.getByTestId("change-set").first().waitFor();
          await ctx.settle();
          await ctx.shot(4, 2, "changes", "Changes with a strength change from an assistant: 70 kg stays on one line");
        });
      },
    },
  ],
};

export default set;
