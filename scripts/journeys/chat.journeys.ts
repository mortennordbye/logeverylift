// Journeys of the coach chat (docs/plans/coach-chat-and-swap.md, B3). Data: scripts/seed-chat-demo.ts.
// The server needs ANTHROPIC_API_KEY set (any value) and COACH_CHAT_BASE_URL pointing at
// scripts/e2e-fake-model.mjs, which answers "skip", "today" and "break". Run: pnpm journeys chat --seed --base <url>
import type { Ctx, JourneySet } from "./types";

const PASSWORD = "chat-demo-password";
const account = (name: string, about: string) => ({ email: `chat-${name}@demo.local`, password: PASSWORD, about });

/** Send one message and wait for the answer to be read back. */
async function send({ page }: Ctx, text: string) {
  await page.getByRole("textbox", { name: "Message" }).fill(text);
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByTestId("coach-chat-live").waitFor({ state: "detached" });
}

const set: JourneySet = {
  name: "chat",
  title: "Coach chat",
  intro:
    "Screens from the real app, taken with demo accounts and a test model that gives fixed answers. Each step shows the phone at 390 px and a small phone at 320 px.",
  homePath: "/more/ai-coach",
  seed: ["npx", "tsx", "scripts/seed-chat-demo.ts"],
  accounts: {
    owner: account("owner", "admin with the coach on; a ride with a long name today, a run tomorrow, a ride the day after"),
    cap: account("cap", "admin who sent 50 messages today"),
    plain: account("plain", "a normal user"),
  },
  journeys: [
    { id: 1, title: "Ask from the hub", summary: "The hub row, the first open, a suggested question and its answer." },
    { id: 2, title: "A card", summary: "Ask to skip, the card, Apply, the card after a reload, and Changes with Undo." },
    { id: 3, title: "Ask from a session", summary: "Ask the coach on a planned session, the chat with the session on top." },
    { id: 4, title: "Failure and limits", summary: "A failed answer with Try again, and the daily cap." },
    { id: 5, title: "A normal user", summary: "No chat row on the hub." },
  ],
  flows: [
    {
      name: "owner",
      account: "owner",
      journeys: [1, 2, 3, 4],
      async run(ctx: Ctx) {
        const { page, step, go, shot, settle } = ctx;
        await step("J1 hub", async () => {
          await go("/more/ai-coach");
          await page.getByRole("link", { name: /Chat with the coach/ }).waitFor();
          await shot(1, 1, "hub", "The hub with Chat with the coach under the plan");
        });
        await step("J1 empty", async () => {
          await page.getByRole("link", { name: /Chat with the coach/ }).click();
          await page.getByTestId("coach-chat-cost").waitFor();
          await settle();
          await shot(1, 2, "empty", "The first open, three questions to tap");
        });
        await step("J1 answer", async () => {
          await page.getByRole("button", { name: "What is on today?" }).click();
          await page.getByTestId("coach-chat-answer").waitFor();
          await settle();
          await shot(1, 3, "answer", "The answer names today's ride");
        });
        await step("J2 card", async () => {
          await send(ctx, "Should I skip a session this week? My legs are heavy.");
          await page.getByTestId("coach-chat-card").waitFor();
          await settle();
          await shot(2, 1, "card", "The answer with a card, No and Apply");
        });
        await step("J2 applied", async () => {
          await page.getByTestId("coach-chat-card").getByRole("button", { name: "Apply" }).click();
          await page.getByTestId("coach-chat-card").getByText("Done").waitFor();
          await settle();
          await shot(2, 2, "applied", "The card after Apply, with Undo in Changes");
        });
        await step("J2 reload", async () => {
          await page.reload();
          await page.getByTestId("coach-chat-card").getByText("Applied").waitFor();
          await settle();
          await shot(2, 3, "reload", "After a reload the chat and the answered card are still there");
        });
        await step("J2 changes", async () => {
          await page.getByRole("link", { name: "Undo in Changes" }).click();
          await page.getByTestId("change-set").first().waitFor();
          await settle();
          await shot(2, 4, "changes", "Changes lists Coach chat with Undo");
        });
        await step("J3 session", async () => {
          await go("/week");
          const link = page.locator('a[href^="/planned/"]', { hasText: "Endurance ride" }).first();
          await link.waitFor();
          await go((await link.getAttribute("href"))!.split("?")[0]);
          const ask = page.getByRole("link", { name: /Ask the coach/ });
          await ask.scrollIntoViewIfNeeded();
          await shot(3, 1, "session", "The session page with Ask the coach");
          await ask.click();
          await page.getByTestId("coach-chat-context").waitFor();
          await settle();
          await shot(3, 2, "context", "A new chat with the session on top");
        });
        await step("J4 failed", async () => {
          await send(ctx, "Please break now");
          await page.getByRole("button", { name: "Try again" }).waitFor();
          await settle();
          await shot(4, 1, "failed", "A failed answer with Try again");
        });
      },
    },
    {
      name: "cap",
      account: "cap",
      journeys: [4],
      async run(ctx: Ctx) {
        const { page, step, go, shot, settle } = ctx;
        await step("J4 cap", async () => {
          await go("/more/ai-coach/chat");
          await page.getByTestId("coach-chat-blocked").waitFor();
          await settle();
          await shot(4, 2, "cap", "The daily cap replaces the input on open");
        });
      },
    },
    {
      name: "plain",
      account: "plain",
      journeys: [5],
      async run({ page, step, go, shot }: Ctx) {
        await step("J5 hub", async () => {
          await go("/more/ai-coach");
          await page.getByRole("heading", { name: "AI coach" }).waitFor();
          await shot(5, 1, "hub", "The hub of a normal user, no chat row");
        });
      },
    },
  ],
};

export default set;
