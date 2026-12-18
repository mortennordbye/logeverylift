// Journeys of a strength workout: log a set, Back to the list, open the next set's editor, finish, add an exercise.
// Data: scripts/seed-showcase-demo.ts (upper/lower programs). Run: pnpm journeys workout --seed --base <url>
// The shots "at the tap" are taken as the new screen comes, during its slide, to show whether it opens on its skeleton.
import type { Ctx, JourneySet } from "./types";

/** Opens the first program's workout list, with the readiness check-in skipped. */
async function openWorkout({ page, go, settle }: Ctx) {
  await go("/new-workout");
  const other = page.getByRole("button", { name: "Different program" });
  if (await other.isVisible()) await other.click();
  const href = await page.locator('a[href^="/programs/"][href$="/workout"]').first().getAttribute("href");
  if (!href) throw new Error("no workout link on /new-workout");
  await go(href);
  await page.getByTestId("exercise-row").first().waitFor();
  const skip = page.getByRole("button", { name: "Skip" });
  if (await skip.waitFor({ timeout: 4000 }).then(() => true, () => false)) await skip.click();
  await settle();
}

/** Opens the first exercise from the workout list. */
async function openFirstExercise({ page, settle }: Ctx) {
  await page.getByTestId("exercise-row").first().getByRole("link").first().click();
  await page.getByTestId("set-row").first().waitFor();
  await settle();
}

async function back({ page }: Ctx) {
  await page.getByTestId("back-link").filter({ visible: true }).last().click();
}

const set: JourneySet = {
  name: "workout",
  title: "Strength workout",
  intro:
    "Screens from the real app, taken with the showcase demo account. The shots at the tap are taken as the new screen comes, during its slide, to show whether the screen opens with its content or its loading skeleton. Each other step shows the phone at 390 px and a small phone at 320 px.",
  homePath: "/",
  seed: ["npx", "tsx", "scripts/seed-showcase-demo.ts"],
  accounts: {
    showcase: { email: "showcase@demo.local", password: "showcase-demo-password", about: "upper/lower programs with about 20 weeks of history" },
  },
  journeys: [
    { id: 1, title: "Log a set and go Back", summary: "The workout list, the first exercise, set 1 logged, Back to the list." },
    { id: 2, title: "The next set's editor", summary: "The exercise with set 1 logged, a tap on set 2, its editor, Back." },
    { id: 3, title: "Finish", summary: "Every set logged, Finished, the summary, Save." },
    { id: 4, title: "Add an exercise", summary: "A new workout, the + sheet, Add exercise, an exercise picked, back on the list with it." },
  ],
  flows: [
    {
      name: "workout",
      account: "showcase",
      journeys: [1, 2, 3, 4],
      async run(ctx: Ctx) {
        const { page, step, shot, settle } = ctx;
        await step("J1 list", async () => {
          await openWorkout(ctx);
          await shot(1, 1, "list", "The workout list at the start");
        });
        await step("J1 exercise", async () => {
          await openFirstExercise(ctx);
          await shot(1, 2, "exercise", "The first exercise, no set logged");
        });
        await step("J1 logged", async () => {
          const toggle = page.getByTestId("set-row").first().getByRole("button", { name: "Log set 1" });
          await toggle.click();
          await page.getByTestId("set-row").first().getByRole("button", { name: "Un-log set 1" }).waitFor();
          // A look at the screen: the early loads come in.
          await settle(3000);
          await shot(1, 3, "logged", "Set 1 logged, the rest timer runs");
        });
        await step("J1 back", async () => {
          await back(ctx);
          await page.waitForURL((u) => u.pathname.endsWith("/workout"));
          await shot(1, 4, "back-at-tap", "Back, at the tap: the list slides in", { raw: true });
          await page.getByTestId("exercise-row").first().waitFor();
          await shot(1, 5, "back", "The workout list after Back, set 1 counted");
        });
        await step("J2 exercise", async () => {
          await openFirstExercise(ctx);
          await settle(3000);
          await shot(2, 1, "exercise", "The exercise with set 1 logged; set 2 is next");
        });
        await step("J2 editor", async () => {
          await page.getByTestId("set-row").nth(1).getByTestId("set-prescription").click();
          await page.waitForURL(/\/sets\/\d+$/);
          await shot(2, 2, "editor-at-tap", "A tap on set 2, at the tap: its editor slides in", { raw: true });
          await page.getByRole("button", { name: "Save", exact: true }).waitFor();
          await shot(2, 3, "editor", "The editor of set 2");
        });
        await step("J2 back", async () => {
          await back(ctx);
          await page.getByTestId("set-row").first().waitFor();
          await shot(2, 4, "exercise-again", "Back on the exercise");
        });
        await step("J3 all done", async () => {
          await back(ctx);
          await page.getByTestId("exercise-row").first().waitFor();
          await settle();
          const open = page.getByRole("button", { name: /^(Mark .+ as done|Finish remaining sets of .+)$/ });
          while ((await open.count()) > 0) {
            await open.first().click();
            await settle(300);
          }
          await settle(3000);
          await shot(3, 1, "all-done", "Every set logged");
        });
        await step("J3 confirm", async () => {
          await page.getByRole("button", { name: "Finished", exact: true }).click();
          await page.getByRole("button", { name: "Yes, finish", exact: true }).waitFor();
          await settle(300);
          await shot(3, 2, "confirm", "Finish workout? sheet");
        });
        await step("J3 finish", async () => {
          await page.getByRole("button", { name: "Yes, finish", exact: true }).click();
          await page.waitForURL(/\/workout\/finish/);
          await shot(3, 3, "finish-at-tap", "Yes, finish, at the tap: the summary slides in", { raw: true });
          await page.getByRole("button", { name: "Save Workout" }).waitFor();
          await shot(3, 4, "finish", "The summary");
        });
        await step("J3 saved", async () => {
          await page.getByRole("button", { name: "Save Workout" }).click();
          await page.getByRole("button", { name: "Yes, save", exact: true }).click();
          await page.waitForURL((u) => u.pathname === "/");
          await settle();
          await shot(3, 5, "home", "Home after the save");
        });
        await step("J4 sheet", async () => {
          await openWorkout(ctx);
          // A look at the screen: the early loads come in.
          await settle(3000);
          await page.getByRole("button", { name: "Workout actions" }).click();
          await page.getByRole("link", { name: "Add Exercise" }).waitFor();
          await settle(300);
          await shot(4, 1, "sheet", "The + sheet on the workout list");
        });
        await step("J4 add", async () => {
          await page.getByRole("link", { name: "Add Exercise" }).click();
          await page.waitForURL(/\/workout\/add-exercise$/);
          await shot(4, 2, "add-at-tap", "Add Exercise, at the tap: the list of exercises slides in", { raw: true });
          await page.getByRole("listitem").first().waitFor();
          await settle();
          await shot(4, 3, "add", "The Add Exercise screen");
        });
        await step("J4 picked", async () => {
          const have = await page.getByTestId("exercise-row").evaluateAll((els) => els.map((el) => el.querySelector("p")?.textContent ?? ""));
          const listed = await page.getByRole("listitem").locator("span:first-child").allInnerTexts();
          const name = listed.find((n) => !have.includes(n));
          if (!name) throw new Error("every exercise is in the workout already");
          await page.getByRole("listitem").filter({ hasText: name }).getByRole("button").click();
          await page.waitForURL((u) => u.pathname.endsWith("/workout"));
          await shot(4, 4, "picked-at-tap", `${name} picked, at the return: the list slides in with it`, { raw: true });
          await page.getByTestId("exercise-row").filter({ hasText: name }).filter({ visible: true }).waitFor();
          await settle();
          await shot(4, 5, "list", `The workout list with ${name} last`);
        });
      },
    },
  ],
};

export default set;
