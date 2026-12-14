# Coach gaps: one-day workouts, strength fixes, off-plan reports

Status: the owner said yes on 2026-12-09 to plan page version 4, with the recommended decisions.
Two reviews then ran: an independent review of v2 and a red-team battle test of v4. Version 5 of
the plan page and this brief take in every finding (package order changed: 1b added, 4 split).

Package 1 ships in #321 and package 1b in #322. The build runs one package per PR, in the order
of the table below.

The plan page (private to the owner) holds the before and after pictures, the guards, the
validation against the owner's real data, and both review tables:
https://claude.ai/artifact/7vZT8dMhjxKZWL7bBg8mws

This repo is public. The owner's own numbers (thresholds, heart rates, watts, dates of
sessions) stay out of it: they are on the private plan page and in the app's database. Tests use
made-up values.

Names marked *new* do not exist yet. Everything else was checked against `main` at `2baad1a9`.

## How to run this brief

This brief is written to be built in fresh sessions with no conversation history.

1. Read `CLAUDE.md`, then this whole brief, then the plan page.
2. Build the first package in the table that is not `done`. One package per session and per PR,
   in the order of the table. Start every bug fix with a test that fails on the old code.
3. If something here is wrong in the code, trust the code, fix this brief in the same PR, and say
   so in the PR body.
4. When a package is merged: set its status below, and update the row in `docs/plans/README.md`.
5. Packages 2 and 3 send new data to Anthropic: use the `privacy-compliance` skill first.
6. Card packages (4a, 4b, 5) get a journey review at 390 and 320 px before the owner tests.

| Package | What | Status |
|---|---|---|
| 1 | Stable Garmin thresholds | done (#321) |
| 1b | Close two live gaps: another session's day copy, single restore | done (#322) |
| 2 | The coach sees planned against done, and reports off-plan training | done (#323) |
| 3 | The chat can read what it needs (no notes) | done (#324) |
| 4a | Guard library and the one-day workout card ("Today only") | done (#326) |
| 4b | MCP `day_steps` and the threshold card | done (#327) |
| 5 | Strength correction card (a program change) | done (#325) |

## 1. Why

A user asked the in-app coach chat to turn a planned zone 2 run into a ride, with watts, cadence
and zones to follow. The chat said it could only change a session's name and notes. That was
wrong: `propose_change` can already put another existing program on the day, but no chat tool can
build a workout. It then gave targets as text only, from threshold values in coach memory entries
that were out of date. The stored thresholds had changed since, and no chat tool reads thresholds.

The owner widened the ask:

- The coach must be able to replace or change a workout for one day.
- If the strength engine's prescription is clearly wrong, the coach must be able to change reps
  and weights.
- "It doesn't mess up the whole program", and every number is "based on real data".
- If the athlete trains off plan, the coach must notice and say so.
- Validate the plan, and battle-test it from every angle.

Real data shows the off-plan case: rides can run above the planned power at a low HR, and
tempo blocks can run above plan too. The step check marks them "over", but only the Home "Last
session" widget reads `sessionVerdict`, and a user can hide that widget. The after-workout coach
and the chat see only the band, which judges time.

The same data can show a second conflict: the planned zone 2 run band from the stored run LTHR
can be higher than the HR of a user's real easy runs. Either the thresholds are off or the zones
differ by sport; a threshold test decides it.

## 2. Two kinds of change (the owner, 2026-12-09)

A **one-day change** and a **program change** are different things, and the app keeps them apart
in the card, the guards and the write:

| | One-day change ("Today only") | Program change |
|---|---|---|
| Writes | A hidden one-day program for one dated session (`day_steps`, `dayProgramFromWorkout` in `src/lib/program-day-copy.ts`) | The program itself (template) |
| Reaches | That day only | Every coming session that runs the program |
| Card | Scope line "This day only. The program and other days stay." | Scope line with the program and the count of sessions; values before and after |
| Guard | Not harder and not longer than the reference; safe days only | Patch only the named fields; a reason from data; the engine's own next step shown |
| In this brief | Packages 4a and 4b (swim, bike, run) | Package 5 (strength). Program-wide bike and run step edits stay out of scope. |

## 3. Decisions (recommended, accepted with the yes)

| # | Decision |
|---|---|
| D1 | Power and HR disagree on the athlete's rides: the card keeps the lower target and shows a warning with the numbers. Other choices were "HR leads" and "no Apply until the threshold test". |
| D2 | A day swap cannot be harder than the plan. |
| D3 | The same-intent check runs in the chat (also on the existing `propose_change` program change) and on MCP `day_steps`, not on MCP `change`: Claude over MCP builds plans on purpose, and the limits stay its check. |
| D4 | Program-wide edits to bike and run steps in the chat: not now. The weekly sync rewrites some step fields, and MCP can already do it. |
| D5 | A card that proposes an FTP or LTHR value (source `coach`), in package 4b, with a scope line. The card says that it changes the targets of every program that uses the value, and that Garmin then stops updating it (the sync only replaces a current `garmin` row). |
| D6 | Off-plan training is reported in the after-workout coach card on Home. No extra push. |
| D7 | No new extra session on a free day. |

## 4. The ground (checked 2026-12-09)

**The chat today.** `CHAT_TOOLS` in `src/lib/coach/chat-tools.ts` has 12 tools: reads of sessions
(31 days), compliance, the active cycle, Garmin activities (no power), coach memory and the
athlete profile (no thresholds); proposals to move, skip, change (program, label, notes), swap,
set this week's volume and add a memory entry. A proposal writes nothing: it is stored on the
turn, and Apply runs `applyCoachChange` (`src/lib/coach/apply.ts`) as the assistant writer, with
the training limits and `NO_OVERRIDE` (`src/lib/coach/apply.ts:35`). Each write is a revision the
owner can undo in Changes. A new change kind goes on `ChatChange` (`src/lib/utils/coach-chat.ts`),
a tool in `CHAT_TOOLS`, a case in `runChatTool` and a case in `applyCoachChange`; the batch
coach's `coachChangeSchema` stays as it is. The chat prompt (`src/lib/coach/chat.ts`) says "Never
change strength weights or reps: the progression engine owns them"; package 5 changes that rule.

**MCP versus chat.** MCP has about 54 tools; the chat has none for programs, exercise history,
PRs, training load, Garmin status and trends, step results, thresholds, seasons or revisions.
Neither MCP nor the chat can make a one-day copy: the `own_day` and `day_steps` session ops are
reached only from the app's "Change this day only" and from the readiness swap
(`src/lib/readiness-swap.ts`).

**One-day programs.** `day_steps` in `applySessionOp` (`src/lib/planned-sessions.ts`) builds a
program with `forPlannedSessionId` set (`dayProgramFromWorkout`); `listedPrograms`
(`src/lib/plan-live.ts`) hides it from program lists, and `dropDayCopy` soft-deletes it when the
session goes back to the template. A strength program is never copied (`copyProgramForDay`):
the engine's history is keyed by program and slot, so a copy would start with none.

**Workout steps.** `parseWorkout` (`src/lib/utils/workout-steps.ts`) checks a step tree and
refuses a wrong anchor. `resolveWorkout` resolves only the main target; `resolveTarget` resolves
any. `isHardWorkout` calls power hard only from 90% FTP (`HARD_FROM`). `estimateWorkout` gives
time and distance, not load; load comes from `plannedLoad` (`src/lib/utils/training-load.ts`),
which gives an HR, cadence or RPE target the default intensity and marks the load `partial`.

**Thresholds.** One row per value in `athlete_thresholds`. `currentThresholds`
(`src/lib/utils/thresholds.ts`) takes the latest date, whatever the source. The Garmin sync
replaces only a current `garmin` row (`src/lib/athlete-profile.ts`).

**The strength engine** (`src/lib/utils/progression.ts`). It reads the last logged sessions of a
slot and takes the load from the log, not the plan. It needs `REQUIRED_HITS` (2) clears before
it adds weight. After a heavier earlier session it may propose that weight again (`"retry"`,
`src/lib/utils/progression.ts:1659`). A session older than `progressionConfigAt` is held inert
(`src/lib/utils/progression.ts:682`). A target rep change does not stamp, by design (SI-9a). The
MCP set write replaces every field it is not sent with null, 0 or "working"
(`setValues`, `src/lib/mcp/tools/programs.ts:139-172`).

**Privacy.** `docs/privacy/data-inventory.md` says thresholds, proposals and workout notes are
not sent to Anthropic. Packages 2 and 3 change that for thresholds and step results, never for
notes.

## 5. Packages

### 1. Stable Garmin thresholds

The watch keeps a cycling zone profile and a default profile for the other sports, and each
activity carries its own profile's max HR and LTHR. `thresholdHistory` in
`src/lib/garmin/analytics/trends.ts` took the watch LTHR from the newest activity of any sport,
and `garminSuggestions` in `src/lib/athlete-profile.ts` took max HR the same way, so a stored
Garmin max HR and run LTHR flipped after each ride (seen in prod). The race pacing numbers
(`src/lib/garmin/queries.ts`) used the same newest value for both bike and run LTHR.

- `watchLthr` is the default profile's value; `watchLthrBike` *new* is the cycling profile's
  value. Bike LTHR never takes a run value.
- `watchMaxHr` *new* takes max HR from the default profile, and from the cycling or swim profile
  only when there is nothing else.
- The default profile is the newest run, else the newest activity that is not a ride or a swim
  (a swim can have a profile of its own). Only activities of the last 90 days count, for every
  profile, so an old value never beats a fresh one.
- Race pacing now takes the watch LTHR from the 90-day window, like the estimates. Say so in the
  PR.
- Tests in `src/__tests__/garmin-trends.test.ts`: alternating rides and other sports, an old
  run, a swim. They failed on the old code.

### 1b. Close two live gaps

Both exist today, without any new card.

- A session can be given another session's hidden one-day program: `ownedProgram` in
  `src/lib/planned-sessions.ts` and `ownProgramName` in `src/lib/coach/chat-tools.ts` check
  `livePrograms`, not `listedPrograms`. When the first session changes, its copy is soft-deleted
  and the second session points at a deleted program. Refuse a program whose
  `forPlannedSessionId` is another session.
- Restoring one revision of a session (`restorePlannedSessionTo` in `src/lib/plan-revisions.ts`)
  writes `programId` from the snapshot without a check that the program is live, and does not
  drop the current day copy. Check it, and call `dropDayCopy`. (Undo of a whole change set is
  already safe.)
- Integration tests for both.

### 2. The coach sees planned against done

- A pattern check *new* over the step check (`sessionVerdict` in `src/lib/utils/session-check.ts`):
  the same metric out of range on 2 of the last 3 sessions of one kind. Judge the share of work
  time out of range, with a margin of about 5% of the anchor: the check's own margin (`MARGIN`,
  3 W for power) would fire on rides 4 W over. Leave out warm-ups, ramps, `free` steps, tests
  and races.
- Report a pattern once, until it breaks or the threshold changes. Never nag.
- When HR is in zone 1-2 at the over-target power, lead with "FTP may be low", not "ride easier".
- The after-workout check is queued only when an app workout finishes, and runs 30 min later;
  the Garmin sync runs every 30 min. Also run the check from the Garmin sync, and only when the
  Garmin activity is in.
- The after-workout coach (`coachFacts` in `src/lib/coach/facts.ts`, `src/lib/coach/jobs.ts`)
  gets the check and the pattern, and tells the owner with the numbers and two ways out (train to
  plan, or test the threshold).
- MCP `get_step_results` gives `targetHit: null` for Garmin results, because `compareStep`
  compares `result.value`, which those results do not fill (`src/lib/utils/step-results.ts:110`).
  Judge with the session check instead.
- Privacy: step results and thresholds now go to Anthropic. Update
  `docs/privacy/data-inventory.md`, the privacy policy and its version.

As built (`offPlanPatterns` in `src/lib/utils/off-plan.ts`, `currentPatterns` and `toldPatterns` in
`src/lib/coach/facts.ts`, `queueGarminChecks` in `src/lib/coach/jobs.ts`):

- "One kind" is one sport, as the plan page's test reads ("power over on 2 of 3 rides"). The last
  3 rides or runs of the last 42 days that judged the metric count. Power, heart rate and pace are
  judged; cadence is not, since both ways out are about a threshold.
- A session is out one way when at least half of its judged work time is. The anchor is FTP, the
  sport's LTHR (else max HR) or threshold pace; a fixed target with no stored threshold takes 5% of
  the target itself.
- The 5% rule also decides when a threshold counts as changed: a session judged at a threshold 5%
  or more away from the newest one drops out, and a pattern told at a threshold less than 5% away
  counts as told.
- "Report once" needs a store, so this package has a migration after all: `coach_proposals.patterns`
  (jsonb) keeps when the check read the patterns, the keys that held (sport, metric, way, threshold
  value) and the keys it told. A check that failed or was skipped told nothing.
- The Garmin path is a new trigger `garmin` with planned session ids: a done bike or run session
  with no logged workout, once its activity has `files_fetched_at`, from the Garmin worker.

### 3. The chat can read

- New chat tools in `src/lib/coach/chat-tools.ts`: thresholds (value, source, date, stale flag),
  a program's contents with resolved targets and its version, Garmin power, training load,
  readiness, the step check, and strength history for one exercise.
- No notes field in any new read: session, set and exercise notes never go to Anthropic. A unit
  test checks it, for both `notes` and the step field `note`.
- A turn has at most `CHAT_MAX_ROUNDS` model rounds (5, `src/lib/utils/coach-chat.ts:12`). The
  propose tools read thresholds and history on the server and return the data lines themselves.
- The chat prompt: thresholds only from the thresholds tool, never from memory text.
- Tool results are not cached; measure the turn cost again against `CHAT_ESTIMATE_USD`.

As built (`src/lib/utils/coach-reads.ts`, the chat tools in `src/lib/coach/chat-tools.ts`):

- Seven tools: `get_thresholds`, `get_program` (by program or session), `get_session_check`,
  `get_garmin_activity`, `get_training_load` (7 to 28 days), `get_readiness` and
  `get_exercise_history`. Each result is built by a whitelist shaper; the unit test feeds them rows
  full of notes. `programWorkouts` copies the exercise notes into the workout `description`, so
  that field is left out too, and the fuel log of a Garmin activity is dropped.
- The MCP reads they share moved to `src/lib/coach/reads.ts` (`programDetail`, `exerciseHistory`,
  `garminActivityDetail`); `exerciseHistory` reads notes only for MCP.
- `resolveWorkout` names a missing threshold only for the main target, so the program read checks
  every target, cap and outdoor target with `workoutAnchorKinds`.
- `propose_change` with a program returns its step lines and the thresholds they use.
- Turn cost, measured from result sizes: a typical turn of 3 rounds about $0.04 warm and $0.08 cold,
  a heavy turn of 5 rounds about $0.14 cold, the worst case with clipped results about $0.29.
  `CHAT_ESTIMATE_USD` stays $0.15.

### 4a. Guard library and the one-day workout card

- `propose_day_workout` *new*: a session of today or later in the same Monday-to-Sunday week (the
  weekly sync scales the template's values per week; a copy keeps them, `copyProgramForDay`), and
  a step tree checked with `parseWorkout`. Apply runs `applySessionOp` with `day_steps` and the
  limits, through `applyCoachChange`. The session takes a name built from the steps.
- Guards, checked before the card and again at Apply. A failed guard goes back to the model as an
  error, never to the owner as a card:
  - Every power, HR and pace target (main, HR cap, outdoor, ramp) on a threshold anchor with a
    stored value. Fixed watts or bpm are refused. Cadence and RPE stay absolute.
  - Not harder: load alone cannot tell. `plannedLoad` gives an HR-only step the default
    intensity 0.8, so a 65 min HR zone 2 run and a 65 min ride at 80% FTP both give load 69.3.
    Compare zones instead: no work step in a zone above the highest work zone of the reference
    (power zone by % FTP, HR zone, pace zone), and no more time in that top zone. Every work step
    needs a power, pace or HR target: RPE-only, `free` and untargeted work steps are refused.
  - The reference is the stricter of the template program and what the day runs now, so swaps
    cannot stack and a readiness swap is not undone. Time at most the template's plus 10%.
    Swim, bike and run only. Refused when the reference has no planned time.
  - The same check runs on `propose_change` with a `programId`.
  - Refused: a workout in progress (as `readinessSwapFor` does), a session that is already done
    by any match, Garmin included (`sessionCompliance` state), a past day, a brick leg, and a
    rotation cycle (its sessions have no row and no date; say so on the card). A stored `key`
    priority is cleared, as the readiness swap does.
  - Refused step fields: `test` (it would turn the day into a threshold test), `free`, `belt`
    and `incline`. Step notes show on the card.
  - The threshold values the card used are stored on the proposal; Apply refuses when they
    changed since.
  - One turn may change at most one session per date, so "skip the run" plus "move the hard ride
    to today" cannot pass card by card.
  - Card numbers from `resolveTarget` for every target, not from the model's text.
  - A ride check *new*: steady work steps of 10 min or more, indoor, last 3 rides in 42 days,
    against the planned power at the same HR; a gap over 10% gives a warning (D1).
- The weekly sync counts a done one-day program as done. For endurance users on weekday cycles
  the dated path is the one that runs (`datedAdaptationSignals` in
  `src/lib/periodization-sync.ts`); the older path counts only workouts of the slot programs
  (`src/lib/periodization-sync.ts:189`). Test the dated path.
- The prompt: the day card before a session, `propose_swap` after one.

As built (#326):

- The guards: the pure rules are in `src/lib/utils/day-workout.ts` (`dayWorkoutFieldProblems`,
  `workoutProfile`, `notHarderProblems`, `rideCheck`, the card lines), the reads in
  `src/lib/coach/day-workout.ts` (`dayWorkoutCard` for the card, `programChangeProblems` for
  `propose_change`, `chatChangeRefusal` to check again at Apply). The card parts are in
  `src/components/features/ChatCardLines.tsx`.
- Not harder counts every step but rest as work, whatever its type, so hard minutes cannot hide in
  a recovery or cool-down step. A rest step with a target above zone 1 is refused. A warm-up or
  cool-down with no target still passes, as in stored programs.
- `propose_change` scope: the check runs only when the day is a swim, bike or run day and the
  user has endurance on. A strength day, or a user with endurance off, swaps as before.
- Time: the card is checked against both references, the template and what the day runs now,
  and may be at most each one's time plus `DAY_TIME_SLACK` (10%). The card's time line names
  both when they differ.
- Zone rounding: a zone target now runs in whole watts or bpm up to one below the next zone's
  first value, as `runHrZoneOf` counts it, so zones touch (run LTHR 170: Z1 up to 144, Z2 from
  145). This holds for power, bike HR and run HR, and for the heart rate bands the bike screens
  derive for outdoor rides (`outdoorTarget` in `src/lib/utils/bike-outdoor.ts`), so every zone top
  in the app moved up by one and the session check shows the same numbers as the card.
- The ride check leaves out ramps by the step check's `ramp` flag.
- "Undone": an undo writes its revisions with the change set id `undo:<set id>`. Changes shows
  that set as Undone with no Undo, and an undone set is closed: the assistant's next write starts
  a new set, even inside the 30 minute window.
- The session page shows each step's HR cap, outdoor target, cadence and note (`stepExtras` in
  `src/lib/utils/workout-steps.ts`, shared with the card).

### 4b. MCP `day_steps` and the threshold card

- MCP `manage_planned_session` gets `day_steps` with the guards of 4a, and the app rules doc
  (`docs/mcp/app-rules.md`) says so: today it says no tool makes a one-day copy.
- The FTP or LTHR card (D5).

As built (#327):

- `day_steps` (`src/lib/mcp/tools/planned-sessions.ts`) runs `dayWorkoutCard` of 4a and gives
  its error and problems as the refusal, then writes through `applySessionOp` as `change` does,
  with `expectedVersion`. The answer carries the day's steps and data lines. MCP `change` keeps
  no same-intent check (D3).
- The chat tool `propose_threshold` covers FTP, bike threshold HR and run threshold HR. The value
  must rest on 1 to 5 rides, runs or tests of the last 90 days: Garmin activities or done
  sessions of the user, of the value's sport, each with a power number (FTP) or a heart rate
  (LTHR). The card does not check that the value follows from them; it shows their numbers.
  The reads are in `thresholdCard` (`src/lib/coach/threshold-card.ts`), the lines in
  `thresholdCardLines` (`src/lib/utils/threshold-card.ts`).
- The program count is the listed programs whose steps use the value; hidden day copies are
  not counted. The Garmin line shows only when the sync would still update the value (the current
  value is Garmin's, or there is none). The current value reads "Before", so it stays true after
  Apply.
- Apply (`applyThresholdCard`) adds a `coach` row through `addThreshold` as the assistant
  writer, so it is a revision that Undo in Changes removes. The check that the current value is
  still the one the card showed runs inside that write, under the threshold lock, and a change
  (a typed value, a Garmin sync of the same day, a first value) refuses the card. So does a value
  dated after today that stays current, since the new row would not count. Apply closes an open
  MCP proposal of the same kind (`declined`), so a later Accept cannot write over the card. A
  value equal to the current one is refused when the card is made.
- MCP `day_steps` runs the training limits and takes the override as `change` does.
- Changes shows a threshold write as "FTP 190 → 203 W · coach · 11 Dec" (`thresholdChangeLine`
  in `src/lib/utils/plan-revisions.ts`, for the chat and MCP alike); the snapshot keeps the value
  it replaced. An Undo in Changes does not put the value in Recently deleted on Training numbers.
  A refused chat card keeps the coach's reason. The Changes intro names training numbers.
- `keepUnits` (`src/lib/utils/no-break.ts`) also keeps HR and NP with the number after them, and
  the chat card title, reason and scope, and the reason, change lines and limit lines in
  Changes, now run through it.

### 5. Strength correction card

- `propose_strength_fix` *new* for one exercise in one program: the working weight, the target
  reps or rep range, the RIR cap, the rest, add or remove the last working set, or the
  progression settings. A patch: every other field and every id stay. MCP gets the same patch
  as a new operation and keeps its replace, so connected clients do not break.
- A lower working weight stamps `progressionConfigAt`, or the engine proposes the old weight
  again ("retry"). Rep changes do not stamp (SI-9a). The stamp was read as a UTC date and a
  session was held inert only when its date was before it, so a correction made on the day of
  the heavy session, or just after midnight in the owner's time zone, was undone by "retry".
  Compare with the session's time instead, and test the same day and the hour after midnight.
- A restore never writes the stamp back (`EXERCISE_KEPT` in `src/lib/utils/plan-revisions.ts`),
  so the card says that Undo keeps the engine's start date.
- The card shows the engine's own next step and the data behind the change (logged sets and RIR,
  an active injury, a break); refused when the engine already moves the same way.
- Weights snap with `loadableStepKg` (`src/lib/utils/progression.ts`; dumbbell, kettlebell and
  machine steps differ from the barbell plates) or `nearestRung` for a weight stack
  (`src/lib/utils/weight-stacks.ts`).
- Warm-ups are not rebuilt: `warmupRamp` (`src/lib/utils/plates.ts`) gives 3 or 4 rows by
  weight, and set numbers include the warm-ups, so a rebuild would shift the history the engine
  matches by set number. Change the weights of the existing warm-up rows in place (same count
  and ids), barbell only.
- "Add or remove the last set" reuses the open-session renumbering of the MCP set write.
- A hotel gym or travel is a skip, not a correction: a correction changes every session.
- Refused: an exercise swap, adding or removing an exercise, reordering, a set type change,
  replacing the set list, "apply to plan".
- Update the field ownership table in `docs/mcp/app-rules.md`.

As built (#325):

- The card changes one exercise in one program: the working weight (snapped with
  `loadableStepKg` or the stack's `nearestRung`), the target reps or rep range, the RIR cap, the
  rest, one working set more (a copy of the last) or one fewer (soft deleted), and the progression
  settings. Barbell warm-ups are scaled in place; other equipment keeps them. The pure rules are
  in `src/lib/utils/strength-fix.ts` (`planStrengthFix`), the reads and the write in
  `src/lib/strength-fix.ts` (`strengthFixProposal`, `writeStrengthFix`). The card uses the shared
  card lines of 4a: the changes are its steps, and the warning box says what Undo keeps.
- Refused: an exercise swap, adding, removing or reordering exercises, a set type change,
  replacing the set list, "apply to plan", a one-day copy of a dated session, working sets with
  different weights (a pyramid or a top set), a value that is already so, more than 10 sets,
  removing the only working set, "double" without a rep range, and a change the engine already
  makes.
- "The engine already makes it" reads both directions from the plan weight
  (`engineAlreadyDoes`). `ENGINE_REFUSAL` is "direction": refused when the engine's next weight
  moves away from the plan the same way as the fix. Owner choice 1 is still open: "as-far"
  refuses only when the engine goes at least as far as the fix, a one-line switch. The chat card
  checks it when it is made and again at Apply, inside the write (`guard: true`);
  `chatChangeRefusal` hands strength cards to that check.
- The stamp is compared with the time a session started (`startedBefore` in
  `src/lib/utils/progression.ts`), for every config stamp, not only the coach's. A session
  started before the change is inert, also one earlier that day and one still running: a fix at
  17:30 during a 17:00 to 18:00 session at 80 kg holds that session inert, so the next session
  at 70 kg is not followed by a retry at 80 kg. After the deploy, a slot whose settings changed on
  a training day can show one dot fewer.
- MCP `edit_program_exercise` has `operation: "patch"` with the same patch and refusals, and no
  engine check; `replace` stays.

As built, program edit card (coach chat program edits, 2026-12-14):

- The strength card's structural refusals now go to a second card. Its refusal text names
  `propose_program_edit` for an exercise swap, adding, removing or reordering exercises, a set
  type change and a new set list; "apply to plan" stays refused in both.
- `propose_program_edit` takes one edit of a listed program: add (with a place), update (an
  exercise swap, a full set list, progression settings, a note), remove, reorder, or rename.
  `find_exercises` gives the model the exercise id. The input has no step fields, no step tree
  or test, no `progressionMode`, no `progressionApplyToPlan` and no limit override; a key it does
  not know is refused by name. A set list or a swap on a swim, bike or run slot or exercise is
  refused (D4); remove and reorder of any slot are allowed.
- The card is checked with a dry run of `writeProgramExercise`
  (`src/lib/program-exercise-write.ts`) with the engine guard, the open workout refusal, the
  training limits with no override and the version the coach read; a rename checks the version.
  The card is built by `programEditCard` (`src/lib/utils/program-edit-lines.ts`) from the program
  before and after. The tool's answer has the card's lines only, never a note's text.
- The proposal stores the input; Apply runs the same edit as the coach chat
  (`writeProgramEdit` in `src/lib/coach/program-edit.ts`), so it is one revision and Undo in
  Changes restores it. A rename goes through `renameProgram`, the write of MCP `update_program`.
- One strength or program card per program in one answer, both ways.

## 6. The cards

Every card keeps the look of today's chat cards (`ProposalCard` in
`src/components/features/CoachChatClient.tsx`: caption, title, detail, reason, No and Apply,
"Undo in Changes" after Apply). New lines:

- **Scope line** under the title: "This day only. The program and other days stay." or
  "<program>, every session: <next date> and N more."
- **Steps** of a day card, one line each, with watts, bpm and rpm from the code.
- **Data lines**: which thresholds were used and their date; the reference's time against the
  card's; for strength, the engine's own next step, the recent logged sets and the reason.
- **Warning box** for a conflict in the data (D1), and for strength what Undo keeps.

The plan page shows the before and after mock-ups.

## 7. Safety tests

Every test must pass before its package merges.

| Package | Test |
|---|---|
| 1 | Alternating rides and other sports give one stable max HR and run LTHR; an old run does not beat a fresh value; an old activity of any sport does not beat a fresh ride; a swim never counts (built, passing). |
| 1b | A session cannot be given another session's day copy. Restoring one revision of a swapped session leaves no session on a deleted program. |
| 2 | A ride a few watts over, a ramp, a free spin and a test give no report; a real pattern gives one report, once; the after-workout coach input holds it. |
| 3 | No new chat read returns `notes` or `note`. |
| 4a | Every live row of the template program and of all other sessions is the same after Apply. Against an HR zone 2 run: a ride at 80% FTP, HR zone 4, RPE only, a free spin, intervals, or 90 min for 65 min is refused. A second swap is checked against the stricter reference; a readiness-swapped day cannot be made hard again. Refused with a workout in progress, on a brick leg, on a done session (Garmin match), on a rotation cycle, in a later week. A key priority is cleared. Fixed watts, an anchor with no stored value, or an HR cap with no LTHR is refused. A card whose thresholds changed is refused at Apply. A done one-day ride counts for adherence (dated path) and matches its Garmin activity. A card that breaks a limit shows "Could not apply" and writes nothing. Undo in Changes gives the live rows from before. |
| 4b | MCP `day_steps` refuses what 4a refuses. |
| 5 | A weight fix changes only `weight_kg` of the working sets and the warm-up rows; every other column and id stays. 80 kg, fix to 70 kg, log 70 × 5: the next suggestion holds 70 kg, not a retry at 80 kg; after a second clear, 72.5 kg. The same when the fix is made on the day of the heavy session, just after midnight, and during the heavy workout. Undo gives the plan rows from before. |

## 8. Review log

**Independent review of v2** (an agent with the owner's goals and the code, not the reasoning).
Blockers: "not harder" was yes or no from 90% FTP, swaps could stack, and time could be missing;
the strength stamp went against SI-9a, Undo was not exact, and a test expected a raise after one
clear; the new reads would send notes to Anthropic. Major: the existing `propose_change` had no
guard; the ride check only warned and had no spec; `day_steps` missed the open-workout, key and
brick guards; a single restore could point at a deleted program; the weekly sync counted a swap
as not done; the threshold fix missed bike LTHR and was wrong to take max HR from rides; a turn
has only 5 model rounds. All answered in sections 5 and 7.

**Red-team battle test of v4** (real scenarios played through the code, pure functions run).
Blockers: load cannot tell an easy run from a tempo ride (section 5, 4a); a strength fix on the
day of the heavy session is undone by "retry" (section 5, 5). Major: comparing only with the
template undoes a readiness swap; a session done on Garmin could be swapped; `test`, `belt`,
`incline` and notes were outside the guards; rotation cycles; later weeks keep this week's
lengths; rebuilding warm-ups shifts set numbers and plates are wrong for dumbbells and machines;
the off-plan reporter missed Garmin-only rides, used a 3 W margin and could repeat itself; a
session can run another session's day copy (package 1b); in package 1 an old run beat fresh
values and swims could still flip it (fixed). Minor: a coach FTP stops Garmin updates; card
watts can go stale; model-written names are an injection path; one turn as a whole; the dated
adherence path; `note` versus `notes`; swim load uses another exponent. All answered.

Held up in the battle test: two devices (`expectedVersion`), the day boundary at midnight, the
endurance gates per user, the demo user, shared programs (copies), export and deletion, purge,
stale bundles, and upward or repeated strength fixes.

## 9. For the owner, outside the code

The steps for the owner outside the code are on the private plan page.

## 10. Not in scope

- Program-wide edits to bike and run steps in the chat (D4).
- A new extra session on a free day (D7).
- The same-intent check on MCP `change` (D3).
