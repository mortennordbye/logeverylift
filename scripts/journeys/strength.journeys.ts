// Journeys of the strength correction card (docs/plans/coach-gaps.md, package 5). Data:
// scripts/seed-strength-fix-demo.ts, which stores each card on a chat turn, so no model is called.
// The server needs ANTHROPIC_API_KEY set (any value). Run: pnpm journeys strength --seed --base <url>
import type { Ctx, JourneySet } from "./types";

const PASSWORD = "strength-demo-password";
const account = (name: string, about: string) => ({ email: `strength-${name}@demo.local`, password: PASSWORD, about });

/** Open the latest chat and wait for its card. */
async function openCard({ page, go, settle }: Ctx) {
  await go("/more/ai-coach/chat");
  await page.getByTestId("coach-chat-card").waitFor();
  await settle();
  await labelsFit(page);
}

/** Every step label fits its column, so a long one ("Progression") does not run into the step text. */
async function labelsFit(page: Ctx["page"]) {
  const over = await page.getByTestId("card-steps").locator("li > span:first-child").evaluateAll((els) =>
    els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => `${el.textContent} (${el.scrollWidth} px in ${el.clientWidth} px)`),
  );
  if (over.length) throw new Error(`step label wider than its column: ${over.join(", ")}`);
}

async function apply({ page, settle }: Ctx) {
  await page.getByTestId("coach-chat-card").getByRole("button", { name: "Apply" }).click();
  await page.getByRole("link", { name: "Undo in Changes" }).waitFor();
  await settle();
}

/** The exercise page of the card's exercise, found from the Programs list by the program's name. */
async function program(ctx: Ctx, name: string) {
  await ctx.go("/programs");
  const href = await ctx.linkByText(new RegExp(name));
  if (!href) throw new Error(`no program link "${name}"`);
  await ctx.go(href);
  const ex = await ctx.hrefOf(/\/programs\/\d+\/exercises\/\d+$/);
  if (!ex) throw new Error(`no exercise link in "${name}"`);
  await ctx.go(ex);
  await ctx.settle();
}

const set: JourneySet = {
  name: "strength",
  title: "Strength correction card",
  intro:
    "Screens from the real app, taken with demo accounts. Each card was proposed by the real tool and stored on a chat turn, so no model was called. Each step shows the phone at 390 px and a small phone at 320 px.",
  homePath: "/more/ai-coach",
  seed: ["npx", "tsx", "scripts/seed-strength-fix-demo.ts"],
  accounts: {
    barbell: account("barbell", "bench press with barbell warm-ups, two clears at 80 kg, an active shoulder injury, six coming sessions"),
    dumbbell: account("dumbbell", "a long-named dumbbell press in a long-named program; 21 kg snaps to 22 kg"),
    break: account("break", "overhead press last done 30 days ago, so the engine already lowers it; one set fewer and 3 reps"),
    stack: account("stack", "lat pulldown on a 5 kg stack, no coming sessions; four changes in one card"),
    sameway: account("sameway", "squat card for 90 kg, then a third miss, so the engine backs off by itself"),
    progression: account("progression", "deadlift that moves too fast; card with three clears to move and steps of 1.25 kg"),
  },
  journeys: [
    { id: 1, title: "Barbell, injury and Undo", summary: "The card, the program before, Apply, the program after with warm-ups scaled, Changes and Undo." },
    { id: 2, title: "Dumbbell, long names", summary: "A weight that snaps to the dumbbell step, long names at 320 px, Apply." },
    { id: 3, title: "After a break", summary: "One set fewer and fewer reps; the break and the engine's own lower step in the data." },
    { id: 4, title: "Weight stack, many changes", summary: "A stack weight, reps, one more set and rest in one card, no coming sessions." },
    { id: 5, title: "The engine already moves", summary: "Apply after a new miss: the card is refused with the reason." },
    { id: 6, title: "Progression settings", summary: "A change to the progression settings: the long step label at 320 px, Apply, and the exercise's settings after." },
  ],
  flows: [
    {
      name: "barbell",
      account: "barbell",
      journeys: [1],
      async run(ctx: Ctx) {
        const { page, step, go, shot, settle } = ctx;
        await step("J1 card", async () => {
          await openCard(ctx);
          await shot(1, 1, "card", "The card: scope, the change, warm-ups, the engine's next step, logged sets, the injury and the Undo note");
        });
        await step("J1 before", async () => {
          await program(ctx, "Strength A");
          await shot(1, 2, "before", "The exercise before Apply: warm-ups 20, 40, 60 and 3 × 5 at 80 kg");
        });
        await step("J1 applied", async () => {
          await openCard(ctx);
          await apply(ctx);
          await shot(1, 3, "applied", "The card after Apply: short, with Undo in Changes");
        });
        await step("J1 after", async () => {
          await program(ctx, "Strength A");
          await shot(1, 4, "after", "The exercise after Apply: warm-ups scaled, 3 × 5 at 70 kg");
        });
        await step("J1 changes", async () => {
          await go("/more/assistants/changes");
          await page.getByTestId("change-set").first().waitFor();
          await settle();
          await shot(1, 5, "changes", "Changes lists Coach chat with the weights changed");
        });
        await step("J1 undo", async () => {
          await page.getByTestId("change-set").first().getByRole("button", { name: "Undo" }).click();
          await page.getByRole("heading", { name: "Undo these changes?" }).waitFor();
          await page.getByRole("button", { name: "Undo" }).last().click();
          await page.getByRole("status").waitFor();
          await settle();
          await shot(1, 6, "undone", "After Undo");
        });
        await step("J1 restored", async () => {
          await program(ctx, "Strength A");
          await shot(1, 7, "restored", "The exercise after Undo: 80 kg and the old warm-ups back");
        });
      },
    },
    {
      name: "dumbbell",
      account: "dumbbell",
      journeys: [2],
      async run(ctx: Ctx) {
        const { step, shot } = ctx;
        await step("J2 card", async () => {
          await openCard(ctx);
          await shot(2, 1, "card", "21 kg snaps to 22 kg; dumbbell warm-ups stay; long names wrap");
        });
        await step("J2 applied", async () => {
          await apply(ctx);
          await shot(2, 2, "applied", "The card after Apply");
        });
        await step("J2 program", async () => {
          await program(ctx, "Upper body for travel");
          await shot(2, 3, "program", "The exercise after Apply: 3 × 8 at 22 kg, warm-up at 10 kg");
        });
      },
    },
    {
      name: "break",
      account: "break",
      journeys: [3],
      async run(ctx: Ctx) {
        const { step, shot } = ctx;
        await step("J3 card", async () => {
          await openCard(ctx);
          await shot(3, 1, "card", "One set fewer and 3 reps; the break line and the engine's lower step in the data");
        });
        await step("J3 applied", async () => {
          await apply(ctx);
          await shot(3, 2, "applied", "The card after Apply");
        });
        await step("J3 program", async () => {
          await program(ctx, "Strength B");
          await shot(3, 3, "program", "The exercise after Apply: 3 working sets of 3");
        });
      },
    },
    {
      name: "stack",
      account: "stack",
      journeys: [4],
      async run(ctx: Ctx) {
        const { step, shot } = ctx;
        await step("J4 card", async () => {
          await openCard(ctx);
          await shot(4, 1, "card", "Four changes: 45 kg on the stack, 8 reps, a fourth set, 2 min rest; no coming sessions");
        });
        await step("J4 applied", async () => {
          await apply(ctx);
          await shot(4, 2, "applied", "The card after Apply");
        });
        await step("J4 program", async () => {
          await program(ctx, "Pull day");
          await shot(4, 3, "program", "The exercise after Apply: 4 × 8 at 45 kg");
        });
      },
    },
    {
      name: "sameway",
      account: "sameway",
      journeys: [5],
      async run(ctx: Ctx) {
        const { page, step, shot, settle } = ctx;
        await step("J5 card", async () => {
          await openCard(ctx);
          await shot(5, 1, "card", "The card for 90 kg, made before the third miss");
        });
        await step("J5 refused", async () => {
          await page.getByTestId("coach-chat-card").getByRole("button", { name: "Apply" }).click();
          await page.getByTestId("coach-chat-card").getByText(/engine already/i).waitFor();
          await settle();
          await shot(5, 2, "refused", "Apply is refused: the engine already lowers the squat by itself");
        });
      },
    },
    {
      name: "progression",
      account: "progression",
      journeys: [6],
      async run(ctx: Ctx) {
        const { step, shot } = ctx;
        await step("J6 card", async () => {
          await openCard(ctx);
          await shot(6, 1, "card", "Progression: three clears to move and steps of 1.25 kg; the label fits its column");
        });
        await step("J6 applied", async () => {
          await apply(ctx);
          await shot(6, 2, "applied", "The card after Apply");
        });
        await step("J6 program", async () => {
          await program(ctx, "Pull A");
          await shot(6, 3, "program", "The exercise after Apply: the weight and the sets stay");
        });
      },
    },
  ],
};

export default set;
