import type { SessionCompliance } from "@/lib/session-compliance";
import { COACH_MODEL_DEFAULT, COACH_MODEL_HARD, batchCostUsd, coachUserMessage, needsCall, parseProposal, pickModel, triggerSessions, type CoachFacts, coachChangeTitle, coachHeadline } from "@/lib/utils/coach";
import { addDaysStr } from "@/lib/utils/planned-sessions";
import type { ReadinessFlag } from "@/lib/utils/training-limits";
import { describe, expect, it } from "vitest";

/** The adaptive coach's pure rules (src/lib/utils/coach.ts, docs/plans/adaptive-coach.md D5 and section 7). */

// Wednesday 2 December 2026; the week runs Monday 30 November to Sunday 6 December.
const TODAY = "2026-12-02";

function s(p: Partial<SessionCompliance> & { id: number; date: string }): SessionCompliance {
  return {
    cycleId: 1,
    position: 1,
    programId: 10,
    programName: "Easy run",
    label: null,
    sport: "run",
    sports: ["run"],
    storedPriority: null,
    priority: "support",
    hard: false,
    programWorkouts: [],
    workoutSummary: null,
    brickParentId: null,
    planned: { durationSeconds: 2700, distanceMeters: null },
    state: "planned",
    matchedBy: null,
    loggedSessionId: null,
    garminActivityId: null,
    done: null,
    ratio: null,
    ratioBy: null,
    band: null,
    missedReason: null,
    skipReason: null,
    status: "planned",
    statusOn: null,
    illnessId: null,
    touched: false,
    version: 1,
    ...p,
  };
}

const READINESS: ReadinessFlag = {
  day: TODAY,
  text: "HRV under your band two days, resting HR up",
  numbers: { hrvMean7: 52, bandLow: 55, bandHigh: 70, rhrMean7: 50, rhrBaseline: 46, rhrOver: 4 },
};

function facts(p: Partial<CoachFacts>): CoachFacts {
  return {
    today: TODAY,
    trigger: { kind: "workout", workoutSessionIds: [500] },
    athlete: null,
    injuries: [],
    memory: [],
    cycle: null,
    race: null,
    sessions: [],
    readiness: null,
    check: [],
    offPlan: [],
    patternKeys: null,
    ...p,
  };
}

const PATTERN: CoachFacts["offPlan"][number] = {
  key: "bike:power:over:ftp=200",
  sport: "bike",
  metric: "power",
  way: "over",
  out: 2,
  of: 3,
  anchor: { kind: "ftp", value: 200 },
  marginPct: 5,
  unit: "W",
  sessions: [{ id: 1, date: TODAY, actual: 165, plan: "110-148", way: "over", outPct: 100, hr: 125, hrZone: 1 }],
  lead: "ftp_may_be_low",
};

const doneGreen = s({ id: 1, date: TODAY, state: "done", band: "green", loggedSessionId: 500, ratio: 1 });
const doneShort = s({ id: 1, date: TODAY, state: "done", band: "orange", loggedSessionId: 500, ratio: 0.6 });

describe("needsCall", () => {
  it("a workout that ran as planned on a normal day: no call", () => {
    expect(needsCall(facts({ sessions: [doneGreen] }))).toBe(false);
  });

  it("a strength workout (band done) on a normal day: no call", () => {
    expect(needsCall(facts({ sessions: [{ ...doneGreen, sport: null, band: "done" }] }))).toBe(false);
  });

  it("a workout that fell short of the plan: call", () => {
    expect(needsCall(facts({ sessions: [doneShort] }))).toBe(true);
  });

  it("a workout as planned on a low-readiness day: call", () => {
    expect(needsCall(facts({ sessions: [doneGreen], readiness: READINESS }))).toBe(true);
  });

  it("a workout that counted for no planned session is extra load: call", () => {
    expect(needsCall(facts({ sessions: [s({ id: 2, date: TODAY })] }))).toBe(true);
  });

  it("a brick: the first workout short and the second as planned is still a call", () => {
    const trigger = { kind: "workout" as const, workoutSessionIds: [500, 501] };
    const run = s({ id: 2, date: TODAY, state: "done", band: "green", loggedSessionId: 501, ratio: 1 });
    expect(needsCall(facts({ trigger, sessions: [doneShort, run] }))).toBe(true);
    expect(needsCall(facts({ trigger, sessions: [doneGreen, run] }))).toBe(false);
  });

  it("a miss check whose session was done after all: no call", () => {
    const trigger = { kind: "missed" as const, plannedSessionIds: [1] };
    expect(needsCall(facts({ trigger, sessions: [{ ...doneGreen, loggedSessionId: 9 }] }))).toBe(false);
  });

  it("a miss check with the session still not done: call", () => {
    const trigger = { kind: "missed" as const, plannedSessionIds: [3] };
    expect(needsCall(facts({ trigger, sessions: [s({ id: 3, date: TODAY })] }))).toBe(true);
  });

  it("an off-plan pattern not told yet: call, even after a workout as planned (docs/plans/coach-gaps.md, package 2)", () => {
    expect(needsCall(facts({ sessions: [doneGreen], offPlan: [PATTERN] }))).toBe(true);
    // Patterns already told are kept, not sent: no call for them alone.
    expect(needsCall(facts({ sessions: [doneGreen], patternKeys: [PATTERN.key] }))).toBe(false);
  });

  it("a ride done on the watch alone: as planned no call, short a call; it is never extra load", () => {
    const trigger = { kind: "garmin" as const, plannedSessionIds: [1] };
    expect(needsCall(facts({ trigger, sessions: [{ ...doneGreen, loggedSessionId: null }] }))).toBe(false);
    expect(needsCall(facts({ trigger, sessions: [{ ...doneShort, loggedSessionId: null }] }))).toBe(true);
    expect(triggerSessions(facts({ trigger, sessions: [{ ...doneGreen, loggedSessionId: null }] })).map((x) => x.id)).toEqual([1]);
  });
});

describe("pickModel", () => {
  it("a routine check uses Sonnet", () => {
    expect(pickModel(facts({ sessions: [doneShort] }))).toBe(COACH_MODEL_DEFAULT);
  });

  it("a missed key session uses Opus", () => {
    const trigger = { kind: "missed" as const, plannedSessionIds: [3] };
    expect(pickModel(facts({ trigger, sessions: [s({ id: 3, date: TODAY, priority: "key" })] }))).toBe(COACH_MODEL_HARD);
  });

  it("a missed support session, first miss of the week, uses Sonnet", () => {
    const trigger = { kind: "missed" as const, plannedSessionIds: [3] };
    expect(pickModel(facts({ trigger, sessions: [s({ id: 3, date: TODAY })] }))).toBe(COACH_MODEL_DEFAULT);
  });

  it("a second miss in the same week uses Opus; a miss last week does not count", () => {
    const trigger = { kind: "missed" as const, plannedSessionIds: [3] };
    const today = s({ id: 3, date: TODAY });
    const monday = s({ id: 4, date: "2026-11-30", state: "missed" });
    const lastWeek = s({ id: 5, date: "2026-11-27", state: "missed" });
    expect(pickModel(facts({ trigger, sessions: [today, lastWeek] }))).toBe(COACH_MODEL_DEFAULT);
    expect(pickModel(facts({ trigger, sessions: [today, monday] }))).toBe(COACH_MODEL_HARD);
  });

  it("a readiness flag uses Opus", () => {
    expect(pickModel(facts({ sessions: [doneGreen], readiness: READINESS }))).toBe(COACH_MODEL_HARD);
  });

  it("a race within 4 weeks uses Opus; one further out or past does not", () => {
    const race = (date: string) => ({ name: "Ironman", date, distance: "full", priority: "A" });
    expect(pickModel(facts({ sessions: [doneShort], race: race("2026-12-30") }))).toBe(COACH_MODEL_HARD);
    expect(pickModel(facts({ sessions: [doneShort], race: race("2027-06-27") }))).toBe(COACH_MODEL_DEFAULT);
    expect(pickModel(facts({ sessions: [doneShort], race: race("2026-11-01") }))).toBe(COACH_MODEL_DEFAULT);
  });
});

describe("coachUserMessage", () => {
  it("keeps the 14 days back and 7 ahead, leaves nulls out, and names the trigger's sessions", () => {
    const sessions = [
      s({ id: 7, date: "2026-11-17" }), // 15 days back: out
      s({ id: 8, date: "2026-11-18" }), // 14 days back: in
      doneShort,
      s({ id: 9, date: "2026-12-09" }), // 7 ahead: in
      s({ id: 10, date: "2026-12-10" }), // 8 ahead: out
    ];
    const msg = JSON.parse(coachUserMessage(facts({ sessions })));
    expect(msg.sessions.map((x: { id: number }) => x.id)).toEqual([8, 1, 9]);
    expect(msg.trigger).toEqual({ kind: "workout", workoutSessionIds: [500], sessions: [1] });
    expect("athlete" in msg).toBe(false);
    expect("label" in msg.sessions[0]).toBe(false);
    expect(msg.sessions[1]).toMatchObject({ id: 1, version: 1, state: "done", band: "orange", ratio: 0.6 });
  });

  it("sends the step check and the patterns not told yet, without the app's keys; leaves them out when empty", () => {
    const check = [{ sessionId: 1, name: "Long ride", sport: "bike" as const, metrics: [{ metric: "Power", value: "165 W", plan: "plan 110-148", mark: "over" as const }], time: null }];
    const msg = JSON.parse(coachUserMessage(facts({ sessions: [doneGreen], check, offPlan: [PATTERN], patternKeys: [PATTERN.key] })));
    expect(msg.check).toEqual([{ sessionId: 1, name: "Long ride", sport: "bike", metrics: [{ metric: "Power", value: "165 W", plan: "plan 110-148", mark: "over" }] }]);
    expect(msg.offPlan).toEqual([{ ...PATTERN, key: undefined }].map((p) => JSON.parse(JSON.stringify(p))));
    expect(JSON.stringify(msg)).not.toContain(PATTERN.key);
    expect("check" in JSON.parse(coachUserMessage(facts({})))).toBe(false);
    expect("offPlan" in JSON.parse(coachUserMessage(facts({})))).toBe(false);
  });

  it("stays short: three weeks of daily sessions fit in about 10,000 characters", () => {
    const sessions = Array.from({ length: 22 }, (_, i) => s({ id: i + 1, date: addDaysStr("2026-11-18", i) }));
    expect(coachUserMessage(facts({ sessions })).length).toBeLessThan(10_000);
  });
});

describe("triggerSessions", () => {
  it("a workout trigger finds the session the workout counted for", () => {
    expect(triggerSessions(facts({ sessions: [doneGreen, s({ id: 2, date: TODAY })] })).map((x) => x.id)).toEqual([1]);
  });
});

describe("parseProposal", () => {
  const empty = { sessionId: null, cycleId: null, expectedVersion: null, date: null, position: null, programId: null, label: null, notes: null, pct: null, memoryKind: null, text: null };

  it("keeps valid changes without their nulls, and drops the invalid ones with why", () => {
    const out = parseProposal(
      JSON.stringify({
        summary: "Knee sore. Make Thursday easy.",
        changes: [
          { ...empty, kind: "set_volume", cycleId: 4, expectedVersion: 9, pct: 90, reason: "Readiness low two days." },
          { ...empty, kind: "set_volume", cycleId: 4, expectedVersion: 9, pct: 150, reason: "Too much." },
          { ...empty, kind: "add_memory", memoryKind: "observation", text: "Left knee sore 2 Dec", reason: "From your answer." },
        ],
      }),
    );
    expect(out!.changes).toEqual([
      { kind: "set_volume", cycleId: 4, expectedVersion: 9, pct: 90, reason: "Readiness low two days." },
      { kind: "add_memory", memoryKind: "observation", text: "Left knee sore 2 Dec", reason: "From your answer." },
    ]);
    expect(out!.dropped).toEqual([{ change: expect.objectContaining({ pct: 150 }), why: "invalid" }]);
  });

  it("returns null for text that is not the proposal", () => {
    expect(parseProposal("not json")).toBeNull();
    expect(parseProposal(JSON.stringify({ changes: [] }))).toBeNull();
  });

  it("keeps at most six changes", () => {
    const change = { ...empty, kind: "skip_session", sessionId: 1, expectedVersion: 1, reason: "r" };
    const out = parseProposal(JSON.stringify({ summary: "s", changes: Array(8).fill(change) }));
    expect(out!.changes).toHaveLength(6);
    expect(out!.dropped.map((d) => d.why)).toEqual(["too_many", "too_many"]);
  });
});

describe("batchCostUsd", () => {
  it("is half the standard price, cache reads and writes included", () => {
    // Opus: (10,000 x 4 + 15,000 x 0.2 + 1,000 x 5 + 3,000 x 20) / 1M / 2 = 0.054
    expect(batchCostUsd(COACH_MODEL_HARD, { input_tokens: 10_000, cache_read_input_tokens: 15_000, cache_creation_input_tokens: 1_000, output_tokens: 3_000 })).toBe(0.054);
    expect(batchCostUsd(COACH_MODEL_DEFAULT, { input_tokens: 10_000, output_tokens: 3_000 })).toBe(0.025);
  });
});

describe("card labels", () => {
  const sessions = new Map([[1, { name: "Tempo run", date: "2026-12-02" }]]);
  const programs = new Map([[9, "Easy spin 40 min"]]);
  const r = "Why.";

  it("names the session and the days, with no colons", () => {
    expect(coachChangeTitle({ kind: "move_session", sessionId: 1, expectedVersion: 1, date: "2026-12-03", reason: r }, sessions, programs).title).toBe("Move Tempo run from Wed to Thu");
    expect(coachChangeTitle({ kind: "skip_session", sessionId: 1, expectedVersion: 1, reason: r }, sessions, programs).title).toBe("Skip Tempo run on Wed");
    expect(coachChangeTitle({ kind: "change_session", sessionId: 1, expectedVersion: 1, programId: 9, reason: r }, sessions, programs).title).toBe("Wed becomes Easy spin 40 min");
    expect(coachChangeTitle({ kind: "set_volume", cycleId: 2, expectedVersion: 1, pct: 90, reason: r }, sessions, programs).title).toBe("This week's endurance volume at 90% of plan");
    expect(coachChangeTitle({ kind: "add_memory", memoryKind: "limit", text: "No Friday evenings.", reason: r }, sessions, programs)).toEqual({ title: "Keep a note for the coach", detail: "No Friday evenings." });
    expect(coachChangeTitle({ kind: "skip_session", sessionId: 5, expectedVersion: 1, reason: r }, sessions, programs).title).toBe("Skip the session");
  });

  it("says what the check was about", () => {
    expect(coachHeadline("workout", "2026-12-01", ["Bike intervals"])).toBe("After Tuesday's Bike intervals");
    expect(coachHeadline("workout", "2026-12-01", [])).toBe("After Tuesday's workout");
    expect(coachHeadline("workout", "2026-12-01", ["Bike", "Run"])).toBe("After Tuesday's Bike and Run");
    expect(coachHeadline("missed", "2026-12-02", ["Tempo run"])).toBe("Missed Wednesday's Tempo run");
    expect(coachHeadline("missed", "2026-12-02", ["A", "B"])).toBe("Missed 2 sessions on Wednesday");
    expect(coachHeadline("missed", "2026-12-02", [])).toBe("Missed a session on Wednesday");
    expect(coachHeadline("missed", "2026-12-02", ["Tempo run"], "2026-12-02")).toBe("Missed today's Tempo run");
    expect(coachHeadline("workout", "2026-12-01", ["Bike intervals"], "2026-12-02")).toBe("After yesterday's Bike intervals");
    expect(coachHeadline("swap", "2026-12-05", ["Long ride"], "2026-12-06")).toBe("Swapped yesterday's Long ride");
    expect(coachHeadline("garmin", "2026-12-02", ["Long ride"], "2026-12-02")).toBe("After today's Long ride");
  });
});
