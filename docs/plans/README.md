# Feature build briefs

Seven features picked from a gap review on 2026-10-25. Each brief here is written to be built in a
fresh session with no conversation history.

## How to start one

1. Read `CLAUDE.md`, then the brief.
2. Branch off `main`, one PR per brief (web push is two PRs).
3. Build to the brief. If something it says turns out wrong in the code, trust the code, fix the
   brief in the same PR, and say so in the PR body.
4. Settle anything under **Open decisions** with the user before writing code for it.
5. When merged: set the status below to `done`, and delete the BACKLOG entries the brief lists.

Names marked *new* in a brief don't exist yet; everything else was checked against the code
when the brief was written.

## Build order

| # | Brief | Status | Schema change | Critical flow |
|---|---|---|---|---|
| 1 | [Show hidden data](show-hidden-data.md) | done | no | no |
| 2 | [Plate calculator and warm-ups](plates-and-warmups.md) | done | no | yes |
| 3 | [Exercise detail page](exercise-detail-page.md) | done | yes | no |
| 4 | [Edit past sessions](edit-past-sessions.md) | done | no | yes |
| 5 | [Quick workout and session-only swap](quick-workout-and-swap.md) | merged into package C2 of the endurance plan | yes | yes |
| 6 | [Share card and recap](share-card-and-recap.md) | todo | no | no |
| 7 | [Web push and reminders](web-push-and-reminders.md) | todo | yes | yes (rest timer) |
| 8 | [Garmin deep data](garmin-deep-data.md) | phase 1 merged to main (#208, #215) | yes | no |
| 9 | [MCP access: scopes, revoke, instructions, resources](mcp-access.md) (endurance plan B2, B3) | done | data migration only | no |
| 10 | [Body measurements](body-measurements.md) | done | yes | no |
| 10 | [Home screen widgets](../home-widgets-audit.md) (audit, catalogue and build brief; section 6 is the brief, one PR) | phases 1a and 1b built (registry, edit mode, Recent PRs, Friends' activity, Garmin readiness); locked redesign and phase 2 widgets built (Streak, Body weight, Training load, Weekly sets, Race countdown); other phase 2 widgets todo | yes | yes (home start entries) |
| 11 | [Back navigation](back-navigation.md) (Back goes where you came from) | done (#238) | no | yes (set pages' Back) |
| 12 | [Plan tab redesign](plan-tab-redesign.md) (Cycles becomes Plan; four packages) | done (#247) | no | no |
| 17 | [AI coach hub](ai-coach-hub.md) (one More row for AI; the built-in AI gives saved answers, a running plan changes through the user's own AI). Rows 13 to 16 are on the `docs/endurance-journeys` branch. | done (#250) | no | no |
| 18 | [One program model](one-program-model.md) (structured endurance workouts move into programs; the workout library goes) | done (1-5 and 6a in #251, 6b in #252) | yes | yes (set logging, drag-reorder) |
| 19 | [Bike ride logger](bike-ride-logger.md) (the bike exercise plans, runs and logs a ride: modes, ride mode, push, Garmin fill, cycling numbers; nine steps, no owner input needed) | steps 0 to 8 built on `feat/bike-ride-logger` (push off until the VAPID keys are set) | yes | yes (timers, set logging) |
| 20 | [Run logger](run-logger.md) (the run exercise plans, runs and logs a run: Treadmill with belt speed and Outdoor, run mode, alerts, Garmin fill, run numbers, run threshold test; nine steps, no owner input needed) | steps 0 to 8 built on `feat/run-logger` (push off until the VAPID keys are set) | yes | yes (timers, set logging) |
| 21 | [Coach rules in the MCP instructions](coach-rules.md) (coach rules first, whole text under the 4,096 characters Claude Code shows) | done | no | no |
| 22 | [Adaptive coach](adaptive-coach.md) (after each workout and each missed session, Claude proposes plan changes; the owner taps Accept; Home card and push) | built, on branch, PR open | yes | no |
| 23 | [Coach chat, and a swap for another sport](coach-chat-and-swap.md) ("Did another sport" records a swapped session; a chat with the coach in the app; five packages A1, A2, B1, B2, B3, one per session) | done | yes (B2) | no |
| 24 | [Coach gaps](coach-gaps.md) (stable Garmin thresholds; the coach reports off-plan training; chat reads; a one-day workout card and a strength correction card with guards in code; packages 1, 1b, 2, 3, 4a, 4b, 5, one per session) | paused; package 1 built on its branch, not merged | no (expected) | no |

Why this order:
- 1 is small, has no schema change, and clears two BACKLOG items.
- 2 adds pure helpers and one action, but touches set numbering mid-workout.
- 3 fixes a progress chart bug and extracts the chart component that 6 reuses.
- 4 has the riskiest logic (rebuilding records). It ships alone so it gets full attention.
- 5 changes the core workout model, which is easier once 4 has settled the session and
  record code.
- 6 depends on 3's chart and 4's correct records.
- 7 has the most new parts (a dependency, env vars, service worker code, a policy update), so
  it goes last and blocks nothing.

## Risks that cross briefs

- **Migrations:** 3, 5 and 7 each add one. Merge them one at a time. If another migration
  landed first, rebase and re-run `pnpm db:generate` so the Drizzle journal doesn't clash.
- **Program readers:** program shares, export, and the AI/MCP program tools read programs. Once
  5 adds session-only exercise slots and ad-hoc programs, every one of those readers must
  filter them out.
- **Critical flows:** 2, 4, 5 and 7 change one. Run `make e2e` and the 9-step smoke pass in
  CLAUDE.md before merging.

## Endurance, seasons and AI coach

A larger program of work with its own plan: [`triathlon-coach-plan.md`](triathlon-coach-plan.md).
It splits the work into packages A1-E3 with their dependencies and order. Each package gets a
brief here before code. Inputs: the audit (`docs/triathlon-coach-audit.md`) and the research
(`docs/research/endurance-training-reference.md`).

| Package | Brief | Status |
|---|---|---|
| A1-A3 | [Foundations: bug fixes, time zone and units, endurance switch](foundations.md) | done |
| A4 | [Revisions, stable ids and plan versions](revisions.md) | done |
| B1, B4, D2 part 1 | [AI coach: MCP parity, coach memory, first training limits](ai-coach.md) | done |
| C1 | [Seasons, races and phases](seasons.md) | done |
| C2 (the quick workout follows as C2b) | [Session model: several slots a day, dated sessions](sessions.md) | done (#229) |
| C3 | [Athlete profile, thresholds and intake interview](athlete-profile.md) | done |
| C4, C5 | [Structured workouts, planned vs done, missed sessions and sick periods](workouts-and-compliance.md) | done |
| C6, D1 (the step editor follows as C6b) | [Endurance in the app (views, guided player, pool view, step results) and load without Garmin](endurance-app.md) | done |
| D2 part 2, D3, D4 | [Training limits part 2, strength by phase and readiness swaps](limits-strength-readiness.md) | done (#233) |
| E1, E2 | [Nutrition and race-day plan](nutrition-and-race-day.md) | done |
| (after E) | [Strict session targets: targets by place, coach proposals](strict-targets.md) | done (#269, #270, #271) |
| (after E) | [Session check: Garmin match, target vs actual per step, home widget](session-check.md) | building |
| (after E) | [Coach gaps: one-day workouts, strength fixes, off-plan reports](coach-gaps.md) | building (packages 1, 1b, 2, 3 done) |
