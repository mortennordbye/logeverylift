# Adaptive coach: a proposal after each workout and each missed session

Status: approved by the owner 2026-12-05. Steps 1 to 6 and the privacy part of 7 built on branch `feat/adaptive-coach`; the PR and the deploy are open.

The plan page the owner approved, with the before and after picture:
https://claude.ai/artifact/9VyEyxrkuVFi4hFhKVnEvi

Names marked *new* do not exist yet. Everything else was checked against `main` at `95dbc76a`.

## 0. Goal

After a finished workout, and at 23:00 on a day with a missed session, the app sends the owner's
recent training to Claude through the Anthropic API. Claude returns one proposal: a short summary
and a list of changes, each with a reason. The proposal shows as a card on Home and as a web push.
Nothing changes until the owner taps Accept. Accepted changes are stored as revisions, so the
Changes page can undo them.

Owner only. Other users and demo accounts see nothing, and no call goes out for them.

## 1. Decisions (settled, do not re-ask)

| # | Question | Answer |
|---|---|---|
| D1 | Where it runs | In the app, Anthropic API, paid from the owner's $100 monthly API credit |
| D2 | Apply mode | Propose only. The owner ticks changes and taps Accept |
| D3 | Missed | 23:00 in the user's time zone, the same day. A Garmin match that arrives later expires the proposal |
| D4 | Notify | Home card and web push. VAPID keys are live in prod since 2026-12-05 |
| D5 | Model (owner, 2026-12-05: "maybe we don't need opus for all") | Code picks per job, no extra call to decide. `claude-sonnet-5-5` by default. `claude-opus-5-5` for a missed key session, a second miss in one week, a readiness flag that day, or a race within 4 weeks. Effort `medium`. Message Batches take no `fallbacks`, so a refusal marks the check `failed` with note `refusal` |
| D6 | Wait after a workout | 30 minutes, so Garmin data is in |
| D7 | Monthly limit | `COACH_MONTHLY_USD`, default 50. At the limit, no call goes out and the card says the coach is paused until the 1st |
| D8 | Who owns strength targets | The progression engine. The coach never proposes a weight or rep change |
| D9 | Save money (owner, 2026-12-05) | See section 7. Batch API (half price), no call when there is nothing to decide, one call per day at most per trigger kind, a short input, cache only where calls are close together |

## 2. What the coach may propose

A closed list. The structured output schema allows only these kinds:

| Kind | Applied with | Limits |
|---|---|---|
| `move_session` (id, date, position) | `applySessionOp` op `move` | checked |
| `skip_session` (id, reason) | `applySessionOp` op `skip` | none |
| `change_session` (id, programId, label, notes) | `applySessionOp` op `change` | checked |
| `set_volume` (cycleId, pct) | the `set_volume` write of `manage_training_cycle`, moved out of `src/lib/mcp/tools/cycles.ts` into a shared function *new* | checked |
| `add_memory` (text) | `addCoachMemory` | none |

Each kind carries `reason` (shown to the owner) and the `expectedVersion` the model read. A change
whose version moved before Accept is not applied, and the sheet says so.

## 3. How it works

1. **Trigger.** `completeWorkoutSession` (`src/lib/actions/workout-sessions.ts:177`) queues a
   job *new* due 30 minutes later, only for an owner with the feature on. A loop *new* started in
   `src/instrumentation.ts` (the same pattern as the Garmin worker) runs due jobs every minute,
   and at 23:00 in the user's time zone queues a miss check for today.
2. **Miss check.** `sessionCompliance` (`src/lib/session-compliance.ts:242`) for today. A session
   that is still planned, has no logged workout and no Garmin candidate counts as missed. No miss,
   no call.
3. **Collect.** A new pure function, coachInput, builds the user message from: profile, coach
   memory (`listCoachMemory`), the active cycle and week, the last 14 days of planned vs done,
   Garmin readiness (`readinessToday`), and the trigger (the session, or the missed session).
4. **Ask.** One `messages.create` with `output_config.format` (JSON schema of section 2). The
   system prompt is the coach rules from `serverInstructions()` (`src/lib/mcp/instructions.ts`)
   plus the training reference (cache marker only in a batch of two or more, section 7). No tool loop.
5. **Check.** The JSON is checked against the kinds of section 2; a change that does not parse is
   kept as "dropped". The training limits run at Accept, not before (step 7): the session writes
   check them inside their own transaction, so a test run before the proposal would need a
   second write path. A change that breaks a limit is refused at Accept and the sheet says why.
6. **Save and notify.** Row in `coach_proposals` *new*, then a push through `src/lib/push.ts`.
7. **Accept.** A Server Action *new* applies the ticked changes one by one with
   `assistantContext(userId, "adaptive-coach", reason)` (`src/lib/mcp/revisions.ts`) and the
   limits on (`applySessionOp` with a limit context; the volume change through the same check as
   `manage_training_cycle` set_volume). Writer stays `assistant`, so no enum change and the Changes page shows them.
8. **Expire.** A proposal expires at the end of its week, but never before the end of the day
   after its check (a Sunday night check lasts through Monday). A miss proposal also expires when
   a Garmin match arrives, and a newer proposal replaces an older open one (note `superseded`),
   so Home shows one at a time. A change whose target moved is refused at Accept by its version.

## 4. Data

`coach_proposals` *new*: id, user_id, trigger (`workout` | `missed`), trigger_ref (session id or
planned session id), status (`queued` | `open` | `accepted` | `dismissed` | `expired` | `failed`),
due_at, summary, changes (jsonb), dropped (jsonb), model, input_tokens, output_tokens,
cache_read_tokens, cost_usd, input_hash, created_at, decided_at. Index on (user_id, status).

Health data goes to a new receiver (Anthropic). Use the `privacy-compliance` skill: a row in
`docs/privacy/data-inventory.md`, the privacy policy, and export and delete of the new table.

New env vars in `src/lib/env.ts` and `.env.example`: `ANTHROPIC_API_KEY` (optional; unset = off),
`COACH_MONTHLY_USD` (optional, default 50). The key goes in Bitwarden Secrets Manager and the
logeverylift ExternalSecret in the homelab repo.

## 5. Steps, in order

1. Key and switch: SDK `@anthropic-ai/sdk`, env vars, admin and key gate. Check: boots with and
   without the key.
2. The coachInput function. Check: unit tests on a fixed week with one miss and one done session.
3. Table, migration, the batch call, the JSON check, cost and the monthly limit. Check: integration
   tests with the client faked: saved, invalid change dropped, monthly limit reached, refusal.
4. Triggers and the loop. Check: integration tests with a fixed clock: 30-minute wait, 23:00 miss,
   Garmin match expires a miss.
5. Home card and the review sheet; Accept and Dismiss. The card is a Home notice in the `top`
   slot (`src/lib/home/notices.ts`), not a widget: it shows only when a proposal is open, as in
   the plan picture, and the layout cannot hide it. `set_volume` is shared with the MCP tool
   through `setCycleVolume` (`src/lib/cycle-volume.ts`). Check: component test, e2e spec,
   journey review at 390 and 320 px.
6. Push on a new proposal; tap opens the sheet. An "Allow notifications" control in the coach
   settings. Built as: `pushToUser` (`src/lib/push.ts`, shared with the ride alerts) sends the
   count only, never the summary, with a link to `/?coach=<id>`, which opens the sheet. The
   control is "Coach alerts are off" with Turn on, on the AI coach page; a push subscription is per
   device, so it also turns on step alerts. Check: a test proposal reaches the owner's phone.
7. Privacy docs. Then `pnpm verify`, `make e2e`, smoke pass, PR. Deploy when the owner does not
   train.

## 7. Cost rules

The owner asked to keep the cost low (D9). In order of what saves most:

1. **Batch API.** Neither trigger is urgent (a workout check already waits 30 minutes, a miss is
   checked at night), so each call goes through Message Batches at half price. The loop submits
   due jobs as one batch and collects the results on later ticks. A batch that has not ended
   after 6 hours is cancelled and the job marked `failed`.
2. **No call when there is nothing to decide.** No miss at 23:00: no call. A workout that ran as
   planned (state `done`, band green) with no readiness flag: no call, the job is closed as
   `skipped`.
3. **At most one call per day per trigger kind.** Two workouts on one day (a brick, or strength
   and a run) wait for the later one and go as one job, and the check reads all of them. A workout
   after a check that closed with no call opens that check again; a workout after a check that
   was sent gets no check of its own.
4. **Short input.** Only the facts in section 3 step 3, as compact JSON: no full program dumps,
   no set-by-set history older than 14 days. `count_tokens` in a unit test keeps the input under
   a fixed budget (start at 20,000 tokens).
5. **Cache only where it pays.** A cache write costs 25% more than plain input and lives 5
   minutes, and checks are hours apart, so a lone check gets no cache marker. The live test on
   2026-12-05 measured $0.047 a check with the marker and $0.032 without (and without the MCP app
   rules doc, which is about tools a batch check does not have). Two caches that do pay:
   - **In a batch:** when one batch holds two or more checks, the training reference gets the
     cache marker, so the first check writes it and the rest read it at a tenth of the price.
   - **Answer cache:** each check stores `input_hash` (sha256 of model, prompt and facts). A later
     check with the same input within 7 days reuses that answer with no call and no cost
     (note `answer_cache`), like `ai_plan_cache` in AI Setup.
6. **Model per job** (D5): Sonnet 5.5 at half the Opus price for routine checks, Opus 5.5 only
   for the hard cases. Effort `medium`, `max_tokens` 8,000. The model is stored on each proposal,
   so a later review can see whether Sonnet's proposals were accepted as often.
7. **Monthly limit** (D7), counted from each result's `usage`. Before a batch goes out, each check
   counts an estimate ($0.05, or $0.10 for Opus), and so do the checks still running, so a batch
   cannot go far past the limit.

## 6. Out of scope

- Applying a change without a tap.
- Strength weights and reps.
- A chat in the app. The MCP coach stays for conversations.
- Other users.
