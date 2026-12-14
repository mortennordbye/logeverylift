/**
 * The coach chat's tools (docs/plans/coach-chat-and-swap.md, B2, step 4).
 * Server-only. The read tools call the functions the MCP tools use
 * (src/lib/coach/reads.ts). The propose tools write nothing: each checks its
 * change against the user's own data, reads the version a write must quote,
 * and stores the change on the turn. The user applies it with a tap.
 */

import type Anthropic from "@anthropic-ai/sdk";
import { db } from "@/db";
import { plannedSessions, programs } from "@/db/schema";
import { getAthleteProfile, listInjuries, listThresholds } from "@/lib/athlete-profile";
import { listCoachMemory } from "@/lib/coach-memory";
import { dayWorkoutCard, programChangeProblems } from "@/lib/coach/day-workout";
import { thresholdCard } from "@/lib/coach/threshold-card";
import { activeCycle } from "@/lib/coach/facts";
import { PROGRAM_EDIT_REFUSES, programEditProposal, programEditSchema } from "@/lib/coach/program-edit";
import { complianceSummary, exerciseHistory, garminActivityDetail, garminActivityList, plannedSessionsDetail, programDetail, searchExercises, trainingCycleDetail } from "@/lib/coach/reads";
import { refusalText } from "@/lib/coach/apply";
import { enduranceEnabledFor } from "@/lib/endurance";
import { garminAllowedFor } from "@/lib/garmin/access";
import { garminToday, getOverviewData } from "@/lib/garmin/queries";
import { livePlannedSessions, livePrograms } from "@/lib/plan-live";
import { PlanConflictError } from "@/lib/plan-revisions";
import { SlotNotFoundError } from "@/lib/program-exercise-write";
import { programWorkouts } from "@/lib/program-workouts";
import { readinessSwapFor } from "@/lib/readiness-swap";
import { strengthFixProposal } from "@/lib/strength-fix";
import { plannedSessionCheck } from "@/lib/session-check";
import { getTrainingLoad } from "@/lib/training-load";
import { getUserSettings } from "@/lib/user-settings";
import { missedReasonText } from "@/lib/utils/checkin";
import { COACH_MEMORY_KINDS_OUT, MAX_CHANGES, REASON_MAX, coachChangeSchema } from "@/lib/utils/coach";
import { chatProposalTitle, type ChatCardLines, type ChatChange, type ChatProposal } from "@/lib/utils/coach-chat";
import {
  MAX_BACKOFF_AFTER,
  MAX_BACKOFF_PCT,
  MAX_REQUIRED_HITS,
  MIN_BACKOFF_AFTER,
  MIN_BACKOFF_PCT,
  MIN_REQUIRED_HITS,
  PROGRESSION_ADVANCES,
  PROGRESSION_READINESSES,
  PROGRESSION_REGRESSES,
  PROGRESSION_SCOPES,
} from "@/lib/utils/progression";
import { STRENGTH_ADVANCES, STRENGTH_REST_MAX, strengthPatchSchema } from "@/lib/utils/strength-fix";
import {
  chatExerciseHistory,
  chatGarminActivity,
  chatProgram,
  chatReadiness,
  chatSessionCheck,
  chatThresholds,
  garminStatusParts,
  thresholdLines,
  trainingLoadOut,
  workoutAnchorKinds,
  workoutLines,
} from "@/lib/utils/coach-reads";
import { SET_VOLUME_MAX, SET_VOLUME_MIN } from "@/lib/utils/cycle-volume";
import { addDaysStr } from "@/lib/utils/planned-sessions";
import { THRESHOLD_CARD_KINDS, THRESHOLD_EVIDENCE_DAYS, THRESHOLD_EVIDENCE_MAX } from "@/lib/utils/threshold-card";
import { currentThresholds, thresholdWarnings } from "@/lib/utils/thresholds";
import type { ThresholdValues } from "@/lib/utils/workout-steps";
import { and, eq, isNull, or } from "drizzle-orm";
import { z } from "zod";

/** The most days one get_sessions call reads. */
export const CHAT_SESSION_DAYS_MAX = 31;
/** The most days one get_training_load call reads: every sport per day fits the result limit. */
export const CHAT_LOAD_DAYS_MAX = 28;
/** The most sessions one get_exercise_history call reads. */
export const CHAT_HISTORY_SESSIONS_MAX = 10;
/** The most exercises one find_exercises call returns. */
export const CHAT_EXERCISES_MAX = 20;

const day = { type: "string", description: "YYYY-MM-DD" } as const;
const reason = { type: "string", description: "Why, in two or three short sentences: the data, the rule, what the athlete should do." } as const;
const sessionId = { type: "integer", description: "The session id from get_sessions." } as const;

export const CHAT_TOOLS: Anthropic.Tool[] = [
  {
    name: "get_sessions",
    description: `The athlete's planned sessions from one day to another (at most ${CHAT_SESSION_DAYS_MAX} days): id, version, date, name, sport, priority, state (planned, done, missed, unconfirmed, illness, sick, skipped), band, planned and done time and distance, missedReason, load, suggestedMoveTo, readinessSwap and heavy-legs notes.`,
    input_schema: { type: "object", properties: { from: day, to: day }, required: ["from", "to"] },
  },
  {
    name: "get_compliance",
    description: "Planned versus done per week over the last weeks (1-12), with the bands and the counts per sport.",
    input_schema: { type: "object", properties: { weeks: { type: "integer", minimum: 1, maximum: 12 } } },
  },
  {
    name: "get_cycle",
    description: "The active training cycle: name, week, goal, this week's volume percent, its race, its slots and the limit warnings of this week.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "get_garmin_activities",
    description: "The athlete's recent Garmin activities, newest first: id, date, sport, name, minutes, km, load, mean heart rate and cadence.",
    input_schema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 30 } } },
  },
  {
    name: "get_garmin_activity",
    description: "One Garmin activity by id: verdict, load, time per intensity band, decoupling, best power and speed efforts, and per lap the time, distance, heart rate, power and cadence.",
    input_schema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
  },
  {
    name: "get_thresholds",
    description:
      "The athlete's current thresholds (FTP, bike and run LTHR, max HR, run threshold pace, swim CSS, cadences): value, unit, date, source (manual, test, garmin, coach), age in weeks and a stale flag. The only source of threshold values.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "get_program",
    description:
      "One program by programId, or the program a session runs by sessionId: its version, each strength exercise's sets (reps, weight, RIR, rest) and progression settings, and each swim, bike or run workout's steps with every target in watts, bpm or pace from the current thresholds, its minutes and planned load, and the thresholds used.",
    input_schema: { type: "object", properties: { programId: { type: "integer" }, sessionId } },
  },
  {
    name: "get_session_check",
    description: "The step check of a done bike or run session: per metric (power, heart rate, cadence, pace, time) in, over or under the plan over the work steps, and each step's numbers against its target.",
    input_schema: { type: "object", properties: { sessionId }, required: ["sessionId"] },
  },
  {
    name: "get_training_load",
    description: `Training load, fitness (ctl), fatigue (atl) and form (tsb) per day and sport for the last 7-${CHAT_LOAD_DAYS_MAX} days, the 7-day fitness ramp with its band, and the sessions with no load. Inference.`,
    input_schema: { type: "object", properties: { days: { type: "integer", minimum: 7, maximum: CHAT_LOAD_DAYS_MAX } } },
  },
  {
    name: "get_readiness",
    description: "Today's Garmin readiness score with its contributors, sleep, HRV, resting HR and body battery against the athlete's normal, today's form, and the readiness swap when one is suggested.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "get_exercise_history",
    description: "The athlete's logged sessions of one strength exercise, newest first, with every set (reps, weight, RIR, RPE, failed). Matches part of the name; several matches return the candidates.",
    input_schema: { type: "object", properties: { exercise: { type: "string", maxLength: 100 }, sessions: { type: "integer", minimum: 1, maximum: CHAT_HISTORY_SESSIONS_MAX } }, required: ["exercise"] },
  },
  {
    name: "find_exercises",
    description:
      "Find exercises in the library, the built-in ones and the athlete's own: matches part of the name. Returns id, name, category, sport (swim, bike or run), whether it is held for time, equipment and muscle group. Use the id as exerciseId in propose_program_edit.",
    input_schema: { type: "object", properties: { query: { type: "string", maxLength: 100 }, limit: { type: "integer", minimum: 1, maximum: CHAT_EXERCISES_MAX } }, required: ["query"] },
  },
  {
    name: "get_memory",
    description: "Coach memory: preferences, life limits, observations and decisions from earlier conversations.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "get_athlete",
    description: "The athlete profile (level, available days, hours a week, long day, strength goal) and the current injuries.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "propose_move",
    description: "Propose to move one session to another day (today or later). The athlete sees a card and taps Apply.",
    input_schema: { type: "object", properties: { sessionId, date: day, position: { type: "integer", minimum: 1, maximum: 3 }, reason }, required: ["sessionId", "date", "reason"] },
  },
  {
    name: "propose_skip",
    description: "Propose to skip one coming session.",
    input_schema: { type: "object", properties: { sessionId, reason }, required: ["sessionId", "reason"] },
  },
  {
    name: "propose_change",
    description: "Propose to change one session: another program (programId), a new label, or new notes. With a programId the answer also gives that program's steps with their targets and the thresholds they use.",
    input_schema: {
      type: "object",
      properties: { sessionId, programId: { type: "integer" }, label: { type: "string", maxLength: 100 }, notes: { type: "string", maxLength: 500 }, reason },
      required: ["sessionId", "reason"],
    },
  },
  {
    name: "propose_volume",
    description: `Propose this week's endurance volume as a percent of the plan (${SET_VOLUME_MIN}-${SET_VOLUME_MAX}). Lasts one week.`,
    input_schema: { type: "object", properties: { pct: { type: "integer", minimum: SET_VOLUME_MIN, maximum: SET_VOLUME_MAX }, reason }, required: ["pct", "reason"] },
  },
  {
    name: "propose_memory",
    description: "Propose a coach memory entry: a fact worth keeping for later conversations.",
    input_schema: {
      type: "object",
      properties: { memoryKind: { type: "string", enum: [...COACH_MEMORY_KINDS_OUT] }, text: { type: "string", maxLength: 500 }, reason },
      required: ["memoryKind", "text", "reason"],
    },
  },
  {
    name: "propose_strength_fix",
    description:
      "Propose a correction to one strength exercise in one program, when the progression engine's prescription is clearly wrong for the athlete: pain or an injury, a break, logged sets far from the plan. It reaches every coming session of the program. Give programExerciseId from get_program and in patch only what changes: weightKg (the working weight of every working set; it snaps to what the equipment loads, and barbell warm-ups follow), targetReps, or repRangeMin with repRangeMax, targetRir, restSeconds, lastSet ('add' copies the last working set, 'remove' drops it), or progression. Everything else stays. The answer has the card's lines, the engine's own next step and the logged sets. Refused when the engine already moves the same way. For an exercise swap, adding, removing or reordering exercises, a set's type or a new set list, use propose_program_edit. Never for one day only such as a hotel gym: skip that session instead.",
    input_schema: {
      type: "object",
      properties: {
        programExerciseId: { type: "integer", description: "The exercise's programExerciseId from get_program." },
        patch: {
          type: "object",
          properties: {
            weightKg: { type: "number", minimum: 0, maximum: 999 },
            targetReps: { type: "integer", minimum: 1, maximum: 100 },
            repRangeMin: { type: ["integer", "null"], minimum: 1, maximum: 100 },
            repRangeMax: { type: ["integer", "null"], minimum: 1, maximum: 100 },
            targetRir: { type: ["integer", "null"], minimum: 0, maximum: 5 },
            restSeconds: { type: "integer", minimum: 0, maximum: STRENGTH_REST_MAX },
            lastSet: { type: "string", enum: ["add", "remove"] },
            progression: {
              type: "object",
              properties: {
                advance: { type: "string", enum: [...STRENGTH_ADVANCES] },
                scope: { type: "string", enum: [...PROGRESSION_SCOPES] },
                requiredHits: { type: "integer", minimum: MIN_REQUIRED_HITS, maximum: MAX_REQUIRED_HITS },
                regress: { type: "string", enum: [...PROGRESSION_REGRESSES] },
                backoffPct: { type: "integer", minimum: MIN_BACKOFF_PCT, maximum: MAX_BACKOFF_PCT },
                backoffAfter: { type: "integer", minimum: MIN_BACKOFF_AFTER, maximum: MAX_BACKOFF_AFTER },
                readiness: { type: "string", enum: [...PROGRESSION_READINESSES] },
                incrementKg: { type: ["number", "null"], minimum: 0, maximum: 99.99 },
              },
            },
          },
        },
        reason,
      },
      required: ["programExerciseId", "patch", "reason"],
    },
  },
  {
    name: "propose_program_edit",
    description:
      "Propose one structural change to a strength program, for every coming session of it: swap an exercise for another (update with exerciseId), add one (at orderIndex from 0, else at the end), remove one, reorder them (order: every programExerciseId of the program once, in the new order), a new set list for one exercise (a pyramid, top and back-off sets, warm-ups, more or fewer sets, timed or distance sets), its progression settings or note, or rename the program. Read get_program first: give programId and expectedVersion (its version), and programExerciseId for update and remove; find_exercises gives exerciseId. sets is the exercise's full new set list: each set needs setNumber and restSeconds, with targetReps or repRangeMin and repRangeMax, weightKg, targetRir, setType (working or warmup), durationSeconds or distanceMeters; a set left out is removed. Never for a weight, reps, RIR or rest correction of the sets an exercise has: use propose_strength_fix, which restarts the engine's window. Never for swim, bike or run steps. Training limits apply. The logged history stays with each exercise. The answer has the card's lines.",
    input_schema: {
      type: "object",
      properties: {
        programId: { type: "integer" },
        expectedVersion: { type: "integer", description: "The program's version from get_program." },
        edit: {
          type: "object",
          description:
            "operation: add {exerciseId, orderIndex?, sets?, notes?, progression fields}, update {programExerciseId, exerciseId?, sets?, notes?, progression fields}, remove {programExerciseId}, reorder {order}, rename {name}. Progression fields: progressionAdvance, progressionScope, progressionRequiredHits, progressionRegress, progressionBackoffPct, progressionBackoffAfter, progressionReadiness, overloadIncrementKg, overloadIncrementReps.",
          properties: {
            operation: { type: "string", enum: ["add", "update", "remove", "reorder", "rename"] },
            programExerciseId: { type: "integer" },
            exerciseId: { type: "integer" },
            orderIndex: { type: "integer", minimum: 0 },
            order: { type: "array", items: { type: "integer" } },
            name: { type: "string", maxLength: 100 },
            notes: { type: ["string", "null"], maxLength: 1000 },
            sets: {
              type: "array",
              maxItems: 50,
              items: {
                type: "object",
                properties: {
                  setNumber: { type: "integer", minimum: 1 },
                  setType: { type: "string", enum: ["working", "warmup"] },
                  targetReps: { type: ["integer", "null"], minimum: 1 },
                  repRangeMin: { type: ["integer", "null"], minimum: 1 },
                  repRangeMax: { type: ["integer", "null"], minimum: 1 },
                  targetRir: { type: ["integer", "null"], minimum: 0, maximum: 5 },
                  weightKg: { type: ["number", "null"], minimum: 0 },
                  restSeconds: { type: "integer", minimum: 0 },
                  durationSeconds: { type: ["integer", "null"], minimum: 1 },
                  distanceMeters: { type: ["integer", "null"], minimum: 1 },
                },
                required: ["setNumber"],
              },
            },
            progressionAdvance: { type: "string", enum: [...PROGRESSION_ADVANCES] },
            progressionScope: { type: "string", enum: [...PROGRESSION_SCOPES] },
            progressionRequiredHits: { type: ["integer", "null"], minimum: MIN_REQUIRED_HITS, maximum: MAX_REQUIRED_HITS },
            progressionRegress: { type: "string", enum: [...PROGRESSION_REGRESSES] },
            progressionBackoffPct: { type: "integer", minimum: MIN_BACKOFF_PCT, maximum: MAX_BACKOFF_PCT },
            progressionBackoffAfter: { type: "integer", minimum: MIN_BACKOFF_AFTER, maximum: MAX_BACKOFF_AFTER },
            progressionReadiness: { type: "string", enum: [...PROGRESSION_READINESSES] },
            overloadIncrementKg: { type: ["number", "null"], minimum: 0, maximum: 99.99 },
            overloadIncrementReps: { type: "integer", minimum: 0, maximum: 100 },
          },
          required: ["operation"],
        },
        reason,
      },
      required: ["programId", "expectedVersion", "edit", "reason"],
    },
  },
  {
    name: "propose_swap",
    description:
      "Propose to record a planned session of today or earlier as swapped for another sport, such as a run done in place of a ride. It counts as missed with the reason, so the week stays honest. did: what the athlete did instead, short, such as 'Run 58 min'.",
    input_schema: { type: "object", properties: { sessionId, did: { type: "string", maxLength: 120 }, reason }, required: ["sessionId", "did", "reason"] },
  },
  // The one-day workout card (docs/plans/coach-gaps.md, 4a).
  {
    name: "propose_day_workout",
    description:
      "Propose a new swim, bike or run workout for one planned session of today or later this week (to Sunday), for that day only: the program and other days stay. Use it before the session, such as a ride in place of a run. It may not be harder or longer than the plan: no step in a zone above the plan's hardest, no more work time in that zone, no intervals on an easy day, at most 10% more time. Every step but rest needs a power, pace or heart rate target on a threshold anchor that get_thresholds shows as set; cadence and RPE may be added. No fixed watts or bpm, no free spin, no test, no treadmill belt or incline. The server names the workout and gives the card's numbers. A refusal lists the problems: fix them and call again.",
    input_schema: {
      type: "object",
      properties: {
        sessionId,
        workout: {
          type: "object",
          description:
            "sport and steps. A step: type (warmup, work, recovery, cooldown, rest), end ({type: time, seconds} or {type: distance, meters}), target ({metric: power, hr or pace; anchor: ftp, lthr, max_hr, threshold_pace or css; low and high in % of the anchor, or zone 1-5 for power on ftp and hr on lthr}), optional target2 (a cap on another metric, such as hr on lthr), optional cadence {low, high}, optional note. A repeat: {type: repeat, count, steps}.",
          properties: { sport: { type: "string", enum: ["swim", "bike", "run"] }, steps: { type: "array", items: { type: "object" } }, poolLengthM: { type: "number" } },
          required: ["sport", "steps"],
        },
        reason,
      },
      required: ["sessionId", "workout", "reason"],
    },
  },
  // The threshold card (docs/plans/coach-gaps.md, 4b, D5).
  {
    name: "propose_threshold",
    description: `Propose a new FTP or threshold heart rate (bike or run) with source coach, when the athlete asks or agrees and their rides, runs or tests show the stored value is off. It changes the targets of every program that uses the value, and Garmin then stops updating it. Give the value in whole watts or bpm, and 1 to ${THRESHOLD_EVIDENCE_MAX} rides, runs or tests of the last ${THRESHOLD_EVIDENCE_DAYS} days it comes from, of the value's sport: activityIds from get_garmin_activities, sessionIds of done sessions from get_sessions. The server reads their numbers for the card. Refused when the value is the same as the stored one.`,
    input_schema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: [...THRESHOLD_CARD_KINDS] },
        value: { type: "number", description: "Watts for ftp, bpm for lthr_bike and lthr_run." },
        activityIds: { type: "array", items: { type: "integer" }, maxItems: THRESHOLD_EVIDENCE_MAX },
        sessionIds: { type: "array", items: { type: "integer" }, maxItems: THRESHOLD_EVIDENCE_MAX },
        reason,
      },
      required: ["kind", "value", "reason"],
    },
  },
];

/**
 * What a tool call needs: the caller, today, and the turn's proposals so far.
 * `dates` holds the days the turn's cards change, one card per day
 * (docs/plans/coach-gaps.md, 4a).
 */
export type ToolContext = { userId: string; today: string; proposals: ChatProposal[]; dates?: Set<string> };

const text = (max: number) => z.string().trim().min(1).max(max);
const ids = z.number().int().positive();
const inputs = {
  get_sessions: z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
  get_compliance: z.object({ weeks: z.number().int().min(1).max(12).optional() }),
  get_garmin_activities: z.object({ limit: z.number().int().min(1).max(30).optional() }),
  get_garmin_activity: z.object({ id: ids }),
  get_program: z.object({ programId: ids.optional(), sessionId: ids.optional() }),
  get_session_check: z.object({ sessionId: ids }),
  get_training_load: z.object({ days: z.number().int().min(7).max(CHAT_LOAD_DAYS_MAX).optional() }),
  get_exercise_history: z.object({ exercise: text(100), sessions: z.number().int().min(1).max(CHAT_HISTORY_SESSIONS_MAX).optional() }),
  propose_move: z.object({ sessionId: ids, date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), position: z.number().int().min(1).max(3).optional(), reason: text(REASON_MAX) }),
  propose_skip: z.object({ sessionId: ids, reason: text(REASON_MAX) }),
  propose_change: z.object({ sessionId: ids, programId: ids.optional(), label: text(100).optional(), notes: text(500).optional(), reason: text(REASON_MAX) }),
  propose_volume: z.object({ pct: z.number().int().min(SET_VOLUME_MIN).max(SET_VOLUME_MAX), reason: text(REASON_MAX) }),
  propose_memory: z.object({ memoryKind: z.enum(COACH_MEMORY_KINDS_OUT), text: text(500), reason: text(REASON_MAX) }),
  propose_swap: z.object({ sessionId: ids, did: text(120), reason: text(REASON_MAX) }),
  // The workout is checked by parseWorkout and the day card's guards.
  propose_day_workout: z.object({ sessionId: ids, workout: z.unknown(), reason: text(REASON_MAX) }),
  propose_strength_fix: z.object({ programExerciseId: ids, patch: strengthPatchSchema, reason: text(REASON_MAX) }).strict(),
  find_exercises: z.object({ query: text(100), limit: z.number().int().min(1).max(CHAT_EXERCISES_MAX).optional() }),
  propose_program_edit: z.object({ programId: ids, expectedVersion: z.number().int().nonnegative(), edit: programEditSchema, reason: text(REASON_MAX) }).strict(),
  propose_threshold: z.object({
    kind: z.enum(THRESHOLD_CARD_KINDS),
    value: z.number().finite(),
    activityIds: z.array(ids).max(THRESHOLD_EVIDENCE_MAX).optional(),
    sessionIds: z.array(ids).max(THRESHOLD_EVIDENCE_MAX).optional(),
    reason: text(REASON_MAX),
  }),
};

/** What the strength card never does, said when the model sends a field for it. */
const STRENGTH_FIX_REFUSES =
  "The strength card changes only the working weight, reps or rep range, RIR cap, rest, the last working set and the progression settings of one exercise. To swap, add, remove or reorder exercises, change a set's type or replace the set list, use propose_program_edit. Apply to plan is never set from the chat.";

/**
 * Each card carries its program's version, and Apply on one changes it: a
 * second strength or program card on the same program could never apply.
 */
function programCardTaken(ctx: ToolContext, programId: number): string | null {
  return ctx.proposals.some((p) => (p.change.kind === "strength_fix" || p.change.kind === "program_edit") && p.change.programId === programId)
    ? "This program already has a card in this answer. Propose the next change after the athlete applies or dismisses it."
    : null;
}

/** A planned session of the user's, with what a card needs. Null when it is not theirs. */
async function ownSession(userId: string, id: number) {
  const [s] = await db
    .select({ id: plannedSessions.id, version: plannedSessions.version, date: plannedSessions.date, label: plannedSessions.label, programId: plannedSessions.programId, programName: programs.name })
    .from(plannedSessions)
    // plan-read: includes deleted programs, only for the session's name.
    .leftJoin(programs, eq(programs.id, plannedSessions.programId))
    .where(and(eq(plannedSessions.id, id), eq(plannedSessions.userId, userId), livePlannedSessions));
  return s ?? null;
}

/** A live program's name, when the session may run it: never another session's one-day copy. */
async function ownProgramName(userId: string, id: number, sessionId: number): Promise<string | null> {
  const [p] = await db
    .select({ name: programs.name })
    .from(programs)
    .where(and(eq(programs.id, id), eq(programs.userId, userId), livePrograms, or(isNull(programs.forPlannedSessionId), eq(programs.forPlannedSessionId, sessionId))));
  return p?.name ?? null;
}

/** The current threshold rows by kind, and their values for resolving targets. */
async function currentThresholdRows(userId: string) {
  const current = currentThresholds(await listThresholds(userId));
  const values = Object.fromEntries(Object.entries(current).map(([k, r]) => [k, r!.value])) as ThresholdValues;
  return { current, values };
}

/** A program of the user's as the chat reads it, with the threshold lines its targets rest on. Null when it is not theirs. */
async function programRead(userId: string, programId: number, today: string) {
  const p = await programDetail(userId, programId);
  if (!p) return null;
  const [{ current, values }, stepped, { units }] = await Promise.all([currentThresholdRows(userId), programWorkouts(db, [p.id]), getUserSettings(userId)]);
  const workouts = new Map((stepped.get(p.id) ?? []).map((w) => [w.programExerciseId, w.workout]));
  const program = chatProgram(p, workouts, values, units);
  const kinds = [...workouts.values()].flatMap(workoutAnchorKinds);
  return { program, workouts, thresholdsUsed: thresholdLines(current, kinds, today, units) };
}

/** Store a checked change as a proposal; the model gets the card's title back. */
async function propose(
  ctx: ToolContext,
  change: ChatChange,
  session: { name: string; date: string | null } | null,
  programName: string | null = null,
  /** Data lines read on the server, so the model needs no extra round for them. */
  data?: Record<string, unknown>,
  /** The card's extra lines (scope, steps, data, warning). */
  lines?: ChatCardLines,
  /** A title built with the change, when the change alone cannot name it (the strength card). */
  title?: string,
) {
  if (ctx.proposals.length >= MAX_CHANGES) return { error: `At most ${MAX_CHANGES} proposals in one answer.` };
  // One card per day in one answer, so "skip the run" and "move the hard ride to today" cannot pass card by card (4a).
  const dates = [session?.date, change.kind === "move_session" ? change.date : null].filter((d): d is string => !!d);
  ctx.dates ??= new Set();
  const taken = dates.find((d) => ctx.dates!.has(d));
  if (taken) return { error: `One answer changes at most one session per day, and ${taken} already has a card in this answer.` };
  for (const d of dates) ctx.dates.add(d);
  const sessions = new Map(session && "sessionId" in change ? [[change.sessionId, session]] : []);
  const progs = new Map(programName && change.kind === "change_session" && change.programId != null ? [[change.programId, programName]] : []);
  const card = title ? { title, detail: null } : chatProposalTitle(change, sessions, progs);
  ctx.proposals.push({ change, ...card, ...(lines && { lines }) });
  return { proposed: card.title, note: "The athlete sees this as a card and decides. Nothing has changed yet.", ...(data && { data }) };
}

/** Run one tool call. Returns what the model gets; never throws for bad input. */
export async function runChatTool(ctx: ToolContext, name: string, input: unknown): Promise<unknown> {
  const { userId, today } = ctx;
  switch (name) {
    case "get_sessions": {
      const a = inputs.get_sessions.safeParse(input);
      if (!a.success || a.data.to < a.data.from || a.data.to > addDaysStr(a.data.from, CHAT_SESSION_DAYS_MAX)) return { error: `from and to as YYYY-MM-DD, at most ${CHAT_SESSION_DAYS_MAX} days` };
      return { today, ...(await plannedSessionsDetail(userId, a.data.from, a.data.to)) };
    }
    case "get_compliance": {
      const a = inputs.get_compliance.safeParse(input ?? {});
      return complianceSummary(userId, a.success ? (a.data.weeks ?? 4) : 4);
    }
    case "get_cycle": {
      const c = await activeCycle(userId, today);
      if (!c) return { cycle: null };
      const d = await trainingCycleDetail(userId, c.id);
      if (!d) return { cycle: null };
      return {
        cycle: { id: c.id, version: c.version, name: c.name, week: c.week, durationWeeks: c.durationWeeks, goal: c.goal, phaseType: c.phaseType, volumePct: c.adaptationPct },
        race: d.race,
        slots: d.slots.map((s) => ({ dayOfWeek: s.dayOfWeek, order: s.orderIndex, label: s.label, program: s.program?.name ?? null })),
        limitWarnings: "limitWarnings" in d ? d.limitWarnings : undefined,
      };
    }
    case "get_garmin_activities": {
      if (!(await garminAllowedFor(userId))) return { error: "Garmin is not on for this account." };
      const a = inputs.get_garmin_activities.safeParse(input ?? {});
      return garminActivityList(userId, a.success ? (a.data.limit ?? 10) : 10);
    }
    case "get_memory":
      return (await listCoachMemory(userId)).map((m) => ({ kind: m.kind, date: m.entryDate, text: m.text }));
    case "get_athlete": {
      const [p, injuries] = await Promise.all([getAthleteProfile(userId), listInjuries(userId, false)]);
      return {
        profile: p && { enduranceLevel: p.enduranceLevel, strengthGoal: p.strengthGoal, hoursPerWeek: p.hoursPerWeek, availableDays: p.availableDays, longDay: p.longDay },
        injuries: injuries.map((i) => ({ area: i.area, side: i.side, description: i.description, avoid: i.avoid, status: i.status })),
      };
    }
    case "propose_move":
    case "propose_skip":
    case "propose_change":
    case "propose_swap": {
      const a = inputs[name].safeParse(input);
      if (!a.success) return { error: "Bad input", issues: a.error.issues.map((i) => i.path.join(".")) };
      const s = await ownSession(userId, a.data.sessionId);
      if (!s) return { error: "No such session." };
      const label = { name: s.label ?? s.programName ?? "Session", date: s.date };
      const base = { sessionId: s.id, expectedVersion: s.version, reason: a.data.reason };
      if (name === "propose_swap") {
        if (!s.date || s.date > today) return { error: "Only a session of today or earlier can be swapped." };
        const d = a.data as z.infer<typeof inputs.propose_swap>;
        return propose(ctx, { kind: "miss_session", ...base, missedReason: missedReasonText("Another sport", d.did) }, label);
      }
      if (name === "propose_move") {
        const d = a.data as z.infer<typeof inputs.propose_move>;
        if (d.date < today) return { error: "A session moves to today or later." };
        return propose(ctx, coachChangeSchema.parse({ kind: "move_session", ...base, date: d.date, position: d.position }), label);
      }
      if (name === "propose_skip") return propose(ctx, coachChangeSchema.parse({ kind: "skip_session", ...base }), label);
      const d = a.data as z.infer<typeof inputs.propose_change>;
      if (d.programId == null && d.label == null && d.notes == null) return { error: "Give a programId, a label or notes." };
      const program = d.programId != null ? await ownProgramName(userId, d.programId, s.id) : null;
      if (d.programId != null && !program) return { error: "No such program." };
      // The same check as the day card (D3): not harder and not longer than the plan.
      const problems = d.programId != null ? await programChangeProblems(userId, today, s.id, d.programId) : [];
      if (problems.length) return { error: "The program does not fit the day.", problems };
      const read = d.programId != null ? await programRead(userId, d.programId, today) : null;
      const data = read?.workouts.size
        ? { steps: read.program.exercises.flatMap((e) => (e.workout ? workoutLines(e.workout) : [])), thresholdsUsed: read.thresholdsUsed }
        : undefined;
      return propose(ctx, coachChangeSchema.parse({ kind: "change_session", ...base, programId: d.programId, label: d.label, notes: d.notes }), label, program, data);
    }
    case "get_thresholds": {
      const { current } = await currentThresholdRows(userId);
      const warnings = thresholdWarnings(current);
      return { today, ...chatThresholds(current, today), ...(warnings.length && { warnings }) };
    }
    case "get_program": {
      const a = inputs.get_program.safeParse(input ?? {});
      if (!a.success || (a.data.programId == null) === (a.data.sessionId == null)) return { error: "Give a programId or a sessionId." };
      let programId = a.data.programId;
      if (a.data.sessionId != null) {
        const s = await ownSession(userId, a.data.sessionId);
        if (!s) return { error: "No such session." };
        if (s.programId == null) return { error: "That session has no program." };
        programId = s.programId;
      }
      const read = await programRead(userId, programId!, today);
      if (!read) return { error: "No such program." };
      return { ...read.program, thresholdsUsed: read.thresholdsUsed };
    }
    case "get_session_check": {
      const a = inputs.get_session_check.safeParse(input);
      if (!a.success) return { error: "Give a sessionId." };
      if (!(await enduranceEnabledFor(userId))) return { error: "Endurance features are not on for this account." };
      const v = await plannedSessionCheck(userId, a.data.sessionId);
      if (!v) return { error: "No such session." };
      return { ...chatSessionCheck(v), ...(!v.parts.length && { info: "Nothing to check: the session is not done, or it has no ride or run." }) };
    }
    case "get_training_load": {
      if (!(await enduranceEnabledFor(userId))) return { error: "Endurance features are not on for this account." };
      const a = inputs.get_training_load.safeParse(input ?? {});
      return trainingLoadOut(await getTrainingLoad(userId, a.success ? (a.data.days ?? 14) : 14));
    }
    case "get_readiness": {
      if (!(await garminAllowedFor(userId))) return { error: "Garmin is not on for this account." };
      const [o, swap] = await Promise.all([garminToday(userId).then((d) => getOverviewData(userId, d)), readinessSwapFor(userId)]);
      return {
        ...chatReadiness(garminStatusParts(o)),
        readinessSwap: swap ? { sessionId: swap.sessionId, session: swap.label, minutes: swap.minutes, text: swap.text } : null,
      };
    }
    case "get_garmin_activity": {
      if (!(await garminAllowedFor(userId))) return { error: "Garmin is not on for this account." };
      const a = inputs.get_garmin_activity.safeParse(input);
      if (!a.success) return { error: "Give an activity id." };
      const d = await garminActivityDetail(userId, a.data.id);
      return d ? chatGarminActivity(d) : { error: "No such activity." };
    }
    case "get_exercise_history": {
      const a = inputs.get_exercise_history.safeParse(input);
      if (!a.success) return { error: "Give an exercise name." };
      const h = await exerciseHistory(userId, a.data.exercise, a.data.sessions ?? 6, { notes: false });
      return h ? chatExerciseHistory(h) : { error: `No logged exercise matches "${a.data.exercise}".` };
    }
    case "propose_day_workout": {
      const a = inputs.propose_day_workout.safeParse(input);
      if (!a.success) return { error: "Bad input", issues: a.error.issues.map((i) => i.path.join(".")) };
      const card = await dayWorkoutCard(userId, today, a.data);
      if ("error" in card) return card;
      const { steps = [], data = [], warning } = card.lines;
      return propose(ctx, card.change, card.session, null, { steps: steps.map((s) => `${s.lead} ${s.text}`), lines: data, ...(warning && { warning: warning.text }) }, card.lines);
    }
    case "propose_strength_fix": {
      const a = inputs.propose_strength_fix.safeParse(input);
      if (!a.success) {
        const issues = a.error.issues.map((i) => `${i.path.join(".")} ${i.message}`.trim());
        return { error: "Bad input", issues, ...(a.error.issues.some((i) => i.code === "unrecognized_keys") && { note: STRENGTH_FIX_REFUSES }) };
      }
      const r = await strengthFixProposal(userId, a.data.programExerciseId, a.data.patch, today);
      if ("error" in r) return { error: r.error };
      const taken = programCardTaken(ctx, r.change.programId);
      if (taken) return { error: taken };
      const { steps = [], data = [], warning } = r.lines;
      return propose(
        ctx,
        { kind: "strength_fix", ...r.change, reason: a.data.reason },
        null,
        null,
        { scope: r.lines.scope, steps: steps.map((s) => `${s.lead} ${s.text}`), lines: data, ...(warning && { warning: `${warning.label} ${warning.text}` }) },
        r.lines,
        r.title,
      );
    }
    case "propose_program_edit": {
      const a = inputs.propose_program_edit.safeParse(input);
      if (!a.success) {
        const issues = a.error.issues.map((i) => `${i.path.join(".")} ${i.message}`.trim());
        return { error: "Bad input", issues, ...(a.error.issues.some((i) => i.code === "unrecognized_keys") && { note: PROGRAM_EDIT_REFUSES }) };
      }
      const { reason: why, ...edit } = a.data;
      const taken = programCardTaken(ctx, edit.programId);
      if (taken) return { error: taken };
      let card: Awaited<ReturnType<typeof programEditProposal>>;
      try {
        card = await programEditProposal(userId, edit, why, today);
      } catch (e) {
        if (e instanceof PlanConflictError) return { error: "The program changed after you read it. Read get_program again for its version." };
        if (e instanceof SlotNotFoundError) return { error: `${e.message}. Use find_exercises for the exerciseId and get_program for the programExerciseId.` };
        const refused = refusalText(e);
        if (refused === null) throw e;
        return { error: refused };
      }
      if ("error" in card) return card;
      const { steps = [], warning } = card.lines;
      // The lines only: a note's text is never sent back to the model.
      return propose(
        ctx,
        { kind: "program_edit", ...edit, reason: why },
        null,
        null,
        { scope: card.lines.scope, steps: steps.map((s) => `${s.lead} ${s.text}`), ...(warning && { warning: `${warning.label} ${warning.text}` }) },
        card.lines,
        card.title,
      );
    }
    case "find_exercises": {
      const a = inputs.find_exercises.safeParse(input);
      if (!a.success) return { error: "Give part of an exercise name." };
      const rows = await searchExercises(userId, { query: a.data.query, limit: a.data.limit ?? 10 });
      return {
        exercises: rows.map((e) => ({ id: e.id, name: e.name, category: e.category, sport: e.discipline, timed: e.isTimed, equipment: e.equipment, muscleGroup: e.muscleGroup })),
      };
    }
    case "propose_threshold": {
      const a = inputs.propose_threshold.safeParse(input);
      if (!a.success) return { error: "Bad input", issues: a.error.issues.map((i) => i.path.join(".")) };
      const card = await thresholdCard(userId, today, a.data);
      if ("error" in card) return card;
      const { steps = [], data = [] } = card.lines;
      return propose(ctx, card.change, null, null, { evidence: steps.map((s) => `${s.lead} ${s.text}`), lines: [card.lines.scope, ...data] }, card.lines);
    }
    case "propose_volume": {
      const a = inputs.propose_volume.safeParse(input);
      if (!a.success) return { error: "Bad input" };
      const c = await activeCycle(userId, today);
      if (!c) return { error: "There is no active cycle." };
      return propose(ctx, coachChangeSchema.parse({ kind: "set_volume", cycleId: c.id, expectedVersion: c.version, pct: a.data.pct, reason: a.data.reason }), null);
    }
    case "propose_memory": {
      const a = inputs.propose_memory.safeParse(input);
      if (!a.success) return { error: "Bad input" };
      return propose(ctx, coachChangeSchema.parse({ kind: "add_memory", memoryKind: a.data.memoryKind, text: a.data.text, reason: a.data.reason }), null);
    }
    default:
      return { error: `No tool named ${name}.` };
  }
}
