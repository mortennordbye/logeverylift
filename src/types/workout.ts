/**
 * Workout Type Definitions
 *
 * Central location for all workout-related TypeScript types.
 * These types are inferred from Drizzle schemas to maintain perfect sync
 * between database structure and TypeScript types.
 */

import {
  exercises,
  programExercises,
  programSets,
  programs,
  trainingCycleSlots,
  trainingCycles,
  workoutSessions,
  workoutSets,
} from "@/db/schema";
import type { Discipline } from "@/lib/utils/discipline";

// ============================================================================
// Database Table Types (Inferred from Drizzle Schemas)
// ============================================================================

export type Exercise = typeof exercises.$inferSelect;
export type WorkoutSession = typeof workoutSessions.$inferSelect;
export type WorkoutSet = typeof workoutSets.$inferSelect;
export type Program = typeof programs.$inferSelect;
export type ProgramExercise = typeof programExercises.$inferSelect;
export type ProgramSet = typeof programSets.$inferSelect;

// Program with nested exercises and sets
export type ProgramExerciseWithSets = ProgramExercise & {
  exercise: Exercise;
  programSets: ProgramSet[];
};
export type ProgramWithExercises = Program & {
  programExercises: ProgramExerciseWithSets[];
};

// ============================================================================
// Composite Types (For Complex Queries)
// ============================================================================

// ============================================================================
// Server Action Response Types
// ============================================================================

/**
 * Generic success/error response for server actions.
 * Provides type-safe error handling.
 */
export type ActionResult<T = undefined> =
  | {
      success: true;
      data: T;
    }
  | {
      success: false;
      error: string;
      fieldErrors?: Record<string, string[]>;
      /**
       * Set when a plan write was not applied because the plan changed since
       * the write was based on it (docs/plans/revisions.md, 2.7). Final: the
       * offline queue drops the item without counting it as a failure.
       */
      conflict?: { programId: number; revisionId: number };
    };

/**
 * Aggregate workout statistics for the home page dashboard.
 */
export type WorkoutStats = {
  totalWorkouts: number;
  totalReps: number;
  totalSets: number;
  thisWeekWorkouts: number;
};

/**
 * Session with aggregate stats for the history list view.
 */
export type SessionWithStats = WorkoutSession & {
  programName: string | null;
  setCount: number;
  exerciseCount: number;
  totalVolumeKg: number;
  durationMinutes: number;
  /** Distinct exercise names logged in this session — used for history filtering. */
  exerciseNames: string[];
};

/**
 * Session detail with sets grouped by exercise.
 */
export type SessionDetail = WorkoutSession & {
  programName: string | null;
  setsByExercise: Array<{ exerciseName: string; exerciseCategory: string; sets: WorkoutSet[] }>;
  reactions: Array<{ emoji: string; fromName: string }>;
};

// Training Cycles
export type TrainingCycle = typeof trainingCycles.$inferSelect;
/**
 * A template slot. The endurance fields (docs/plans/workouts-and-compliance.md, 4.3)
 * are optional here: screens that build a slot by hand need not know them.
 */
export type TrainingCycleSlot = Omit<typeof trainingCycleSlots.$inferSelect, "priority" | "brickWithNext"> &
  Partial<Pick<typeof trainingCycleSlots.$inferSelect, "priority" | "brickWithNext">>;

export type TrainingCycleSlotWithProgram = TrainingCycleSlot & {
  program: Program | null;
};

export type TrainingCycleWithSlots = TrainingCycle & {
  slots: TrainingCycleSlotWithProgram[];
};

// A scheduled slot that was missed (no completed session on its expected date).
export type MissedSlot = {
  date: string; // ISO date string (YYYY-MM-DD)
  slot: TrainingCycleSlotWithProgram;
  /** The dated session that was missed (weekday cycles; docs/plans/sessions.md). */
  plannedSessionId?: number;
};

/** One of today's planned sessions on a weekday cycle (docs/plans/sessions.md, 4.2). */
export type TodaySession = {
  plannedSessionId: number;
  /** The template slot, with the program this session runs. */
  slot: TrainingCycleSlotWithProgram;
  done: boolean;
  /** The completed auto row for a day tracked outside the app, if any. */
  autoSessionId: number | null;
};

// The active cycle with today's slot resolved
export type ActiveCycleInfo = {
  cycle: TrainingCycleWithSlots;
  todaySlot: TrainingCycleSlotWithProgram | null;
  currentWeek: number;
  endDate: string; // ISO date string
  /**
   * Active slots whose expected day has passed without a completed session.
   * - Rotation mode: surfaces today's slot when overdue (date == earliest miss).
   * - Day-of-week mode: missed days within the last 7 days bounded by [startDate, today).
   */
  missedSlots: MissedSlot[];
  /**
   * Today's planned sessions in order (weekday cycles). Empty on a rest day,
   * on a rotation cycle, and when today's sessions were moved or skipped.
   */
  todaySessions: TodaySession[];
};

// ============================================================================
// UI Component Props Types
// ============================================================================

// ============================================================================
// Progressive Overload Suggestions
// ============================================================================

/**
 * A single progressive overload suggestion for a program set.
 *
 * Shared between the server action (getProgressiveSuggestions) and client
 * components. Plain serializable object — no server-only imports.
 *
 * reason values:
 *   "progressed"        — weight progression suggested
 *   "progressed-reps"   — rep count progression suggested
 *   "progressed-time"   — duration progression suggested (time mode)
 *   "held"              — not enough hits to progress; hold current weight
 *   "held-readiness"    — would have progressed, but readiness ≤ 2 today
 *   "held-unknown"      — an effort cap is prescribed and no effort was logged,
 *                         so the session is neither a clear nor a miss. A
 *                         different message from "held": the app is missing an
 *                         answer, not waiting for more sessions.
 *   "reset"             — double progression's load-up-reps-down step: every
 *                         set reached the top of the rep range, so the load
 *                         rises and the target drops back to the bottom of it.
 *                         The one suggestion that deliberately lowers a number
 *                         in the plan besides a deload (E-1).
 *   "deload"            — the back-off: `backoffAfter` sessions in a row missed, so
 *                         the load drops by `backoffPct`. With readinessModulated
 *                         set it is instead a low-readiness day under the
 *                         "reduce" rule, for today only and never written to the
 *                         plan.
 *   "manual"            — progression mode is manual; no suggestion
 */
export type SetSuggestion = {
  suggestedWeightKg: number;
  suggestedReps?: number;
  suggestedDurationSeconds?: number; // time mode: suggested new duration
  suggestedDistanceMeters?: number; // distance mode: suggested new target distance
  basedOnWeightKg: number; // last logged weight (raw, no rounding)
  basedOnReps: number; // last logged actual reps
  basedOnDurationSeconds?: number; // last logged duration (time mode)
  basedOnDistanceMeters?: number; // last logged distance (distance mode)
  basedOnFeeling: string; // last session feeling
  basedOnDate: string; // last session date
  basedOnRpe?: number; // last logged RPE (optional — null for old sessions)
  basedOnHitCount?: number; // how many of the last CONSENSUS_WINDOW sessions hit the target
  /**
   * Why the engine landed where it did. A string union, and deliberately still
   * named `progressed*` rather than `advanced*`: two sites match on the prefix
   * rather than the full value, and a rename would make them match nothing
   * with no type error to catch it.
   *
   * The three held* variants past plain `held` all mean "nothing is moving",
   * and they exist because the reasons are not interchangeable to the person
   * reading the chip:
   *   held-readiness    — you said you were flat today
   *   held-unknown      — a cap is prescribed and you did not say how hard it was
   *   held-no-increment — double progression at the top of its range with no
   *                       load to add, so the reset it needs cannot happen (E-4)
   *   held-anchored     — the training cycle owns this set's target (A5)
   *
   * `re-approach` is the odd one out and the only reason besides `deload` and
   * `reset` that lowers a number: the exercise has not been logged in long
   * enough that the window describes a lifter who no longer exists, so it
   * proposes coming back under the last load rather than on top of it.
   */
  reason: "progressed" | "held" | "held-readiness" | "held-unknown" | "held-no-increment" | "held-anchored" | "manual" | "progressed-reps" | "reset" | "deload" | "re-approach" | "progressed-time" | "progressed-distance" | "retry";
  // ─── Enriched fields (populated by getProgressiveSuggestions) ───────────────
  /** How many target-meeting sessions have been recorded in the current consensus window. */
  hitsAchieved: number;
  /**
   * Hits required to trigger progression — the exercise's
   * progressionRequiredHits, or REQUIRED_HITS when it has none.
   */
  hitsRequired: number;
  /**
   * Sessions remaining before a deload is triggered.
   *   null  — no consecutive failures; no risk
   *   1     — one more miss triggers deload
   *   0     — deload already triggered (reason === "deload")
   */
  sessionsUntilDeload: number | null;
  /** Epley-estimated 1RM from the latest logged set. Null for bodyweight/timed or > 12 reps. */
  estimated1RM: number | null;
  /** True when the suggestion was held or adjusted down due to low pre-workout readiness. */
  readinessModulated: boolean;
  /**
   * True when the progression fired off an explicit "felt easy" verdict on the
   * last set rather than the usual two hits. Only ever set on a
   * "progressed*" reason.
   */
  easyOverride?: boolean;
  /** Exercise name — populated by getProgressiveSuggestions for insight bucketing. */
  exerciseName?: string;
  /**
   * The consensus window session by session, newest first — what the dots are
   * counting. Without it a strict scope reads as the app being broken: "set 4
   * was one rep short in three of the last five" has to be visible on screen,
   * not inferable only from a mental model of the engine.
   *
   *   cleared — every set the scope reads met its target
   *   missed  — one of them fell short (by `shortfall` reps, when reps are the
   *             measure; timed and distance sets log no target to measure against)
   *   unknown — the session did not answer the question: fewer sets logged than
   *             the plan prescribed, a session the lifter marked Tired that
   *             fell short, or an effort cap with no effort logged against it.
   *             Neither banks a clear nor counts toward a back-off, and
   *             `unknownReason` says which of the three it was.
   */
  sessions?: SuggestionSession[];
};

/** One session in the consensus window, as the dot detail view renders it. */
export type SuggestionSession = {
  date: string;
  status: "cleared" | "missed" | "unknown";
  /** Reps short on the worst set the scope reads. Rep-based sets only. */
  shortfall?: number;
  /** Working sets logged for this exercise in that session. */
  loggedSets: number;
  /** Working sets the plan prescribed at the time. Null on pre-migration rows. */
  prescribedSets: number | null;
  /** Session feeling, so a Tired session can say why it did not count. */
  feeling: string | null;
  /**
   * Why an unknown session is unknown. "partial" means fewer working sets were
   * logged than prescribed, "effort" that a cap was prescribed and nothing was
   * reported against it, "tired" that it fell short on a Tired day, and
   * "reconfigured" that it predates the last change to the progression rules.
   */
  unknownReason?: "partial" | "effort" | "tired" | "reconfigured";
  /** Missed on the effort cap rather than on reps: the targets were met. */
  effortShort?: boolean;
};

// ─── Personal Records ─────────────────────────────────────────────────────────

export type PRType =
  | "weight"
  | "reps_at_weight"
  | "estimated_1rm"
  | "distance"
  | "pace";

export type PRResult = {
  type: PRType;
  value: number;
  previousValue?: number;
  /** Endurance context (set for "distance"/"pace") so the UI can render the unit. */
  discipline?: Discipline;
  /** The effort's distance in meters — set for "pace" so pace can be formatted. */
  distanceMeters?: number;
  /** Distance bracket label, e.g. "5 km" — set for "pace". */
  bracket?: string;
};

/** Return type for logWorkoutSet — includes PR data detected from this set. */
export type LogWorkoutSetResult = {
  set: WorkoutSet;
  newPRs: PRResult[];
};

// ============================================================================
// Program Import/Export
// ============================================================================

// ============================================================================
// Friend System Types
// ============================================================================

export type LeaderboardEntry = {
  userId: string;
  name: string;
  image: string | null;
  totalVolumeKg: number;
  workoutCount: number;
  isMe: boolean;
};

export type UserSearchResult = {
  id: string;
  name: string;
  image: string | null;
  invitedByFounder: boolean;
  friendshipStatus: "none" | "pending_sent" | "pending_received" | "accepted";
  friendshipId: number | null;
};

export type FriendWithActivity = {
  friendshipId: number;
  userId: string;
  name: string;
  image: string | null;
  invitedByFounder: boolean;
  workedOutToday: boolean | null; // null = friend has activity privacy on
  streak: number; // 0 = no current streak or privacy off
};

export type FriendProfileStats = {
  streak: number;
  thisWeekVolume: number;
  thisWeekWorkouts: number;
  totalWorkouts: number;
  recentSessions: FriendSessionCard[];
};

export type FriendSessionCard = {
  sessionId: number;
  date: string;
  startTime: Date | null;
  programName: string | null;
  durationMinutes: number;
  setCount: number;
  exerciseCount: number;
  totalVolumeKg: number;
  feeling: string | null;
  prHighlight: { exerciseName: string; value: number } | null;
};

/**
 * A friend's workout as friends see it: set labels only. Notes, effort
 * (RIR/RPE), heart rate and readiness are health data and stay private.
 */
export type FriendSessionDetail = {
  sessionId: number;
  ownerId: string;
  ownerName: string;
  date: string;
  startTime: Date | null;
  programName: string | null;
  durationMinutes: number;
  feeling: string | null;
  exercises: Array<{ exerciseName: string; sets: Array<{ setNumber: number; label: string }> }>;
  reactions: ReactionSummary[];
};

/** One thing a friend did, as the line the app shows for it. */
export type FriendsNewsItem = { at: string; text: string };

export type ReceivedNudge = {
  id: number;
  fromUserId: string;
  fromName: string;
  fromImage: string | null;
  createdAt: string; // ISO string
};

export type ReceivedReaction = {
  id: number;
  sessionId: number;
  emoji: string;
  fromName: string;
  fromImage: string | null;
  programName: string | null;
  createdAt: string; // ISO string
};

export type PendingRequest = {
  friendshipId: number;
  requesterId: string;
  requesterName: string;
  requesterImage: string | null;
  createdAt: Date;
};

export type ReactionSummary = {
  emoji: string;
  count: number;
  reactedByMe: boolean;
};

export type FriendActivityItem = {
  friendshipId: number;
  userId: string;
  name: string;
  image: string | null;
  sessionId: number;
  date: string;
  startTime: Date | null;
  programName: string | null;
  /** "auto" = a cycle day completed automatically (tracked outside the app). */
  source: WorkoutSession["source"];
  durationMinutes: number;
  setCount: number;
  exerciseCount: number;
  totalVolumeKg: number;
  feeling: string | null;
  streak: number;
  prHighlight: { exerciseName: string; prType: string; value: number } | null;
  reactions: ReactionSummary[];
};

export type IncomingShare = {
  shareId: number;
  programId: number;
  programName: string;
  sharedByUserId: string;
  sharedByName: string;
  sharedByImage: string | null;
  sharedAt: Date;
  alreadyCopied: boolean;
};

export type OutgoingShare = {
  shareId: number;
  sharedWithUserId: string;
  sharedWithName: string;
  sharedWithImage: string | null;
  copiedProgramId: number | null;
  sharedAt: Date;
};

// ============================================================================
// Program Import/Export
// ============================================================================

export type ExportedPrograms = {
  version: 1;
  exportedAt: string;
  programs: ExportedProgram["program"][];
};

// ============================================================================
// Session History Export
// ============================================================================

export type ExportedSessions = {
  version: 1;
  exportedAt: string;
  sessions: Array<{
    id: number;
    date: string;
    startTime: string;
    endTime: string | null;
    notes: string | null;
    feeling: string | null;
    readiness: number | null;
    programName: string | null;
    sets: Array<{
      exerciseName: string;
      setNumber: number;
      targetReps: number | null;
      actualReps: number;
      weightKg: number;
      durationSeconds: number | null;
      distanceMeters: number | null;
      inclinePercent: number | null;
      heartRateZone: number | null;
      /** Null when the lifter logged no effort for the set. */
      rpe: number | null;
      restTimeSeconds: number;
      isCompleted: boolean;
    }>;
  }>;
};

export type ExportedProgram = {
  version: 1;
  exportedAt: string;
  program: {
    name: string;
    exercises: Array<{
      idx: number;
      notes: string | null;
      incKg: number;
      incReps: number;
      /**
       * The retired progression mode. Still emitted so an export opened by a
       * client that predates the axes restores a scheme rather than defaulting
       * to manual, and still read on import when `adv` is absent.
       */
      mode: string;
      /** Sessions at target before a bump. Null = the shared default. */
      hits?: number | null;
      /**
       * The progression axes. All optional: an export written before they
       * existed carries none of them, and the import maps its `mode` through
       * the same table migration 0051 uses.
       */
      adv?: string;
      scope?: string;
      regress?: string;
      backPct?: number;
      backAfter?: number;
      readiness?: string;
      /** Whether accepting a bump rewrites the planned sets. */
      applyToPlan?: boolean;
      /** Whether the in-workout effort prompt is hidden for this exercise. */
      suppressEffortPrompt?: boolean;
      exercise: {
        name: string;
        category: string;
        area: string | null;
        muscle: string | null;
        equipment: string | null;
        pattern: string | null;
        type: string | null;
      };
      sets: Array<{
        n: number;
        reps: number | null;
        kg: number | null;
        durSec: number | null;
        distM: number | null;
        rest: number;
        type?: string;
        rir?: number | null;
        startDelay?: number | null;
        /** Double progression's rep range. Absent on exports that predate it. */
        repMin?: number | null;
        repMax?: number | null;
        /** Endurance step fields (docs/plans/one-program-model.md). Only on a step. */
        step?: Record<string, unknown>;
      }>;
      /** Swim pool length in metres. Only when set. */
      poolM?: number;
      /** Bike FTP test ride ("ramp" or "20min"). Only when set. */
      rideTest?: "ramp" | "20min" | "30min";
    }>;
  };
};
