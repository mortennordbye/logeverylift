/**
 * Local demo accounts for the adaptive coach's card (docs/plans/adaptive-coach.md).
 *
 *   adaptive-owner@demo.local   admin, a week of runs and rides, an open proposal after a
 *                               missed key run with three changes (one with a long name)
 *   adaptive-stale@demo.local   admin, an open proposal with one change the plan has moved
 *                               past since the coach read it, and one that still applies
 *   adaptive-quiet@demo.local   admin, an open proposal with no changes
 *
 * The card shows only with ANTHROPIC_API_KEY set on the server (a fake one is
 * enough locally). Dates are relative to the run day. Each run deletes the
 * demo accounts (and with them all their data) and makes them again. No
 * other account is touched.
 *
 * Local databases only:
 *   npx tsx scripts/seed-adaptive-coach-demo.ts
 */

import { inArray } from "drizzle-orm";

const DEMO_PASSWORD = "adaptive-demo-password";
const OWNER = "adaptive-owner@demo.local";
const STALE = "adaptive-stale@demo.local";
const QUIET = "adaptive-quiet@demo.local";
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
  const { eq } = await import("drizzle-orm");

  const emails = [OWNER, STALE, QUIET];
  const old = await db.select({ id: s.users.id }).from(s.users).where(inArray(s.users.email, emails));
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

  /** An active block with these sessions, by day offset from today. */
  async function week(userId: string, today: string, rows: { offset: number; name: string }[]) {
    const [cycle] = await db
      .insert(s.trainingCycles)
      .values({ userId, name: "Base 2", durationWeeks: 6, status: "active", startDate: addDaysStr(today, -14), sessionsGeneratedAt: new Date() })
      .returning();
    const out: (typeof s.plannedSessions.$inferSelect)[] = [];
    for (const r of rows) {
      const [program] = await db.insert(s.programs).values({ userId, name: r.name }).returning();
      const [row] = await db.insert(s.plannedSessions).values({ userId, cycleId: cycle.id, date: addDaysStr(today, r.offset), programId: program.id }).returning();
      out.push(row);
    }
    return { cycle, sessions: out };
  }

  async function proposal(userId: string, today: string, values: Partial<typeof s.coachProposals.$inferInsert>) {
    await db.insert(s.coachProposals).values({ userId, trigger: "missed", triggerRefs: [], day: today, status: "open", dueAt: new Date(), ...values });
  }

  // The owner: a missed key run, three changes.
  {
    const { id, today } = await makeUser(OWNER, "Adaptive Owner");
    const { sessions } = await week(id, today, [
      { offset: 0, name: "Tempo run 50 min" },
      { offset: 1, name: "Easy swim 40 min" },
      { offset: 3, name: "Long ride with 3 x 20 min at sweet spot and a fuelling test" },
    ]);
    const [tempo, , ride] = sessions;
    await proposal(id, today, {
      triggerRefs: [tempo.id],
      model: "claude-opus-5-5",
      costUsd: "0.0660",
      summary: "You missed today's tempo run, a key session. I propose moving it to tomorrow and keeping the long ride.",
      changes: [
        {
          kind: "move_session",
          sessionId: tempo.id,
          expectedVersion: tempo.version,
          date: addDaysStr(today, 1),
          position: 1,
          reason: "The tempo run is a key session. One missed day moves to the next easy day if no hard session is within 24 h on either side (Coach convention plus inference). Run it before the swim.",
        },
        {
          kind: "change_session",
          sessionId: ride.id,
          expectedVersion: ride.version,
          programId: null,
          label: null,
          notes: "Keep the sweet spot blocks at the low end of the range.",
          reason: "Two hard days close together this week. Hold the ride at the low end so the run block does not stack (Inference).",
        },
        {
          kind: "add_memory",
          memoryKind: "limit",
          text: "Tempo runs after a late workday get missed. Plan them in the morning.",
          reason: "This is the second missed evening run in three weeks. A kept note lets the coach plan around it.",
        },
      ],
    });
  }

  // Stale: one change the plan moved past, one that still applies.
  {
    const { id, today } = await makeUser(STALE, "Adaptive Stale");
    const { sessions } = await week(id, today, [
      { offset: 0, name: "Bike intervals 4 x 8" },
      { offset: 2, name: "Easy run 40 min" },
    ]);
    const [bike, run] = sessions;
    await proposal(id, today, {
      triggerRefs: [bike.id],
      model: "claude-sonnet-5-5",
      costUsd: "0.0297",
      summary: "You missed today's bike intervals. I propose to skip them and give the easy run one more day.",
      changes: [
        { kind: "skip_session", sessionId: bike.id, expectedVersion: bike.version + 3, reason: "Missed sessions are skipped, not stacked (Coach convention)." },
        { kind: "move_session", sessionId: run.id, expectedVersion: run.version, date: addDaysStr(today, 3), position: null, reason: "One more easy day before the run (Coach convention)." },
      ],
    });
  }

  // Quiet: the coach saw nothing to change.
  {
    const { id, today } = await makeUser(QUIET, "Adaptive Quiet");
    const { sessions } = await week(id, today, [{ offset: 0, name: "Easy swim 40 min" }]);
    await proposal(id, today, {
      triggerRefs: [sessions[0].id],
      model: "claude-sonnet-5-5",
      costUsd: "0",
      note: "answer_cache",
      summary: "You missed an easy swim. Nothing to change, pick the plan back up tomorrow.",
      changes: [],
    });
  }

  console.log(`Demo accounts ready (password ${DEMO_PASSWORD}): ${emails.join(", ")}`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
