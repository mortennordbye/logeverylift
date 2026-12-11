/**
 * MCP tools: dated sessions (docs/plans/sessions.md, 6). Read the planned
 * sessions of a date range, and move, skip, change, add or remove one, as the
 * user can in the app. Every change is a revision of that session.
 */

import { plannedSessionsDetail } from "@/lib/coach/reads";
import { LIMITS_TEXT, limitRefusal, limitSummary, overrideArgs, overrideFrom } from "@/lib/mcp/limits";
import { audit, fail, failInternal, ok } from "@/lib/mcp/result";
import { REVISION_RULES, assistantContext, planErrorResult, reasonArg } from "@/lib/mcp/revisions";
import { applyRotationOp, applySessionOp, type SessionOp } from "@/lib/planned-sessions";
import { applyReadinessSwap } from "@/lib/readiness-swap";
import { LimitRefusedError, limitContext } from "@/lib/training-limits";
import { userToday } from "@/lib/user-settings";
import { toDateStr } from "@/lib/utils/cycle-position";
import { PLANNED_RANGE_MAX_DAYS, addDaysStr } from "@/lib/utils/planned-sessions";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const dateArg = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const sessionVersionArg = z
  .number()
  .int()
  .positive()
  .describe("The session's version from list_planned_sessions or your last write. A write based on an older version is refused as a conflict.");

export function registerPlannedSessionTools(server: McpServer, userId: string, clientId?: string) {
  server.registerTool(
    "list_planned_sessions",
    {
      description: [
        `The planned sessions of a date range (from and to, YYYY-MM-DD, at most ${PLANNED_RANGE_MAX_DAYS} days), for the active cycle and a cycle scheduled to start; cycleId to read one cycle.`,
        "A weekday cycle makes one dated session per program slot for the whole block, and a day can hold up to three (position 1-3). Each can be moved, skipped or changed alone; a template edit rewrites the sessions nobody changed (touched: false) from this week's Monday on. Done sessions, changed ones and earlier weeks never change.",
        "A rotation cycle has no fixed dates: its sessions are worked out from the walk (a missed session repeats the next day), so they have rotationPosition and an id only when you or the user stored a skip or a change for that position.",
        "Each entry: id, cycleId, date, position, programId, programName, label, notes, status (planned; done with loggedSessionId; missed = a past day not done, or a miss the user confirmed, today included; skipped with skipReason), autoComplete (a day tracked outside the app), touched, templateDate, version.",
        "Weekday sessions also carry: sport, priority (stored or derived: key = hard, or the longest bike or run of its week at 90 minutes or more), hard, workoutSummary, brickParentId, planned and done (durationSeconds, distanceMeters), state (planned, done, missed, unconfirmed = a past endurance session with no match and no answer, illness, sick, skipped), matchedBy (link, pick, app, garmin), ratio and band (green, yellow, orange, red, done, illness), missedReason, illnessId, and suggestedMoveTo for a confirmed missed key session. Matching to Garmin activities is for admins only. A session whose program has steps also has plannedLoad ({value, partial}: an estimate from its targets, 100 = one hour at threshold; partial when a step had no power or pace target). workoutSummary describes those steps. With endurance features on, a done session has load ({value, method}: run_pace, run_gap, swim_css, bike_power, srpe or strength_srpe; null with reason needs_rpe when nothing measured it). Garmin load is not shown here; read get_training_load.",
        "With endurance features on: readinessSwap on today's session when this morning is a low-readiness day (HRV below the athlete's band two days and resting HR up, from Garmin): the reason, the easy session it would become, and that apply_readiness_swap makes it easy; and heavyLegsBeforeKey on a strength session with heavy leg work 1-2 days before a key bike or run session, or earlier the same day (the rule heavy_legs_before_key), with heavyLegsBeforeKeyOf on the key session.",
      ].join(" "),
      inputSchema: { from: dateArg, to: dateArg, cycleId: z.number().int().positive().optional() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ from, to, cycleId }) => {
      if (to < from || to > addDaysStr(from, PLANNED_RANGE_MAX_DAYS)) {
        return fail(`from must be on or before to, and the range at most ${PLANNED_RANGE_MAX_DAYS} days`);
      }
      try {
        return ok(await plannedSessionsDetail(userId, from, to, cycleId));
      } catch (e) {
        return failInternal("planned_sessions", e);
      }
    },
  );

  server.registerTool(
    "manage_planned_session",
    {
      description: [
        "Change one dated session of the user's plan.",
        "Weekday cycles, by id: operation='move' (date, optional position 1-3: a day from today to the last day of the block; never a past day), 'skip' (optional skipReason), 'unskip' (a skipped session from today on), 'change' (any of programId, label, notes, position), 'reset' (back to what the template says, on its template day), 'remove' (only a session added by hand; skip a template session instead).",
        "operation='add': cycleId, date, programId, optional position, label, notes: an extra session on a day of a weekday cycle. A day holds at most three sessions.",
        "Rotation cycles, by cycleId and rotationPosition (from list_planned_sessions): 'skip', 'unskip' and 'change' (programId), only for a position still to come in this block. A rotation session cannot be moved: one that is not done moves to the next day by itself.",
        "A session that is logged, or a day that has passed, does not change: a past session can only be skipped (declined), or moved forward if it was missed.",
        `Every operation requires reason; all but add, and the first change to a rotation position, require expectedVersion (the session's version). ${REVISION_RULES}`,
        `On move, change, add, unskip, reset and day_steps: ${LIMITS_TEXT} Hard sessions are counted in each Monday-to-Sunday week the change touches.`,
        "With endurance features on: 'set_priority' (priority key, support, optional, or null for derived), 'link_brick' (brickParentId: the ride before this run, same day, earlier position), 'unlink_brick'. 'add' also takes priority and brickParentId. Moving the first session of a brick moves the brick; its later session cannot move alone. A structured session runs a program with steps (docs: logeverylift://docs/workout-steps): put one on a day with 'change' (programId) or 'add'.",
        "operation='apply_readiness_swap' (id, expectedVersion, endurance features on): make today's hard session the easy one that readinessSwap in list_planned_sessions shows. The app reads the suggestion again and refuses when it no longer holds. The revision keeps the session as it was, so it can be restored.",
        "operation='day_steps' (id, expectedVersion, workout, endurance features on): a new swim, bike or run workout for one planned session of today or later this week (to Sunday), for that day only. The day gets a hidden one-day program and a name built from the steps; the template program and the other days stay. workout is a step tree with sport and steps (logeverylift://docs/workout-steps). It may not be harder or longer than the plan, the stricter of the template and what the day runs now: no step in a zone above the plan's hardest work, no more work time in that zone, no intervals on an easy day, at most 10% more time. Every step but rest needs a power, pace or heart rate target on a threshold anchor with a stored value; no fixed watts, bpm or pace, no free spin, no test, no belt or incline. Refused on a past day, a later week, a done session, a workout in progress, a brick leg and a rotation cycle. A key priority is cleared. The training limits apply as on change. The answer gives the day's steps in the user's numbers, the thresholds used, the time against the plan and, for a ride, a check of the last indoor rides.",
      ].join(" "),
      annotations: { destructiveHint: true, openWorldHint: false },
      inputSchema: {
        ...overrideArgs,
        operation: z.enum(["move", "skip", "unskip", "change", "reset", "remove", "add", "set_priority", "link_brick", "unlink_brick", "apply_readiness_swap", "day_steps"]),
        priority: z.enum(["key", "support", "optional"]).nullable().optional(),
        brickParentId: z.number().int().positive().optional(),
        id: z.number().int().positive().optional(),
        cycleId: z.number().int().positive().optional(),
        rotationPosition: z.number().int().min(0).optional(),
        date: dateArg.optional(),
        position: z.number().int().min(1).max(3).optional(),
        programId: z.number().int().positive().optional(),
        label: z.string().max(100).nullable().optional(),
        notes: z.string().max(500).nullable().optional(),
        skipReason: z.string().max(200).nullable().optional(),
        // day_steps: checked by parseWorkout and the day card's guards (src/lib/coach/day-workout.ts).
        workout: z.unknown().optional(),
        reason: reasonArg,
        expectedVersion: sessionVersionArg.optional(),
      },
    },
    async (args) => {
      const ctx = assistantContext(userId, clientId, args.reason);
      const override = overrideFrom(args);
      if (typeof override === "string") return fail(override);
      try {
        // Rotation: by walk position.
        if (args.rotationPosition !== undefined) {
          if (args.cycleId == null) return fail("cycleId is required with rotationPosition");
          if (args.operation !== "skip" && args.operation !== "unskip" && args.operation !== "change") {
            return fail("A rotation session can only be skipped, unskipped or changed");
          }
          if (args.operation === "change" && args.programId == null) return fail("programId is required to change a rotation session");
          const { row, version } = await applyRotationOp(ctx, {
            op: args.operation,
            cycleId: args.cycleId,
            rotationPosition: args.rotationPosition,
            programId: args.programId,
            reason: args.skipReason,
            expectedVersion: args.expectedVersion,
          });
          audit("manage_planned_session", { userId, op: args.operation, id: row.id });
          return ok({ session: row, version, limits: { notChecked: [{ rule: "hard_sessions_per_week", why: "Rotation cycles have no fixed week." }] } });
        }
        if (args.operation === "apply_readiness_swap") {
          if (args.id == null) return fail("apply_readiness_swap requires id");
          if (args.expectedVersion == null) return fail("expectedVersion is required: read the session with list_planned_sessions");
          const { row, version, limits } = await applyReadinessSwap(ctx, args.id, override, args.expectedVersion);
          audit("manage_planned_session", { userId, op: args.operation, id: row.id });
          return ok({ session: row, version, ...(limits && { limits: limitSummary(limits.check, limits.unusedOverrides) }) });
        }
        // The coach chat's day card over MCP (docs/plans/coach-gaps.md, 4b): the same guards and refusals.
        if (args.operation === "day_steps") {
          if (args.id == null || args.workout === undefined) return fail("day_steps requires id and workout");
          if (args.expectedVersion == null) return fail("expectedVersion is required: read the session with list_planned_sessions");
          // Loaded here: the guards read rides and sessions, a module tree the other operations do not need.
          const { dayWorkoutCard } = await import("@/lib/coach/day-workout");
          const card = await dayWorkoutCard(userId, toDateStr(await userToday(userId)), { sessionId: args.id, workout: args.workout, reason: args.reason });
          if ("error" in card) return fail([card.error, ...(card.problems ?? [])].join(" "));
          const { workout, clearKey } = card.change;
          const { row, version, limits } = await applySessionOp(
            ctx,
            { op: "day_steps", id: args.id, workout, label: workout.name, expectedVersion: args.expectedVersion, ...(clearKey && { priority: null }) },
            { lc: await limitContext(userId), override },
          );
          audit("manage_planned_session", { userId, op: args.operation, id: row.id });
          const { steps = [], data = [], warning } = card.lines;
          return ok({
            session: row,
            version,
            day: { name: workout.name, steps: steps.map((s) => `${s.lead} ${s.text}`), lines: data, ...(warning && { warning: warning.text }) },
            ...(limits && { limits: limitSummary(limits.check, limits.unusedOverrides) }),
          });
        }
        if (args.operation === "add") {
          if (args.cycleId == null || args.date == null || args.programId == null) return fail("add requires cycleId, date and programId");
        } else {
          if (args.id == null) return fail(`${args.operation} requires id`);
          if (args.expectedVersion == null) return fail("expectedVersion is required: read the session with list_planned_sessions");
          if (args.operation === "move" && args.date == null) return fail("move requires date");
        }
        const lc = await limitContext(userId);
        const checked = ["move", "change", "add", "unskip", "reset"].includes(args.operation);
        if (args.operation === "set_priority" && args.priority === undefined) return fail("set_priority requires priority (or null)");
        if (args.operation === "link_brick" && args.brickParentId == null) return fail("link_brick requires brickParentId");
        const enduranceOp: SessionOp | null =
          args.operation === "set_priority"
            ? { op: "set_priority", id: args.id!, priority: args.priority ?? null, expectedVersion: args.expectedVersion }
            : args.operation === "link_brick"
              ? { op: "link_brick", id: args.id!, brickParentId: args.brickParentId!, expectedVersion: args.expectedVersion }
              : args.operation === "unlink_brick"
                ? { op: "unlink_brick", id: args.id!, expectedVersion: args.expectedVersion }
                : null;
        const input: SessionOp =
          enduranceOp ??
          (args.operation === "add"
            ? { op: "add" as const, cycleId: args.cycleId!, date: args.date!, programId: args.programId!, priority: args.priority, brickParentId: args.brickParentId, position: args.position, label: args.label, notes: args.notes }
            : args.operation === "move"
              ? { op: "move" as const, id: args.id!, date: args.date!, position: args.position, expectedVersion: args.expectedVersion }
              : args.operation === "skip"
                ? { op: "skip" as const, id: args.id!, reason: args.skipReason, expectedVersion: args.expectedVersion }
                : args.operation === "change"
                  ? { op: "change" as const, id: args.id!, programId: args.programId, label: args.label, notes: args.notes, position: args.position, expectedVersion: args.expectedVersion }
                  : { op: args.operation as "unskip" | "reset" | "remove", id: args.id!, expectedVersion: args.expectedVersion });
        const { row, version, limits } = await applySessionOp(ctx, input, checked ? { lc, override } : undefined);
        audit("manage_planned_session", { userId, op: args.operation, id: row.id });
        return ok({ session: row, version, ...(limits && { limits: limitSummary(limits.check, limits.unusedOverrides) }) });
      } catch (e) {
        if (e instanceof LimitRefusedError) return limitRefusal(e);
        return (await planErrorResult(userId, e)) ?? failInternal("planned_sessions", e);
      }
    },
  );
}
