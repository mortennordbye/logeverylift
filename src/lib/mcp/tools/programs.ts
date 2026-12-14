/**
 * MCP tools: programs, their exercise slots and planned sets.
 *
 * Mirrors src/lib/actions/programs.ts, scoped to the MCP-authenticated userId.
 * Ownership is enforced on every read and write (program.userId, or
 * programExercise -> program -> userId), matching the Server Actions.
 */

import { db } from "@/db";
import { programs } from "@/db/schema";
import { programDetail } from "@/lib/coach/reads";
import { audit, fail, failInternal, ok } from "@/lib/mcp/result";
import {
  REVISION_RULES,
  assistantContext,
  expectedVersionArg,
  planErrorResult,
  reasonArg,
  registerRevisionTools,
} from "@/lib/mcp/revisions";
import { LIMITS_TEXT, limitRefusal, limitSummary, overrideArgs, overrideFrom } from "@/lib/mcp/limits";
import { listedPrograms } from "@/lib/plan-live";
import { deletePrograms, planWrite } from "@/lib/plan-revisions";
import {
  programExerciseOwner,
  setsSchema,
  slotFieldsShape,
  writeProgramExercise,
  type ProgramExerciseEdit,
  type SetInput,
} from "@/lib/program-exercise-write";
import { LimitRefusedError, limitContext } from "@/lib/training-limits";
import { writeStrengthFix } from "@/lib/strength-fix";
import { strengthPatchSchema } from "@/lib/utils/strength-fix";
import { workoutToRows } from "@/lib/utils/program-steps";
import { RIDE_TESTS, parseWorkout, type Workout } from "@/lib/utils/workout-steps";
import { ftpTestWorkout } from "@/lib/utils/ftp-tests";
import { RUN_TEST_MODES, runTestWorkout } from "@/lib/utils/run-test";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";

/** The slot fields of a call, without its other arguments. */
const slotFields = z.object(slotFieldsShape);

/** The arguments operation 'patch' takes; any other is refused by name. */
const PATCH_ARGS = new Set(["operation", "programExerciseId", "patch", "reason", "expectedVersion", "overrideLimits", "overrideReason"]);

const NOT_TARGETS: Record<string, string> = {
  gradient: "gradient is never a target: write the climb in the step's note (for example \"climb at 6%\")",
  grade: "gradient is never a target: write the climb in the step's note (for example \"climb at 6%\")",
  speed: "speed is a result, not a target: give power, heart rate or effort",
};

/**
 * The mistakes a step tree makes most, said plainly before the schema check
 * (docs/plans/bike-ride-logger.md, D12 and 4.1): a gradient or a speed as a
 * target, and an outdoor target that tries to change how a step ends.
 */
function stepTreeHints(input: unknown): string[] {
  const out: string[] = [];
  const nodes = (input as { steps?: unknown })?.steps;
  if (!Array.isArray(nodes)) return out;
  const step = (s: unknown, path: string) => {
    if (!s || typeof s !== "object") return;
    const o = s as Record<string, unknown>;
    for (const k of ["gradient", "grade", "climb"]) if (k in o) out.push(`${path}.${k}: ${NOT_TARGETS.gradient}`);
    for (const f of ["target", "target2", "outdoor"]) {
      const t = o[f] as Record<string, unknown> | undefined;
      if (!t || typeof t !== "object") continue;
      const hint = typeof t.metric === "string" ? NOT_TARGETS[t.metric] : undefined;
      if (hint) out.push(`${path}.${f}: ${hint}`);
      if (f === "outdoor" && "end" in t) out.push(`${path}.outdoor: an outdoor target changes only the target, never how the step ends; the step's end is the same indoors and outdoors`);
    }
  };
  nodes.forEach((n, i) => {
    if (n && typeof n === "object" && (n as { type?: unknown }).type === "repeat") {
      const inner = (n as { steps?: unknown }).steps;
      if (Array.isArray(inner)) inner.forEach((s, j) => step(s, `steps[${i}].steps[${j}]`));
    } else step(n, `steps[${i}]`);
  });
  return out;
}

/**
 * A step tree (the shape of logeverylift://docs/workout-steps) as a set list,
 * for the `workout` argument, with the tree's FTP test (stored on the slot).
 * The reasons when it fails the schema.
 */
function setsFromWorkout(input: unknown): { sets: SetInput[]; test: Workout["test"] | null } | { error: string } {
  const hints = stepTreeHints(input);
  if (hints.length) return { error: `workout: ${hints.slice(0, 5).join("; ")}` };
  const parsed = parseWorkout(input);
  if (!parsed.ok) return { error: `workout: ${parsed.errors.slice(0, 5).map((e) => `${e.path} ${e.message}`).join("; ")}` };
  return {
    test: parsed.workout.test ?? null,
    sets: workoutToRows(parsed.workout).map((r) => ({
      ...r,
      targets: (r.targets as SetInput["targets"]) ?? null,
      stroke: (r.stroke as SetInput["stroke"]) ?? null,
      equipment: (r.equipment as SetInput["equipment"]) ?? null,
      ramp: (r.ramp as SetInput["ramp"]) ?? null,
      outdoorTarget: (r.outdoorTarget as SetInput["outdoorTarget"]) ?? null,
    })),
  };
}

export function registerProgramTools(server: McpServer, userId: string, clientId?: string) {
  registerRevisionTools(server, userId, clientId);

  server.registerTool(
    "list_programs",
    {
      description:
        "List the current user's workout programs (id, name, version, createdAt), ordered by name. Deleted programs are left out.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const rows = await db
          .select()
          .from(programs)
          .where(and(eq(programs.userId, userId), listedPrograms))
          .orderBy(asc(programs.name));
        return ok(rows);
      } catch (e) {
        return failInternal("programs", e);
      }
    },
  );

  server.registerTool(
    "get_program",
    {
      description:
        "Get one program with its ordered exercise slots and planned sets, and its version. Pass the version as expectedVersion when you change it. A step set holds its step fields as written (stepKind, targets, cadence, note, on a bike ramp, free and outdoorTarget, and on a run beltKmh, inclinePercent and outdoorTarget); a bike or run slot holds rideTest, the test of its ride or run (ramp or 20min on a bike, 30min on a run) or null.",
      inputSchema: { programId: z.number().int().positive() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ programId }) => {
      try {
        const program = await programDetail(userId, programId);
        if (!program) return fail("Program not found");
        return ok(program);
      } catch (e) {
        return failInternal("programs", e);
      }
    },
  );

  server.registerTool(
    "create_program",
    {
      description: `Create a new empty workout program. ${REVISION_RULES}`,
      inputSchema: { name: z.string().min(1).max(100), reason: reasonArg },
      annotations: { openWorldHint: false },
    },
    async ({ name, reason }) => {
      try {
        const { result: program } = await planWrite(assistantContext(userId, clientId, reason), async (w) => {
          const [row] = await w.tx.insert(programs).values({ name, userId }).returning();
          w.create({ type: "program", id: row.id });
          return row;
        });
        return ok(program);
      } catch (e) {
        return failInternal("programs", e);
      }
    },
  );

  server.registerTool(
    "update_program",
    {
      description: "Rename an existing program. Returns the program with its new version.",
      inputSchema: {
        programId: z.number().int().positive(),
        name: z.string().min(1).max(100),
        reason: reasonArg,
        expectedVersion: expectedVersionArg,
      },
      annotations: { idempotentHint: true, openWorldHint: false },
    },
    async ({ programId, name, reason, expectedVersion }) => {
      try {
        await planWrite(assistantContext(userId, clientId, reason), async (w) => {
          await w.touch({ type: "program", id: programId }, { expectedVersion });
          await w.tx.update(programs).set({ name }).where(eq(programs.id, programId));
        });
        // plan-read: includes deleted (re-reads the row this call just wrote)
        const [updated] = await db.select().from(programs).where(eq(programs.id, programId));
        return ok(updated);
      } catch (e) {
        return (await planErrorResult(userId, e)) ?? failInternal("programs", e);
      }
    },
  );

  server.registerTool(
    "delete_program",
    {
      description:
        "Delete a program with its exercises and sets. Logged workouts keep their link. The user can restore it in the app for 90 days, and you can with restore_revision. Refused while the user has a workout in progress on it.",
      inputSchema: {
        programId: z.number().int().positive(),
        reason: reasonArg,
        expectedVersion: expectedVersionArg,
      },
      annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ programId, reason, expectedVersion }) => {
      try {
        await deletePrograms(assistantContext(userId, clientId, reason), [programId], expectedVersion);
        audit("delete_program", { userId, programId });
        return ok({ deleted: true, programId });
      } catch (e) {
        return (await planErrorResult(userId, e)) ?? failInternal("programs", e);
      }
    },
  );

  server.registerTool(
    "edit_program_exercise",
    {
      description: [
        "Add, update, remove or reorder the exercise slots of a program (including their planned sets).",
        "operation='add': requires programId and exerciseId; optional orderIndex (the place from 0, defaults to the end; the slots from that place move down one), notes, overloadIncrementKg, overloadIncrementReps, progressionRequiredHits, progressionApplyToPlan, the progression axes (progressionAdvance, progressionScope, progressionRegress, progressionBackoffPct, progressionBackoffAfter, progressionReadiness), and sets[].",
        "progressionAdvance is what moves when the gate is met: 'load' adds weight, 'reps' adds reps at the same weight, 'double' works a rep range (set repRangeMin and repRangeMax on the sets), 'duration' and 'distance' for held or covered targets, 'manual' proposes nothing, 'none' turns progression off. Set targetRir on a set to require reps in reserve before a session counts.",
        "progressionMode is the retired single-axis setting. It is still accepted and mapped onto progressionAdvance, but prefer the axes.",
        "Each set takes setNumber and optional targetReps, repRangeMin and repRangeMax (both or neither, min <= targetReps <= max), targetRir (0-5), weightKg, durationSeconds, distanceMeters, inclinePercent, targetHeartRateZone (1-5), sessionRole ('work' marks a hard interval rep), startDelaySeconds (0-60, prep time before a timed set), restTimeSeconds and setType. Any other key fails the call. All values are metric.",
        "Field owners: target reps and weight belong to the progression engine; the engine builds its next step from the logged sessions, so a plain set edit to them is judged against that history. To correct the trend (a lower working weight after an injury or a break), use operation='patch', which restarts the engine's window. On a set with a peak anchor, distance or duration is this week's value and the peak is re-derived from it. targetHeartRateZone and restTimeSeconds on a 'work' set with a peak anchor belong to the weekly sync: a different value is refused, and an omitted one keeps the sync's value; send sessionRole: null on that set to take them over. To make a whole week lighter or harder, use manage_training_cycle operation='set_volume', not set edits.",
        "operation='update': requires programExerciseId; any provided slot fields are updated. A new exerciseId must be a built-in exercise or one of the user's own. If sets[] is provided it becomes the slot's full set list: an entry with id updates that set, an entry without id updates the set at the same setNumber, other entries are added, and stored sets that no entry names are removed. Set ids never change, so logged workouts keep their link. A set without sessionRole keeps the role it had.",
        "Endurance steps (swim, bike or run exercises only): a set with stepKind (warmup, work, recovery, cooldown, rest) is one step of a structured session. It ends on exactly one of durationSeconds, distanceMeters or endsOnLap: true. Optional targets (1-2 entries, the shape of a step target in logeverylift://docs/workout-steps; the second caps the first), cadenceLow and cadenceHigh, and for swims stroke, equipment, sendOffSeconds and poolLengthM on the slot; note is a short cue. A repeat block is one set per round: the sets of block 1 round 1, then block 1 round 2, and so on, each with blockId and blockRound, every round the same. Instead of sets[] you can send workout: a step tree with repeats, and it becomes the set list. Either every set of a slot is a step or none is. For a user with endurance features on, a bike or run slot always holds steps: plain bike and run sets are stored as steps (each set one step, its targetHeartRateZone a zone target on LTHR, its rest a rest step after it; a run set with time and distance ends on its time, or on its distance when its weekly-sync anchor is the distance alone, with that pace as a target, the second one when the set has a zone; its inclinePercent becomes the step's incline). The whole slot is checked after the write and a broken one is refused with the set numbers.",
        "Bike steps also take (in sets and in the tree): ramp {anchor ftp or absolute, from, to} in place of the target (no cap with a ramp), free: true for a spin with no target, and an outdoor target (outdoorTarget on a set, outdoor in the tree) that changes only the target on an outdoor ride, never the end; without one the app derives it. A climb, a gradient or terrain is a note on the step (note), never a target, and speed is a result, never a target. A bike tree may carry test: 'ramp' or '20min' for an FTP test ride; it is stored on the slot (get_program shows it as rideTest), a tree without test clears it, and sets[] leaves it. To write the app's own FTP test, send ftpTest: 'ramp' (10 min warm-up, then 1 min steps from 100 W up by 20 W to 500 W; the rider taps Lap when they cannot hold the watts, which ends the ride; FTP = 75% of the best 1 min power) or '20min' (20 min warm-up with two 1 min hard efforts, 5 min easy, 20 min all-out, 10 min cool-down; FTP = 95% of the all-out average) in place of sets[] or workout. Outdoors a test ride is ridden by effort, never a heart rate cap. After the ride get_ride gives the proposed FTP. Ramp and free on a run or swim, and outdoor and test on a swim, are refused. A ride that is running keeps the plan it started with: a program edit applies from the next ride.",
        "Run steps also take (in sets and in the tree): incline (inclinePercent on a set, -3 to 30 with one decimal) and belt (beltKmh on a set, 1 to 25 km/h with one decimal), both for the treadmill. belt is the speed a treadmill step starts at; without one the app takes it from the pace target, the runner's own belts in that heart rate zone, or the zone's pace, so write it only for a fixed speed (strides, a walk). An incline carries over to the next steps until a step has its own. An outdoor target (outdoorTarget on a set, outdoor in the tree) is used on an outdoor run in place of the target; without one the app derives it (a heart rate cap on easy and long steps, effort on strides and short hard steps). Treadmill stride rule: a belt takes 5 to 15 s to speed up, so write treadmill strides as 30 s work steps (not 20 s) with their belt, and the easy step between them with its own belt (the belt never carries over from a work step). A climb is a note on the step, never a target. A run tree may carry test: '30min' for the run threshold test (stored as rideTest). To write the app's own run test, send runTest: 'treadmill' or 'outdoor' in place of sets[] or workout (warm-up 15 min with 3 x 1 min pickups, then the test as a 10 min and a 20 min step at effort 9-10 with the note 'Run as hard as you can hold for 30 min', then 10 min easy; the treadmill one starts at 10.0 km/h and its 20 min step keeps the belt the runner ended the 10 min on). The runner picks the mode at the start; a test does not start within 7 days of being sick. After the run get_ride gives the proposed LTHR (the 20 min step's average heart rate) and threshold pace (the whole 30 min). A run that is running keeps the plan it started with, as a ride does.",
        "operation='remove': requires programExerciseId.",
        "operation='reorder': requires programId and order, the programExerciseIds of every exercise slot of the program in their new order; a list that leaves one out or names another is refused. Use it to move a slot: orderIndex on update sets only that slot's number.",
        "operation='patch': requires programExerciseId and patch, and changes only what patch names on one strength exercise (reps and weight, not timed or endurance): weightKg (the working weight of every working set, snapped to what the equipment or the learned weight stack loads; on a barbell the warm-up rows keep their count and ids and take weights scaled to it), targetReps, repRangeMin with repRangeMax (both numbers or both null), targetRir (null clears it), restSeconds (working sets), lastSet ('add' copies the last working set after it, 'remove' drops it; sets after it and rows logged in an open workout move with them), and progression {advance, scope, requiredHits, regress, backoffPct, backoffAfter, readiness, incrementKg}. Every other field and every set id stays. A lower working weight, a new rep range or RIR cap, and a new advance, scope or requiredHits restart the progression engine's window (sessions before the change no longer count), so the engine builds from the new weight and does not offer the old one back; a restore does not undo that. Use update with sets[] to replace a set list.",
        `Every operation requires reason and expectedVersion (the program's version). The result has the program's new version. ${REVISION_RULES}`,
        `On add and update: ${LIMITS_TEXT}`,
      ].join(" "),
      annotations: { destructiveHint: true, openWorldHint: false },
      inputSchema: {
        ...overrideArgs,
        operation: z.enum(["add", "update", "remove", "reorder", "patch"]),
        programId: z.number().int().positive().optional(),
        programExerciseId: z.number().int().positive().optional(),
        exerciseId: z.number().int().positive().optional(),
        ...slotFieldsShape,
        // operation 'reorder': every live slot's id, in the new order.
        order: z.array(z.number().int().positive()).min(1).max(100).optional(),
        // operation 'patch': the strength correction (docs/plans/coach-gaps.md, package 5).
        patch: strengthPatchSchema.optional(),
        // A step tree in place of sets[] (endurance slots).
        workout: z.unknown().optional(),
        // The app's FTP test template as the step tree (a bike slot).
        ftpTest: z.enum(RIDE_TESTS).optional(),
        // The app's run threshold test template as the step tree (a run slot).
        runTest: z.enum(RUN_TEST_MODES).optional(),
        reason: reasonArg,
        expectedVersion: expectedVersionArg,
        sets: setsSchema          .optional(),
      },
    },
    async (args) => {
      const ctx = assistantContext(userId, clientId, args.reason);
      const override = overrideFrom(args);
      if (typeof override === "string") return fail(override);
      if ([args.workout, args.sets, args.ftpTest].filter((x) => x !== undefined).length > 1) return fail("send one of sets, workout or ftpTest");
      if (args.runTest !== undefined && [args.workout, args.sets, args.ftpTest].some((x) => x !== undefined)) return fail("send one of sets, workout, ftpTest or runTest");
      if (args.ftpTest !== undefined) args = { ...args, workout: ftpTestWorkout(args.ftpTest) };
      if (args.runTest !== undefined) args = { ...args, workout: runTestWorkout(args.runTest) };
      // A step tree also sets the slot's FTP test: its `test`, or none.
      let rideTest: { rideTest: Workout["test"] | null } | null = null;
      if (args.workout !== undefined) {
        const fromTree = setsFromWorkout(args.workout);
        if ("error" in fromTree) return fail(fromTree.error);
        args = { ...args, sets: fromTree.sets };
        rideTest = { rideTest: fromTree.test };
      }
      try {
        if (args.operation === "patch") {
          const { programExerciseId, patch } = args;
          if (programExerciseId == null || patch == null) return fail("programExerciseId and patch are required to patch an exercise");
          const extra = Object.entries(args)
            .filter(([k, v]) => v !== undefined && !PATCH_ARGS.has(k))
            .map(([k]) => k);
          if (extra.length) return fail(`operation='patch' takes only programExerciseId, patch, reason, expectedVersion and the override fields; also sent: ${extra.join(", ")}`);
          const owner = await programExerciseOwner(programExerciseId);
          if (!owner || owner.userId !== userId) return fail("Exercise slot not found");
          const r = await writeStrengthFix(ctx, { programExerciseId, patch, expectedVersion: args.expectedVersion }, { lc: await limitContext(userId), override });
          return ok({
            patched: true,
            programExerciseId,
            programVersion: r.programVersion,
            changed: r.plan.lines.map((l) => `${l.lead} ${l.text}`),
            engineWindowRestarted: r.plan.stamp,
            limits: limitSummary(r.check, r.unusedOverrides),
          });
        }

        // The write itself (ownership, limits, the set diff, the step rules)
        // is shared with the coach chat (src/lib/program-exercise-write.ts).
        const { operation, programId, programExerciseId, exerciseId, expectedVersion } = args;
        const slot = {
          ...slotFields.parse(args),
          ...(rideTest && { rideTest: rideTest.rideTest }),
          ...(args.sets !== undefined && { sets: args.sets }),
        };
        let edit: ProgramExerciseEdit;
        if (operation === "add") {
          if (programId == null || exerciseId == null) {
            return fail("programId and exerciseId are required to add an exercise");
          }
          edit = { operation, programId, exerciseId, ...slot };
        } else if (operation === "update") {
          if (programExerciseId == null) {
            return fail("programExerciseId is required to update an exercise");
          }
          edit = { operation, programExerciseId, exerciseId, ...slot };
        } else if (operation === "reorder") {
          if (programId == null || args.order == null) {
            return fail("programId and order are required to reorder exercises");
          }
          edit = { operation, programId, order: args.order };
        } else {
          if (programExerciseId == null) {
            return fail("programExerciseId is required to remove an exercise");
          }
          edit = { operation, programExerciseId };
        }
        const r = await writeProgramExercise(ctx, edit, { expectedVersion, lc: await limitContext(userId), override });
        if (edit.operation === "add") {
          return ok({ ...r.added, programVersion: r.programVersion, limits: limitSummary(r.check!, r.unusedOverrides) });
        }
        if (edit.operation === "update") {
          return ok({ updated: true, programExerciseId: r.programExerciseId, programVersion: r.programVersion, limits: limitSummary(r.check!, r.unusedOverrides) });
        }
        if (edit.operation === "reorder") {
          return ok({ reordered: true, programId: r.programId, order: edit.order, programVersion: r.programVersion });
        }
        audit("remove_program_exercise", { userId, programExerciseId: edit.programExerciseId });
        return ok({ removed: true, programExerciseId: edit.programExerciseId, programVersion: r.programVersion });
      } catch (e) {
        if (e instanceof LimitRefusedError) return limitRefusal(e);
        return (await planErrorResult(userId, e)) ?? failInternal("programs", e);
      }
    },
  );
}
