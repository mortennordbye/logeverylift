# Coach chat, and a swap for another sport

Status: the owner said yes on 2026-12-06 with the recommended decisions D1 to D8. All five packages are built.

The plan page with the before and after pictures (version 3):
https://claude.ai/artifact/WUWuRFpyLPhcEbAgg4wFDC

Names marked *new* do not exist yet. Everything else was checked against `main` at `f55ac100`.

## How to run this brief

This brief is written to be built in fresh sessions with no conversation history.

1. Read `CLAUDE.md`, then this whole brief.
2. Look at the status table below. Build the first package that is not `done`. One package per
   session and per PR, in the order of the table. Do not start a package before the one above
   it is merged.
3. If the owner says "do the plan" (or similar) with no other answers, the recommended answers
   in section 2 stand. Record any other answer in section 2 before you write code.
4. If something here is wrong in the code, trust the code, fix this brief in the same PR, and
   say so in the PR body.
5. When a package is merged: set its status below, and update the row in `docs/plans/README.md`.

| Package | What | Status |
|---|---|---|
| A1 | One reason sheet, "Did another sport", Change the answer | done |
| A2 | "Swapped" label on every screen, coach check runs again | done |
| B1 | Privacy text and the shared code moves (no chat yet) | done |
| B2 | Chat back end: table, limits, streaming route, tools, proposals | done |
| B3 | Chat screen, entry points, tests, journey review | done |

## 1. Goal

The owner trains for an Ironman. On 2026-12-06 the plan said a 2 h 20 min brick (bike 2:00, run
20 min), and the owner ran outside instead. The app could not record that, and the owner could
not talk to the coach about it in the app.

- **A.** A new answer, "Did another sport", records a planned session that was swapped for
  another sport. It is stored as a miss with a reason, so the week stays honest and the coach
  reads it.
- **B.** A chat with the coach inside the app. It reads the plan, Garmin and history, and
  proposes changes as cards. Nothing changes without a tap, and every change can be undone.

## 2. Decisions

Recommended answers. The owner settles them before the build (see "How to run this brief").

| # | Question | Recommended answer | Why |
|---|---|---|---|
| D1 | Does a swap count as done for the week's adherence? | No. It is a miss with the reason "Another sport". | A 58 min run is not a 2 h ride. A week under 60% done eases the next week by about 10%; that is intended. The run still counts in run time and load. |
| D2 | In a brick, can one activity count for both legs? | No | It would count km and "done" twice and take the run off the run leg. |
| D3 | Can the chat write without a tap? | No. Every change is a card with Apply. | Same rule as the adaptive coach. |
| D4 | Chat cost limit | Its own limit, $20 a month, and 50 messages a day per user | A busy chat must not stop the evening checks. |
| D5 | How long to keep chat turns? | 90 days, then delete | Enough to look back on a block; less health data kept. |
| D6 | Who gets the chat? | Admin accounts only (`premiumFor`), as the adaptive coach | Only the owner's data goes to Anthropic. |
| D7 | After a swapped key session, does home still offer "Move to"? | Yes | The long ride is still the key work of the week. |
| D8 | What does a user without Garmin, or a strength session, see under "Did another sport"? | The text field only | Works for everyone. |

## 3. The ground (checked 2026-12-06)

Why A does not use Pick. The `pick` op has no sport check (`src/lib/planned-sessions.ts:1023`),
and only the candidate list filters by sport (`src/lib/session-match.ts:135`). But a picked
activity is taken out of both auto-match paths (`src/lib/session-compliance.ts:303` and
`src/lib/session-compliance.ts:315`), so picking the run for the bike leg takes it off the run
leg. A pick also counts the session as done in adherence, and the week page adds the done
distance under the session's sport (`src/app/week/page.tsx:94`), so run km would land in bike km.

The miss op. `miss` accepts today and earlier, and only a session with status planned
(`src/lib/planned-sessions.ts:1013`). `unmiss` takes it back (`src/lib/planned-sessions.ts:1019`),
but no screen calls it today; only MCP does. The reason list is `MISSED_REASONS`
(`src/lib/utils/checkin.ts:9`), at most `MISSED_REASON_MAX` characters
(`src/lib/utils/checkin.ts:13`), built by `missedReasonText`.

Where a miss is answered today. Only the 20:00 check-in (`CheckinSheet`) asks for a reason.
`AnswerButtons` saves a miss in one tap with no reason
(`src/components/features/SessionAnswers.tsx:92`), and so does `DidYouDoItSheet`
(`src/components/features/SessionAnswers.tsx:397`). `AnswerButtons` is used on home and in the
calendar; `DidYouDoItSheet` in the cycle's session list. A session of today is in state planned,
not unconfirmed, so "Did you do it?" does not show for it until tomorrow
(`src/lib/utils/session-compliance.ts:447`).

What a miss sets off. A miss lowers adherence; under 0.6 the next week is eased about 10%
(`src/lib/utils/periodization.ts:363`). A planned ride of `KEY_LONG_SECONDS` or more can be a key
session (`src/lib/utils/session-compliance.ts:455`), and a missed key session gets a "Move to"
suggestion (`moveSuggestion`, `src/lib/session-answers.ts:96`).

How the coach sees a miss. `queueMissChecks` queues one check per day at 23:00 and stores it once
(`src/lib/coach/jobs.ts:92`). It takes only sessions that are still planned, missed or
unconfirmed (`src/lib/coach/jobs.ts:85`). `compactSession` sends `missedReason` to the model
(`src/lib/utils/coach.ts:116`). An answer given after the check has run starts no new check.

The run leg. Auto-pairing has no length limit, so a 58 min run matches a 20 min run leg. Its
ratio is then 290%, and `complianceBand` reads orange
(`src/lib/utils/session-compliance.ts:42`). That is right and stays.

The Garmin list. `garminCandidates` (`src/lib/session-compliance.ts:219`) reads a user's
activities for a date range, with the local start date. It has no start time; add one. Garmin is
on only where `garminAllowedFor` says so.

The adaptive coach's proposals. `coach_proposals` has a unique index on user, trigger and day
(`src/db/schema/coach-proposals.ts:68`), and `COACH_TRIGGERS` holds only workout and missed
(`src/db/schema/coach-proposals.ts:18`). `acceptProposal` (`src/lib/coach/proposals.ts:95`)
reads that table and calls `applyCoachChange` (`src/lib/coach/apply.ts:33`, moved there in B1). The change kinds are
`COACH_CHANGE_KINDS` (`src/lib/utils/coach.ts:142`). `monthSpendUsd` sums the cost of all
proposals of all users (`src/lib/coach/jobs.ts:117`). `batchCostUsd` is the half-price batch
cost (`src/lib/utils/coach.ts:251`). `purgeOldProposals` runs from `coachTick`
(`src/lib/coach/jobs.ts:383`).

The MCP tools. About 50 `registerTool` handlers under `src/lib/mcp/tools`. The logic sits inside
the handler closures, and the write tools write at once. They cannot be given to a chat as they
are.

Routes and shutdown. The middleware lets only listed `/api` paths through without a session
cookie (`src/middleware.ts:11`); others go to the login page. `requireSession` redirects
(`src/lib/utils/session.ts:31`). On SIGTERM the database pool ends at once
(`src/lib/shutdown.ts:18`).

Privacy. Five rows of `docs/privacy/data-inventory.md` (profile, coach memory, athlete profile,
sick periods, fueling) say the data is never sent to the in-app AI. The Anthropic recipient row
lists exactly what the evening check sends (no free text, no Garmin activities, no workout
notes). `LEGAL_VERSION` is in `src/lib/constants/legal.ts:7`. `src/lib/garmin/access.ts` quotes
Garmin's Personal API terms.

e2e. `playwright.config.ts` sets `ANTHROPIC_API_KEY` to a fake key and `ANTHROPIC_BASE_URL` to a
closed local port, so the coach loop never reaches Anthropic. The server is started by
`scripts/e2e-serve.sh`.

## 4. Packages

Each package is one PR. Bug-fix rule from `TESTING.md`: write the failing test first.

### A1. One reason sheet, "Did another sport", Change the answer

Critical flow: no (planned sessions, not set logging). Schema change: no.

1. **Privacy check first.** Run the `privacy-compliance` skill. The reason copies Garmin data
   (sport and minutes) into `planned_sessions.missed_reason`, and that copy stays after the user
   deletes their Garmin data. Record it in `docs/privacy/data-inventory.md` (sick-periods or
   plans row, and the Garmin row).
2. **Tests first.**
   - Unit: the reason text built from an activity ("Another sport · Run 58 min"), cut to
     `MISSED_REASON_MAX`; a typed text gives "Another sport · Ski 1 h".
   - Integration (`src/__tests__/integration/`): a swap on a brick's bike leg stores a miss with
     the reason; the run leg stays matched to the run; adherence counts the bike leg as missed;
     `unmiss` takes it back.
3. **"Another sport" in `MISSED_REASONS`.** The reason text is the label, a middle dot, then the
   sport and minutes, or the typed text. No colons (UI copy rule).
4. **One reason sheet *new*.** Move the reason picker out of `CheckinSheet` into a shared sheet.
   Use it in `CheckinSheet`, in `AnswerButtons` (Missed opens the sheet instead of saving at
   once) and in `DidYouDoItSheet`. All writes go through `callAction`.
5. **The activity list.** A server action *new* returns that day's swim, bike and run activities
   whose sport is not the session's sport (from `garminCandidates`, with a start time added).
   Gate it on `garminAllowedFor` and the endurance add-on; otherwise the sheet shows only the
   text field (D8). Each row: sport, start time, km, minutes.
6. **"Did another sport" on today's session.** A button on the planned session page
   (`src/app/planned/[id]/page.tsx`) for a session of today that is still planned. It opens the
   same sheet with "Another sport" chosen.
7. **Change the answer.** A control where a missed session shows its answer, calling `unmiss`.
   Built on the planned session page (`MissedAnswer`), the one screen that shows a miss's reason.
8. **e2e spec** (`e2e/`): answer "Did another sport" on a bike session, check the stored reason
   with `testDb()`, then Change the answer.
9. `pnpm verify`, the smoke pass, a journey review of the sheet at 390 and 320 px, the PR.

Done when: the owner can answer the brick swap from today's bike leg, and from the 20:00
check-in on another day.

### A2. "Swapped" label, and the coach check runs again

Critical flow: no. Schema change: no.

1. **One helper *new*** in `src/lib/utils/checkin.ts` that says whether a reason is a swap, built
   from the constant, not a typed string. Unit test, including "Other" with a note that starts
   with the same words.
2. **"Swapped" where a miss shows.** The band label in `SessionAnswers.tsx` (`BandLabel`), the
   week page, the cycle page, the calendar, the planned session page, the session actions, the
   home week widget and the missed-key card. Find each with a search for the missed band and
   `missedReason`; list them in the PR body.
3. **The coach check runs again.** When a swap is saved for a day whose missed check is already
   stored as skipped (no miss at the time) or done, queue a new check for that day. The unique
   index allows one row per user, trigger and day, so reopen the skipped row, or add a trigger
   kind; pick the smaller change and write it here. Integration test.
   **Built:** a trigger kind `swap` (`COACH_TRIGGERS`, a text column, so no migration).
   Reopening covered only a skipped row; a check that was sent may hold an open proposal, which
   a reopen would lose. `queueSwapCheck` (`src/lib/coach/jobs.ts`) queues it only when the day's
   miss check exists and is not still queued; it runs as a miss check of the swapped sessions,
   and its proposal replaces the older open one.
4. Journey capture of the screens that changed, `pnpm verify`, the PR.

Done when: every screen that shows the bike leg says "Swapped", and the next coach check reads
the swap.

### B1. Privacy text and the shared code moves

No chat yet. No visible change. Schema change: no.

1. **Privacy.** Run the `privacy-compliance` skill for the chat. Change the five inventory rows,
   the Anthropic row (free text, Garmin activities and what the tools read now go out, for the
   chat), the privacy page and the coach memory comment that say "never sent to the in-app AI".
   Workout notes and body weight stay out of the chat. Check Garmin's Personal API terms before
   Garmin activities go to Anthropic; if they do not allow it, leave Garmin out of the chat's
   tools and say so here. Bump `LEGAL_VERSION`. The owner approves the text before merge.
2. **Read functions out of the MCP handlers.** Move the read logic the chat needs (today's
   sessions, the week's compliance, the active cycle, Garmin activities, coach memory, athlete
   profile) into plain functions that MCP and the chat both call. MCP tests green before and
   after, with no change in output.
3. **Apply out of `acceptProposal`.** Move the apply code so that the chat can apply a change
   without a `coach_proposals` row. Add a `miss` case for the swap from A. `COACH_CHANGE_KINDS`
   and the batch coach's schema stay as they are.
4. **Writer names in Changes.** Today both the adaptive coach and the chat would show
   "An assistant". Name the client ids "Coach check" and "Coach chat".
5. `pnpm verify`, the PR.

**Built (B1):**
- Garmin: Garmin's public Personal API pages say it is for personal use of your own data and say
  nothing on sending it to an AI service; the binding terms are on the logged-in key page. The
  owner decided on 2026-12-07 that the chat reads Garmin activities, since only the owner's own
  Garmin data is in the app.
- Reads: `plannedSessionsDetail`, `complianceSummary`, `trainingCycleDetail` and
  `garminActivityList` in `src/lib/coach/reads.ts`; the MCP tools call them. Coach memory and the
  athlete profile were already plain functions (`listCoachMemory`, `getAthleteProfile`,
  `listInjuries`, as `coachFacts` uses them), so nothing moved for those.
- Apply: `applyCoachChange` and `refusalText` in `src/lib/coach/apply.ts`, with the client id as
  an argument and a `miss_session` kind (`ApplyChange`) the batch schema does not have.
- Names: `COACH_CLIENT_NAMES` in `src/lib/utils/coach.ts`; `clientNames` in
  `src/lib/actions/plan-revisions.ts` uses them before the OAuth client table.
- Privacy: `LEGAL_VERSION` 2026-12-07.1. `CONSENT_VERSION` stays: the chat is for admin accounts
  only, on the operator's own explicit choice (Art. 49(1)(a)), so no other user must accept again.
  The chat's own table gets its inventory row in B2.

### B2. Chat back end

Schema change: yes (migration, see `CLAUDE.md`). No screen yet.

1. **Tables *new*.** A conversation and its turns: role, text, tool calls, proposals with their
   outcome, model, tokens, cost, status (pending, done, failed). In the data export and in
   account delete. A purge of turns older than 90 days next to `purgeOldProposals` (D5).
2. **Limits.** A new env var for the chat's monthly limit (D4), in `src/lib/env.ts` and
   `.env.example`, summed from the chat's own table. A full-price cost function next to
   `batchCostUsd`. Turns in progress count with an estimate, so two tabs cannot pass the limit.
   A daily message cap per user. At the limit the chat says so and stops.
3. **The route *new*** (a route handler, not a Server Action, so it can stream).
   - Add it to the middleware's allowed paths, and check the session inside: 401 when logged
     out, 403 when not admin. Check the `Origin` header.
   - Save the user's message and a pending turn before the model call. Save tokens and cost
     after each model call. A deploy then loses only the answer in progress.
   - Stream with the Anthropic SDK (Messages API, not batches), Sonnet 5.5, prompt caching on
     the system prompt and the tool list. Send a keep-alive event every few seconds during tool
     rounds, and `Cache-Control: no-cache, no-transform`.
   - At most 5 tool rounds per message. A size limit on each tool result.
4. **Tools.** The read functions from B1, and write tools that do not write: each returns a
   proposal (a change of a kind from B1 step 3, or a swap), stored on the turn. The card is
   built from the stored change, never from the model's text.
5. **Apply.** A Server Action *new* applies one stored proposal with the shared apply code,
   writer "assistant" and client id "Coach chat", so undo works in Changes.
6. **Tests.** Integration: a turn is saved before the call; Apply writes a revision and undo
   reverts it; the limit and the daily cap stop a message; a cut turn is marked failed. Model
   faked through a client passed in, as the coach's batch client is.
7. `pnpm verify`, the PR.

**Built (B2):**
- Tables `coach_chats` and `coach_chat_turns` (`src/db/schema/coach-chat.ts`, migration
  `drizzle/0111_tearful_iceman.sql`), in `collectUserData` and the inventory. `purgeOldChatTurns`
  and `failStaleChatTurns` (a pending answer older than 10 minutes) run in `coachTick`.
- Limits: `COACH_CHAT_MONTHLY_USD` (default 20) in `src/lib/env.ts`; the repo has no
  `.env.example`. `chatCostUsd` next to `batchCostUsd`. `startChatTurn` checks the daily cap
  (`CHAT_DAILY_MESSAGES`) and the month under one advisory lock, with `CHAT_ESTIMATE_USD` for each
  answer in progress. The chat always uses Sonnet 5.5 (`CHAT_MODEL`).
- Route `src/app/api/coach/chat/route.ts`: events `turn`, `text`, `tool`, `done`, `error`, and a
  `: ping` comment every 5 s. The answer is saved even when the user leaves. `COACH_CHAT_BASE_URL`
  points the SDK at a fake model server for e2e (B3); unset in prod.
- Loop `runChatTurn` in `src/lib/coach/chat.ts`; tools in `src/lib/coach/chat-tools.ts` (six reads,
  six proposals). The card text comes from `chatProposalTitle`, never from the model.
- Apply and No: `applyChatProposal` and `declineChatProposal` in `src/lib/actions/coach-chat.ts`,
  through `decideChatProposal`, which locks the turn so a double tap applies once. For B3:
  `latestChat` and `chatMonthCostUsd` read the screen's data.

### B3. Chat screen and entry points

1. **Mockup first.** A clickable mockup of the chat screen in the app's look (monochrome, Inter,
   44 px targets, pinned input). The owner approves it before the build.
2. **The screen** under `src/app/more/ai-coach/` with `BackLink`. History loads by POST, so the
   service worker keeps no copy. Apply and No through `callAction`.
3. **Entry points.** A row on the AI coach hub (`AiCoachHubClient`), and "Ask the coach" on a
   planned session, which opens the chat with that session as context.
4. **e2e.** A fake model server started by `scripts/e2e-serve.sh` on its own address setting for
   the chat (the coach's batch loop keeps its closed port). Its answers depend on the request,
   not on the spec, because parallel workers share one server. Spec: ask, see the stream, see a
   card, Apply, see it in Changes, Undo.
5. **Journey review** (`journey-review` skill) at 390 and 320 px, fix rounds until a fresh pass
   finds nothing new.
6. `pnpm verify`, `make e2e`, the PR.

Done when: the owner's checks in section 6 pass.

**Built (B3):**
- Screen `src/app/more/ai-coach/chat/page.tsx` with `CoachChatClient`. It reads the chat by POST
  (`loadCoachChat`), which also returns the daily cap or monthly limit text, so a limit replaces
  the input on open. New chat starts a fresh conversation; `?session=<id>` starts one about that
  session, with the session on top.
- Entry points: a row on the hub (`AiCoachHubClient`, `chat` prop) and an "Ask the coach" button
  on the planned session page.
- e2e: `scripts/e2e-fake-model.mjs`, started by `scripts/e2e-serve.sh` on `E2E_MODEL_PORT`
  (`COACH_CHAT_BASE_URL` in `playwright.config.ts`); spec `e2e/coach-chat.spec.ts`.
- Journeys: `scripts/journeys/chat.journeys.ts` with `scripts/seed-chat-demo.ts`, three captures
  and two fresh QA passes. The review found that the hub's cards shrank to thin bars when the
  page was taller than the screen (there before this work); fixed with `shrink-0`.

## 5. Not in scope

- The MCP coach in Claude stays as it is.
- The adaptive coach's evening checks, their limit and their push stay as they are.
- Pick and same-sport auto-matching stay as they are.
- The chat does not propose strength weights or reps; the progression engine owns them.
- Voice, photos, push from the chat, and other users.

## 6. How the owner checks the result

A:
1. Open today's brick, bike leg. Tap "Did another sport". The outdoor run is in the list.
2. Tap it, then Save. The bike leg reads "Swapped". The run leg is still matched.
3. Tap "Change the answer". The bike leg is open again. Answer once more.
4. On another day, the 20:00 check-in shows "Did another sport" too.
5. The next morning the coach card shows what the coach check made of it.

B:
1. Open More, AI coach, Chat. Ask "what is on today?". The answer names today's sessions.
2. Say that a run was too easy. A card comes. Tap Apply, see it in Changes as "Coach chat",
   tap Undo.
3. The month's chat cost shows on the coach page, under its limit.

## 7. Risks

- **Deploys break open workouts.** Do not deploy while the owner trains.
- **Garmin terms** may not allow sending activities to Anthropic (B1 step 1). Then the chat
  reads no Garmin data, and the swap card in the chat uses the reason text only.
- **Cost.** Full-price streaming with tool rounds costs more per message than the batch checks.
  The limit and the daily cap hold it; check the first month's spend.
