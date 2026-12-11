/**
 * Local demo accounts for the strength correction card (docs/plans/coach-gaps.md,
 * package 5). Each admin account has a chat with one card, proposed by the
 * real tool (`strengthFixProposal`), so no model is called. Made-up weights.
 *
 *   strength-barbell@demo.local    bench press with barbell warm-ups, two clears at 80 kg, an
 *                                  active shoulder injury, six coming sessions; card 80 → 70 kg
 *   strength-dumbbell@demo.local   a long-named dumbbell press in a long-named program; card
 *                                  24 → 21 kg, which snaps to 22 kg
 *   strength-break@demo.local      overhead press, last done 30 days ago, so the engine already
 *                                  lowers the weight; card with one set fewer and 3 reps
 *   strength-stack@demo.local      lat pulldown on a 5 kg weight stack, no coming sessions; card
 *                                  with four changes (43 kg snaps to 45 kg, 8 reps, a set, rest)
 *   strength-sameway@demo.local    squat missed twice at 100 kg; card 100 → 90 kg, then a third
 *                                  miss, so the engine backs off by itself and Apply refuses
 *   strength-progression@demo.local deadlift that moves too fast; card with three clears to move
 *                                  and steps of 1.25 kg
 *
 * The chat page needs ANTHROPIC_API_KEY set (any value). Dates are relative to
 * the run day. Each run deletes the demo accounts (and with them all their
 * data) and makes them again. No other account is touched.
 *
 * Local databases only:
 *   npx tsx scripts/seed-strength-fix-demo.ts
 */

import { inArray } from "drizzle-orm";

const DEMO_PASSWORD = "strength-demo-password";
const ACCOUNTS = ["barbell", "dumbbell", "break", "stack", "sameway", "progression"].map((n) => `strength-${n}@demo.local`);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "postgres"]);
const DEMO_TZ = "Europe/Oslo";

function assertLocal() {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to run with NODE_ENV=production");
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error("DATABASE_URL is not set");
  const host = new URL(raw).hostname;
  if (!LOCAL_HOSTS.has(host)) throw new Error(`Refusing to run against database host "${host}": local hosts only`);
}

// Checked before the app modules load: src/db opens its pool on import.
assertLocal();

async function main() {
  const { auth } = await import("../src/lib/auth");
  const { db } = await import("../src/db");
  const s = await import("../src/db/schema");
  const { LEGAL_VERSION } = await import("../src/lib/constants/legal");
  const { userToday } = await import("../src/lib/user-settings");
  const { toDateStr } = await import("../src/lib/utils/cycle-position");
  const { addDaysStr } = await import("../src/lib/utils/seasons");
  const { strengthFixProposal } = await import("../src/lib/strength-fix");
  const { and, eq, isNull } = await import("drizzle-orm");

  const old = await db.select({ id: s.users.id }).from(s.users).where(inArray(s.users.email, ACCOUNTS));
  if (old.length) {
    const ids = old.map((u) => u.id);
    // Plan revisions have no FK to the user's plans; the rest cascades from the user.
    await db.delete(s.planRevisions).where(inArray(s.planRevisions.userId, ids));
    await db.delete(s.users).where(inArray(s.users.id, ids));
    console.log(`Deleted ${old.length} old demo account(s)`);
  }

  async function makeUser(email: string, name: string): Promise<{ id: string; today: string }> {
    const res = await auth.api.createUser({ body: { name, email, password: DEMO_PASSWORD } });
    const id = res.user.id;
    await db
      .update(s.users)
      .set({
        role: "admin",
        enduranceEnabled: true,
        tutorialDismissedAt: new Date(),
        termsVersion: LEGAL_VERSION,
        policySeenVersion: LEGAL_VERSION,
        termsAcceptedAt: new Date(),
        healthConsentAt: new Date(),
        timeZone: DEMO_TZ,
        experienceLevel: "intermediate",
      })
      .where(eq(s.users.id, id));
    return { id, today: toDateStr(await userToday(id)) };
  }

  /** A built-in exercise by name, or a custom one of the user's when the library has none. */
  async function exercise(userId: string, name: string, equipment: (typeof s.equipmentEnum)[number], movementPattern: (typeof s.movementPatternEnum)[number]) {
    const [built] = await db.select({ id: s.exercises.id }).from(s.exercises).where(and(eq(s.exercises.name, name), isNull(s.exercises.userId))).limit(1);
    if (built) return built.id;
    const [row] = await db.insert(s.exercises).values({ name, category: "strength", equipment, movementPattern, userId, isCustom: true }).returning();
    return row.id;
  }

  type SetRow = { warmup?: boolean; kg: number; reps: number; rir?: number | null; rest?: number };
  /** A program of one exercise slot with its sets in order. */
  async function program(userId: string, name: string, exerciseId: number, sets: SetRow[], slot: Partial<typeof s.programExercises.$inferInsert> = {}) {
    const [p] = await db.insert(s.programs).values({ userId, name }).returning();
    const [pe] = await db
      .insert(s.programExercises)
      .values({ programId: p.id, exerciseId, orderIndex: 0, progressionAdvance: "load", overloadIncrementKg: "2.50", ...slot })
      .returning();
    const rows = await db
      .insert(s.programSets)
      .values(
        sets.map((x, i) => ({
          programExerciseId: pe.id,
          setNumber: i + 1,
          setType: x.warmup ? "warmup" : "working",
          targetReps: x.reps,
          weightKg: String(x.kg),
          targetRir: x.rir ?? null,
          restTimeSeconds: x.rest ?? (x.warmup ? 60 : 150),
        })),
      )
      .returning({ id: s.programSets.id, setType: s.programSets.setType, setNumber: s.programSets.setNumber });
    return { programId: p.id, slotId: pe.id, working: rows.filter((r) => r.setType === "working") };
  }

  /** A finished session of the slot, `daysAgo` days back at 17:00 UTC, every working set at `kg` × `reps`. */
  async function logged(userId: string, today: string, daysAgo: number, prog: Awaited<ReturnType<typeof program>>, exerciseId: number, kg: number, reps: number, rir: number[]) {
    const date = addDaysStr(today, -daysAgo);
    const [w] = await db
      .insert(s.workoutSessions)
      .values({ userId, programId: prog.programId, date, startTime: new Date(`${date}T16:00:00Z`), endTime: new Date(`${date}T17:00:00Z`), isCompleted: true, feeling: "Good" })
      .returning();
    await db.insert(s.workoutSets).values(
      prog.working.map((set, i) => ({
        sessionId: w.id,
        exerciseId,
        programExerciseId: prog.slotId,
        programSetId: set.id,
        setNumber: set.setNumber,
        setType: "working",
        prescribedWorkingSets: prog.working.length,
        targetReps: 5,
        actualReps: reps,
        weightKg: String(kg),
        rir: rir[i] ?? null,
        restTimeSeconds: 150,
        isCompleted: true,
      })),
    );
  }

  /** A chat with the athlete's ask and an answer holding one card, as the tool stores it. */
  async function chatCard(userId: string, today: string, slotId: number, patch: Record<string, unknown>, ask: string, answer: string, reason: string) {
    const r = await strengthFixProposal(userId, slotId, patch as never, today);
    if ("error" in r) throw new Error(`card refused: ${r.error}`);
    const [chat] = await db.insert(s.coachChats).values({ userId }).returning();
    await db.insert(s.coachChatTurns).values({ chatId: chat.id, userId, role: "user", text: ask });
    await db.insert(s.coachChatTurns).values({
      chatId: chat.id,
      userId,
      role: "assistant",
      text: answer,
      toolCalls: [{ name: "get_exercise_history" }, { name: "propose_strength_fix" }],
      proposals: [{ change: { kind: "strength_fix", ...r.change, reason }, title: r.title, detail: null, lines: r.lines }],
    });
  }

  {
    const { id, today } = await makeUser(ACCOUNTS[0], "Strength Barbell");
    const ex = await exercise(id, "Bench Press", "barbell", "push");
    const prog = await program(id, "Strength A", ex, [
      { warmup: true, kg: 20, reps: 10 },
      { warmup: true, kg: 40, reps: 5 },
      { warmup: true, kg: 60, reps: 3 },
      { kg: 80, reps: 5, rir: 2 },
      { kg: 80, reps: 5, rir: 2 },
      { kg: 80, reps: 5, rir: 2 },
    ]);
    await logged(id, today, 7, prog, ex, 80, 5, [3, 2, 2]);
    await logged(id, today, 3, prog, ex, 80, 5, [2, 2, 2]);
    await db.insert(s.athleteInjuries).values({ userId: id, area: "shoulder", side: "left", description: "Aches at the bottom of a press", status: "active", startedOn: addDaysStr(today, -5) });
    const [cycle] = await db
      .insert(s.trainingCycles)
      .values({ userId: id, name: "Strength block", durationWeeks: 4, status: "active", startDate: addDaysStr(today, -7), sessionsGeneratedAt: new Date() })
      .returning();
    for (const d of [2, 5, 9, 12, 16, 19]) {
      await db.insert(s.plannedSessions).values({ userId: id, cycleId: cycle.id, date: addDaysStr(today, d), programId: prog.programId });
    }
    await chatCard(id, today, prog.slotId, { weightKg: 70 }, "My shoulder aches on the bench. Can you lower it?", "Your last two bench sessions cleared 80 kg, so the engine would add weight. With a sore shoulder I proposed 70 kg instead.", "Shoulder sore at the bottom of the press");
  }
  {
    const { id, today } = await makeUser(ACCOUNTS[1], "Strength Dumbbell");
    const ex = await exercise(id, "Single-arm incline dumbbell press with a long pause", "dumbbell", "push");
    const prog = await program(id, "Upper body for travel weeks and hotel gyms with a long name", ex, [
      { warmup: true, kg: 10, reps: 10 },
      { kg: 24, reps: 8, rest: 90 },
      { kg: 24, reps: 8, rest: 90 },
      { kg: 24, reps: 8, rest: 90 },
    ], { overloadIncrementKg: null });
    await logged(id, today, 8, prog, ex, 24, 8, [1, 1, 0]);
    await logged(id, today, 4, prog, ex, 24, 8, [1, 0, 0]);
    await chatCard(id, today, prog.slotId, { weightKg: 21 }, "My elbow does not like the heavy dumbbells. Go lighter?", "Your last sets were at RIR 0 and 1, and the elbow hurts. I proposed lighter dumbbells.", "Elbow pain with heavy dumbbells");
  }
  {
    const { id, today } = await makeUser(ACCOUNTS[2], "Strength Break");
    const ex = await exercise(id, "Overhead Press", "barbell", "push");
    const prog = await program(id, "Strength B", ex, [
      { warmup: true, kg: 20, reps: 8 },
      { kg: 50, reps: 5 },
      { kg: 50, reps: 5 },
      { kg: 50, reps: 5 },
      { kg: 50, reps: 5 },
    ]);
    await logged(id, today, 34, prog, ex, 50, 5, [1, 1, 1, 0]);
    await logged(id, today, 30, prog, ex, 50, 5, [1, 1, 0, 0]);
    await chatCard(id, today, prog.slotId, { lastSet: "remove", targetReps: 3 }, "I am back after a month off. Make the press shorter?", "You last pressed 30 days ago. The engine already lowers the weight. I proposed one set fewer and 3 reps.", "Back after a month off");
  }
  {
    const { id, today } = await makeUser(ACCOUNTS[3], "Strength Stack");
    const ex = await exercise(id, "Lat Pulldown", "cable", "pull");
    const prog = await program(id, "Pull day", ex, [
      { kg: 50, reps: 10 },
      { kg: 50, reps: 10 },
      { kg: 50, reps: 10 },
    ], { weightStack: "kg5", overloadIncrementKg: null });
    await logged(id, today, 6, prog, ex, 50, 10, [0, 0, 0]);
    await logged(id, today, 2, prog, ex, 50, 10, [0, 0, 0]);
    await chatCard(id, today, prog.slotId, { weightKg: 43, targetReps: 8, lastSet: "add", restSeconds: 120 }, "Pulldowns feel like grinders. Make them lighter with more sets?", "Every set of your last two sessions was at RIR 0. I proposed a lighter weight, fewer reps and one more set.", "Every set at RIR 0");
  }
  {
    const { id, today } = await makeUser(ACCOUNTS[4], "Strength Same Way");
    const ex = await exercise(id, "Squat", "barbell", "squat");
    const prog = await program(id, "Legs", ex, [
      { kg: 100, reps: 5 },
      { kg: 100, reps: 5 },
      { kg: 100, reps: 5 },
    ]);
    await logged(id, today, 6, prog, ex, 100, 3, [0, 0, 0]);
    await logged(id, today, 4, prog, ex, 100, 3, [0, 0, 0]);
    await chatCard(id, today, prog.slotId, { weightKg: 90 }, "Squats are stuck at 3 reps. Drop the weight?", "You missed 5 reps at 100 kg twice. I proposed 90 kg.", "Two misses at 100 kg");
    // A third miss after the card: the engine now backs off by itself, so Apply refuses.
    await logged(id, today, 1, prog, ex, 100, 3, [0, 0, 0]);
  }
  {
    const { id, today } = await makeUser(ACCOUNTS[5], "Strength Progression");
    const ex = await exercise(id, "Deadlift", "barbell", "hinge");
    const prog = await program(id, "Pull A", ex, [
      { kg: 120, reps: 5 },
      { kg: 120, reps: 5 },
      { kg: 120, reps: 5 },
    ]);
    await logged(id, today, 7, prog, ex, 120, 5, [1, 1, 0]);
    await logged(id, today, 3, prog, ex, 120, 5, [1, 0, 0]);
    await chatCard(id, today, prog.slotId, { progression: { requiredHits: 3, incrementKg: 1.25 } }, "The deadlift goes up too fast. My last sets were grinders.", "Your last two sessions ended at RIR 0. I proposed smaller steps that need three clears.", "Last sets at RIR 0");
  }
  console.log(`Seeded ${ACCOUNTS.join(", ")} (password ${DEMO_PASSWORD})`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
