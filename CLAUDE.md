# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Active work: the progression rebuild

If you are asked to work on progressive overload, progression suggestions, the
increment engine, rep ranges, RIR/effort logging, or anything under
`src/lib/utils/progression.ts`, **read
[`docs/progression-revamp-plan.md`](docs/progression-revamp-plan.md) first,
starting at section 0.** It is a complete build brief written to be picked up
with no conversation history.

Short version: the engine is being rebuilt as one machine with configurable
settings, in seven phases, built in the order `0, 1, 3, 2, 4, 5, 6`. All eleven
design decisions are already made and recorded in its section 12 — build to
them rather than re-asking. All seven phases are merged to `main` (PR #34,
squashed), so branch off `main` for anything new.

Do not start from `docs/specs/smart-incrementation.md` alone: it accurately
describes the engine as it is today, which the plan is replacing.

## Feature build briefs

Seven features are planned as standalone briefs in
[`docs/plans/README.md`](docs/plans/README.md), with build order and status. To build
one, read its brief and follow it; each is written to need no conversation history.

## Personal data and the privacy policy

The app is open to the public and stores health data, so GDPR applies. Before changing anything that stores, shows, logs or sends user data, or touches browser storage, the privacy policy or the terms, use the `privacy-compliance` skill (`.claude/skills/privacy-compliance/SKILL.md`). The record of processing is [`docs/privacy/data-inventory.md`](docs/privacy/data-inventory.md).

## Working approach

These guidelines bias toward caution over speed. For trivial tasks, use judgment.

### Think before coding

Don't assume. Don't hide confusion. Surface tradeoffs.

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them — don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

### Simplicity first

Minimum code that solves the problem. Nothing speculative.

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

### Surgical changes

Touch only what you must. Clean up only your own mess.

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it — don't delete it.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: every changed line should trace directly to the user's request.

### Goal-driven execution

Define success criteria. Loop until verified.

Transform tasks into verifiable goals:
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:
```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

### Track unfinished work in BACKLOG.md

If you leave anything unfinished, partially implemented, or explicitly defer it, add an entry to `BACKLOG.md` in the repo root before reporting the task done. Don't bury deferrals in chat — they vanish next session.

Each entry needs four things: **what** the work is, **why** it was deferred, **what would unblock it**, and **where** the relevant code lives (file paths). Read existing entries for the format.

Don't put work-in-progress on `BACKLOG.md` — WIP belongs on a branch. The backlog is for *known gaps the team has agreed to leave for later*. If you finish an item, delete it.

What counts as "unfinished":
- Tier 1 / Tier 2 splits where you only shipped Tier 1.
- Out-of-scope items you noticed but didn't fix.
- Features behind a feature flag that still need ramping or cleanup.
- Tests skipped, mocks left in, debug logging not yet stripped.
- TODO comments you wrote (write the entry instead — TODOs rot in code).

What does NOT belong:
- Forward-looking ideas the user didn't agree to defer ("we could also..."). Either do them or drop them.
- Codebase-wide debts that pre-existed your work and the user didn't ask you to track.

These guidelines are working if: fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.

## Development

All development runs in Docker, driven through the `Makefile`. **Do not use `npm run dev` directly.**

```bash
make dev              # Start dev environment (app at localhost:3000)
make dev TEST=1       # Run tests before starting
make dev SKIP_BUILD=1 # Skip Docker image rebuild
make dev CLEAN=1      # Force clean build
```

Run `make help` for the full target list (db tasks, verify, clean, logs).

**Tests run locally:**
```bash
pnpm test                                        # Unit tests once (no Docker needed)
pnpm test:watch                                  # Unit tests, watch mode
pnpm test src/__tests__/format.test.ts           # Single file
pnpm test src/__tests__/format.test.ts -t "name" # Single test by name
pnpm test:int                                    # Integration: Server Actions against a real Postgres
make e2e                                         # Playwright, WebKit + Chromium
```

`pnpm test:int` and `make e2e` need the compose Postgres running (`make dev`); each creates its own `*_test` database on it and never touches the dev data. Integration tests live in `src/__tests__/integration/`: they call Server Actions directly, with only the session (`asUser`) and Next's cache faked, so the SQL runs for real. Use them for anything that writes more than one row, keys an upsert, or checks ownership.

## Testing standard

Full guide: [`TESTING.md`](TESTING.md). The rules that are not optional:

- **A change to a critical flow ships with a test that would have failed before it.** Critical flows: logging a set, the rest and exercise timers, set editing, drag-reorder, finishing a workout, login. Green unit tests are not enough evidence for these; the bugs that reach a real workout live where logic meets React state, the database or the browser.
- **Pick the layer by what can break:** pure logic → unit test (move it out of the component into `src/lib/utils/` first); timers, effects, providers → component test (`src/__tests__/components/`, jsdom); Server Actions, queries, migrations → integration test (`pnpm test:int`); a user flow → e2e spec (`make e2e`).
- **Bug fixes start with a failing test.** Write it, run it against the unfixed code, watch it fail, then fix.
- **Client code calls Server Actions through `callAction()`** (`src/lib/utils/stale-bundle.ts`) unless it already catches the rejection. A rejected action skips the failure handling and leaves the screen showing a change the server never saved.
- **e2e specs import `test` from `e2e/fixtures/test.ts`**, find elements by role/name or `data-testid` (never Tailwind classes), and check what was written via `testDb()` when a flow writes data.
- **No retries, no sleeps.** A flaky test is a bug in the test or the app; find out which.
- **Major work, redesigns and changes to a critical flow also get a journey review** before the owner tests: every step screenshotted at 390 and 320 px with demo accounts, reviewed, fixed and captured again until a fresh pass finds nothing new. Use the `journey-review` skill (`.claude/skills/journey-review/SKILL.md`); tooling in `scripts/journeys/README.md`.

## Before reporting a task complete

Run `pnpm verify` from the host. It runs `tsc --noEmit`, `eslint`, the doc-claims check, and the unit and integration suites. If anything fails, fix it and re-run before declaring the task done.

Do not skip this even when the change "looks obviously correct" — the bugs that slip through are the unexpected ones.

`pnpm verify` includes `pnpm check:docs`, which verifies the `file:line` citations and symbol names in `docs/` and `BACKLOG.md` against the actual code. It exists because a design doc in this repo cited a function that had never existed, and two review passes missed it. Prose is not type-checked; this makes the checkable part of it fail the build.

Rules it cannot enforce, which still apply when writing docs:

- **Never cite a file you have not opened at that line.** A `grep -l` hit tells you a file matched a word, not why.
- **Run the check instead of reasoning about it** when it is runnable. `node -e` settles a question about JS semantics in one line; reasoning about it is how `null` coercion gets written up as `NaN`.
- **Verify a finding before relaying it as fact**, including one from a subagent or a review. Repeating someone else's claim in your own voice makes it yours.
- Point-in-time audits opt out with `<!-- doc-claims: skip -->`, since their citations describe the code as measured.

A pre-push git hook (lefthook) runs `pnpm verify` automatically — install it once with `pnpm install` (the `prepare` script wires it up). Pre-commit is intentionally empty so commits stay fast for AI loops.

For changes that touch a critical user flow (workout logging, rest picker, set editing, drag-reorder, login), additionally run `make e2e` (or `make verify-full` for both). It needs only the compose Postgres up: Playwright prepares a separate `logeverylift_test` database, builds the app and serves the production build on port 3917, and runs specs in parallel workers, each logged in as its own e2e account and resetting it before every spec, on WebKit and Chromium. CI splits the suite across six machines, and the unit and integration tests across four. Every PR runs the whole suite while its image builds; the image is tagged `tested-<tree>` only when everything passes. A push to main with the same file tree reuses that image and skips the tests; any other push to main runs everything before it builds. Specs live in `e2e/` and import `test` from `e2e/fixtures/test.ts`, which also fails a spec on any uncaught page exception, on a history push that makes Back loop, and on a Server Action sent in a loop; add a spec when you ship a critical flow that doesn't have coverage.

## Pre-deploy smoke pass (Playwright MCP)

Before suggesting `git push` for any change that touches a **critical flow** — workout logging, set toggle, rest timer, exercise timer, set-edit view, drag-reorder, login, schema migration, or any mutating Server Action — run a manual smoke pass via the local Playwright MCP server. `pnpm verify` and Vitest don't render UI; the bugs that bite real users (timer not reaching 00:00, click handler racing the rest timer, JS error on a route, broken modal close) only surface in a real browser. This protocol catches them.

**Skip if:** the change is doc-only (CLAUDE.md, BACKLOG.md, comments), test-only, dependency bump with no code touch, or a `chore:` purely about formatting / lint silencing. Say "skipping smoke — change is X" so the skip is visible.

**Prereqs (verify before starting):**
- Dev server reachable at `http://localhost:3000`. If not, start it yourself with `make dev` (approved 2026-09-07 — no need to ask first).
- `E2E_USER_EMAIL` and `E2E_USER_PASSWORD` — the test-account credentials live in `.env.local` (gitignored) under those keys. Read them from there (e.g. `set -a; . ./.env.local; set +a`) rather than asking the user. Only ask if `.env.local` is absent or the keys are missing.

**Tools:** `mcp__playwright__browser_navigate`, `browser_snapshot`, `browser_click`, `browser_fill_form`, `browser_wait_for`, `browser_take_screenshot`, `browser_console_messages`. Save any failure screenshot to `.playwright-mcp/<flow>-fail.png` (folder is gitignored).

**Protocol — walk every step in order. On any failure, stop, screenshot, report, do NOT push:**

1. **Reachability** — `browser_navigate` to `http://localhost:3000`. Expect a redirect to `/login` (unauthenticated). Confirm the login form is visible. Capture `browser_console_messages`; any `error` level entry fails this step.
2. **Login** — fill email + password from env vars, submit. Confirm landing on `/` with the "LogEveryLift" header visible.
3. **Today's workout** — find the `Start Today's Workout` link or equivalent CTA. If absent (e.g. no active program), note it and skip steps 4–6.
   **3a. Home layout** — tap the `Edit home` pencil on the title row (or long-press a widget), tap Week, `Move up`, `Close`, `Done`, reload: the order is kept and the start button still works. Then `Edit home`, `Reset`, so the account is back on the default home.
4. **Strength set logging** — open the first exercise; tap the first set's toggle (button "Log set 1"). Confirm it becomes "Un-log set 1" (`aria-pressed=true`) and a `REST mm:ss` countdown appears. Tap again to un-log (idempotent).
5. **Timed set countdown** — find an exercise whose set summary shows `mm:ss` without `kg`. If none, skip with a note. Open the first set's edit view, override duration to the `15s` preset, save. Back on the set list, tap play. Within 20 seconds, assert `00:00` is visible (this is the timer-completion bug class). Confirm the set then shows as logged.
6. **SetEditView notes** — tap a completed set to reopen the edit view. Confirm the notes textarea renders. Type a short note, save. Reopen and confirm the note persisted.
7. **History page** — navigate to `/history`. Confirm at least one session row OR the empty-state copy. Confirm the search filter input is present. No console errors.
8. **Metrics page** — navigate to `/more/metrics`. Confirm at least one section heading (e.g. "Volume", "This Week · Volume vs Target", "Personal Records"). No console errors.
9. **PR feed** — navigate to `/more/prs`. Confirm it redirects to the Records tab of Progress (`/more/metrics?tab=records`) showing PR rows OR the empty-state. No console errors.

After all 9 pass, report `smoke ✓: 9/9 flows green` alongside the normal `pnpm verify` summary, then suggest the push. On any failure, report which step, what was expected, what was observed, and the screenshot path — the user decides whether to push anyway.

**In-container commands:**
```bash
docker-compose exec app pnpm lint          # ESLint
docker-compose exec app pnpm build         # Production build check
docker-compose exec app pnpm db:push       # Push schema changes to DB
docker-compose exec app pnpm db:seed       # Seed database
docker-compose exec app pnpm db:studio     # Drizzle Studio GUI
```

## Database migrations

Migration files in `drizzle/` are committed to git and **must never be regenerated at Docker build time**. The Dockerfile does not run `pnpm db:generate`.

**Workflow when changing the schema:**
1. Edit files in `src/db/schema/`
2. Run `pnpm db:generate` — answer the interactive prompts carefully (create vs rename)
3. Commit the generated `drizzle/*.sql` file **and** the updated `drizzle/meta/` snapshot in the same commit as the schema change
4. Apply locally: `docker-compose exec app pnpm db:migrate` (or `pnpm db:push` for quick dev iteration — but **never** ship `db:push`-only changes; prod doesn't run it)
5. Push — GitHub Action builds, ArgoCD deploys, the entrypoint runs `db:migrate` against prod which executes the new SQL

`pnpm db:generate` is intentionally NOT run by `dev.sh` — it requires human judgment on interactive prompts and must not be automated.

**Never ship a schema TS change without the matching `drizzle/<N>_*.sql` file.** Prod's `db:migrate` only runs committed SQL — a missing migration means prod's DB stays on the old schema while the deployed code references the new one, and queries crash at runtime (`column "X" does not exist`). The pre-push lefthook (`scripts/check-schema-migrations.sh`) blocks pushes that change `src/db/schema/` without adding a migration file in the same push range. If you genuinely have a type-only schema refactor that needs no migration, bypass with `git push --no-verify` (rare).

**Critical rules:**
- Never add `pnpm db:generate` back to the Dockerfile — it caused non-interactive prompt failures and generated non-idempotent SQL in CI
- `drizzle/` must not be in `.dockerignore` — the committed files must be copied into the image
- All `CREATE TYPE` statements in migration SQL must use a DO block to be idempotent:
  ```sql
  DO $$ BEGIN
    CREATE TYPE "public"."my_type" AS ENUM(...);
  EXCEPTION WHEN duplicate_object THEN NULL;
  END $$;
  ```
  See `drizzle/0000_quick_rhodey.sql` for the reference pattern.
- The production Docker entrypoint runs migrations on every boot, then seeds **only when `SEED_ON_BOOT=true`**. Seed is destructive on a populated DB — do not enable it in normal prod deploys. Use it once on a fresh environment.

## Server Action stability across deploys

**Server Action IDs change on every deploy, by design.** At build time Next.js reads `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` (`node_modules/next/dist/server/app-render/encryption-utils-server.js:96`) and salts the action IDs with it (`serverReferenceHashSalt: encryptionKey`, `node_modules/next/dist/build/webpack-config.js:420`). When it is unset, each build generates a random key. The build also writes the key into `.next/server/server-reference-manifest.json`, and the image is public on GHCR. **Do not set `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`**: a stable key would make the IDs stable, but it would also put the key in the public image. `NEXT_PRIVATE_SERVER_ACTIONS_ENCRYPTION_KEY`, which this file once told you to set, does nothing: Next 16 does not read it.

So a client that was open across a deploy sends action IDs the new server does not know. The server logs `Failed to find Server Action` and answers with the header `x-nextjs-action-not-found: 1`; the client router then throws an `UnrecognizedActionError` (`Server Action "<id>" was not found on the server`). The client handles it:

- `isStaleBundleError()` (`src/lib/utils/stale-bundle.ts`) detects that error. `callAction()` and the offline queue (`src/contexts/pending-queue-context.tsx`) both use it, for live writes and replays.
- A set write that hits it goes into the offline queue. A stale-bundle failure never counts as a retry (`afterStaleBundle` in `src/lib/utils/pending-queue.ts`), so the queue never drops a set for it.
- `reloadForFreshBundle()` asks the Service Worker to update (waiting at most 3 seconds) and reloads the page. The new page replays the queue with the new IDs. While the reload is pending, set writes go straight into the queue and are not sent.
- No reload loop: a page that a reload opened in the last 30 seconds does not reload again, and the queue retries every 30 seconds instead. After 3 reloads in a row, each within 5 minutes of the one before, with no Server Action reaching the server (counted in sessionStorage `staleBundleReloads`), it stops reloading.
- The user sees "Updating app. Your sets are saved on this phone." If reloading has stopped, a toast that stays says "App update failed. Your sets are saved on this phone. Close and reopen the app." The queue keeps its items in both cases.

Covered by `src/__tests__/components/pending-queue.test.tsx` and `e2e/stale-bundle.spec.ts`, which rewrites the action ID on every action POST so the real server answers with its not-found response.

## Architecture

**Mobile-first PWA** targeting a native iOS feel. Next.js 16 App Router with React Server Components, PostgreSQL + Drizzle ORM, Zod validation, Tailwind CSS 4 + shadcn/ui.

### Data flow rules

- **Server Components** do all data fetching — never fetch in Client Components unless required for interactivity
- **Server Actions** (`src/lib/actions/`) handle all mutations — no REST CRUD routes
- Every Server Action must validate input with a **Zod schema** before touching the database
- Types are **inferred from Drizzle schema** — never define them manually:
  ```ts
  type ProgramSet = typeof programSets.$inferSelect;
  ```
- ActionResult<T> is the standard return type for Server Actions

### Server Actions — canonical template

Copy from this template when adding a new action. Do not copy from a random existing action — many predate the auth helpers and the safe pattern is the one below.

```ts
"use server";

import { db } from "@/db";
import {
  ForbiddenError,
  assertOwner,
  requireAdmin,
  requireSession,
} from "@/lib/utils/session";
import type { ActionResult } from "@/types/workout";
import { revalidatePath } from "next/cache";
import { z } from "zod";

const myActionSchema = z.object({ id: z.number(), name: z.string().min(1) });

export async function myAction(
  data: unknown,
): Promise<ActionResult<MyType>> {
  const auth = await requireSession();              // or requireAdmin() for admin-only
  const parsed = myActionSchema.safeParse(data);
  if (!parsed.success) {
    return {
      success: false,
      error: "Invalid input",
      fieldErrors: parsed.error.flatten().fieldErrors,
    };
  }

  try {
    const [existing] = await db
      .select({ userId: things.userId })
      .from(things)
      .where(eq(things.id, parsed.data.id));
    assertOwner(existing, auth.user.id);            // throws if missing or not owned

    const [row] = await db.update(things).set({ /* ... */ }).returning();
    revalidatePath("/some/path");
    return { success: true, data: row };
  } catch (e) {
    if (e instanceof ForbiddenError) return { success: false, error: e.message };
    console.error("[myAction] failed", e);
    return { success: false, error: "Failed to update" };
  }
}
```

### Safety rules for AI-assisted changes

- Every Server Action starts with `requireSession()` or `requireAdmin()`. No exceptions.
- Every read or write of user-owned data filters by `userId` in the `WHERE` clause **or** runs through `assertOwner()`. The demo user shares tables with real users — a missing `userId` filter is a data leak.
- **Never accept `userId` as a parameter on a Server Action.** Always read it from the session inside the action (`auth.user.id`). A `userId` parameter lets callers query other users' data — even when current call sites pass the right value, the function signature invites the bug.
- Mutations that touch another user's data (admin actions, friend invites) require `requireAdmin()` *or* an explicit relationship check — never assume.
- Server Actions that use `requireAdmin()` or `assertOwner()` must wrap the body in `try/catch` and convert `ForbiddenError` to an ActionResult error (see template). Otherwise the throw becomes a generic 500 to the client.
- `console.error` in Server Actions: always tag with the action name in brackets, e.g. `console.error("[myAction] not_found", { id })`. This makes container logs greppable. Never log secrets, raw user input, or full user records — log IDs and short tags only.
- When adding a new action, copy from the template above, not from a random existing action.

### Environment variables

- Read env vars via `import { env } from "@/lib/env"` — never `process.env` in app code (`src/`). The exception is the `NEXT_RUNTIME` branch in `instrumentation.ts`, which Next.js sets and isn't user config.
- `env.ts` validates with Zod at import time. Adding a new env var: extend the schema in `src/lib/env.ts` and `.env.example`. The app will refuse to boot if a required var is missing.
- During `next build` env validation is skipped (`NEXT_PHASE === "phase-production-build"`) since prod secrets aren't available at build time. Validation runs at startup instead.
- CLI scripts in `scripts/` may read `process.env` directly — they aren't part of the app boot path.

### Directory layout

```
src/
├── app/              # Next.js routes and layouts only
├── components/
│   ├── features/     # Feature-specific Client Components (interactivity)
│   └── ui/           # shadcn/ui base components
├── contexts/         # React Contexts (e.g. WorkoutSessionContext)
├── db/
│   ├── index.ts      # Drizzle client (PostgreSQL pool)
│   └── schema/       # Schema definitions — single source of truth for types
├── lib/
│   ├── actions/      # Server Actions (one file per domain)
│   ├── utils/        # Pure utility functions (format, set-mapping)
│   └── validators/   # Zod schemas (colocated with actions)
├── __tests__/        # Vitest unit tests
└── types/            # Shared TypeScript types
```

### Key patterns

- `WorkoutSessionContext` holds active session state for Client Components
- `src/lib/utils/set-mapping.ts` (`toFlatItems`, `computeMapping`) handles drag-reorder logic for sets
- `src/lib/utils/format.ts` (`buildSetSummary`, `setToken`, `restToken`, `formatTime`) — shared formatters used across components
- Drag & drop via `@dnd-kit`
- Every page has its own `loading.tsx`, with the page's header and title in the same place and font (shared parts in `src/components/ui/PageSkeletons.tsx`). A unit test fails a page without one; add the page to `CASES` in `e2e/skeletons.spec.ts`, which fails a skeleton whose title moves when the page comes
- Back controls use `BackLink` (`src/components/ui/BackLink.tsx`) with the page's parent as `fallback`, never a hand-drawn back link: Back pops to where the user came from when that is in the app; a page inside a workout goes back only within that workout (docs/plans/back-navigation.md)
- Never push the page you are on or a page above it (`router.push`, a `<Link>` without `replace`): Back then loops between the two. Refresh in place with `router.refresh()`, open a mode of the same page (`?hand=1`) with `replace`, and leave for a page above with `BackLink`, `useReturnTo` or `router.replace`. The e2e fixture `failOnLoopPush` fails a spec that does it (`isLoopPush` in `src/lib/utils/back-nav.ts`)
- `revalidatePath()` is called after mutations to refresh Server Component data

### UI rules

- Minimum **44×44px** touch targets
- Use `:active` for tap feedback, not `:hover`
- Primary actions go in pinned bottom bars; destructive actions at the bottom of the screen
- Fixed headers and bottom navigation for iOS native feel

### Code quality

- **Reuse before adding** — check `src/lib/utils/` and `src/components/` before writing new utilities or components
- **No dead code** — if a button has no `onClick`, implement or remove it
- **No premature abstractions** — only extract a helper when it's used in 2+ places
