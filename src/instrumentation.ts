import * as Sentry from "@sentry/nextjs";

// Forwards uncaught Server Component / route handler errors into Sentry.
// No-op when DSN is unset (Sentry init is gated in sentry.*.config.ts).
export const onRequestError = Sentry.captureRequestError;

export async function register() {
  // Request and database traces to the homelab's collector. Registered before
  // anything loads `pg`, or its queries go untraced. Not with Sentry: both would
  // claim the global tracer provider.
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT &&
    !process.env.SENTRY_DSN
  ) {
    const { registerOTel } = await import("@vercel/otel");
    const { PgInstrumentation } = await import("@opentelemetry/instrumentation-pg");
    registerOTel({
      serviceName: "logeverylift",
      instrumentations: ["fetch", new PgInstrumentation()],
    });
  }

  // Sentry runs in both nodejs and edge runtimes. Load the matching config.
  // No-op when SENTRY_DSN is unset (see config files).
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("../sentry.server.config");
  } else if (process.env.NEXT_RUNTIME === "edge") {
    await import("../sentry.edge.config");
  }

  // The rest of register() is Node-only (DB, env, admin bootstrap).
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // Force env validation to run at boot — surfaces config errors immediately
  // instead of on the first request that touches the misconfigured value.
  const { env } = await import("@/lib/env");

  // Drain the DB pool on SIGTERM so K8s rolling deploys don't drop in-flight
  // requests. Lives in a separate file so the Edge Runtime build never sees
  // the `process.once` calls (which Edge flags as unsupported).
  const { registerShutdown, stopOnShutdown } = await import("@/lib/shutdown");
  await registerShutdown();

  // Expired sessions hold an IP address and user agent, and expired MCP
  // tokens pile up with every refresh; drop them at boot and daily after that.
  // Plan history past its retention (a year, and 90 days for deleted plans,
  // docs/plans/revisions.md section 9) goes in the same daily run.
  const { purgeExpiredOAuthTokens, purgeExpiredSessions } = await import("@/lib/account-data");
  const { purgePlanRevisions } = await import("@/lib/plan-revisions");
  const purge = () => {
    purgeExpiredSessions().catch((err) => console.error("[purgeExpiredSessions] failed", err));
    purgeExpiredOAuthTokens().catch((err) => console.error("[purgeExpiredOAuthTokens] failed", err));
    purgePlanRevisions().catch((err) => console.error("[purgePlanRevisions] failed", err));
  };
  void purge();
  stopOnShutdown(setInterval(purge, 24 * 60 * 60 * 1000)).unref();

  // Plain bike and run sets of endurance users become steps, once per program
  // (docs/plans/bike-ride-logger.md, D3; docs/plans/run-logger.md, step 1). A
  // program with a workout in progress waits for the next boot. The run move
  // goes after the bike move, so the two never write one program at once.
  const { migrateBikeSetsToSteps, migrateRunSetsToSteps } = await import("@/lib/bike-sets-to-steps");
  migrateBikeSetsToSteps()
    .catch((err) => console.error("[migrateBikeSetsToSteps] failed", err instanceof Error ? err.message : "unknown"))
    .then(() => migrateRunSetsToSteps())
    .catch((err) => console.error("[migrateRunSetsToSteps] failed", err instanceof Error ? err.message : "unknown"));

  // Copy gyms from OpenStreetMap for "Gyms near me". Runs weekly; checked
  // hourly, so an import the busy Overpass server turns away is retried soon.
  const gymCountries = env.GYM_IMPORT_COUNTRIES;
  if (gymCountries) {
    const { importGymsIfStale } = await import("@/lib/gym-import");
    const importGyms = () =>
      importGymsIfStale(gymCountries).catch((err) =>
        console.error("[importGyms] failed", err instanceof Error ? err.message : "unknown"),
      );
    void importGyms();
    stopOnShutdown(setInterval(importGyms, 60 * 60 * 1000)).unref();
  }

  // Garmin background import: per-day data, activity files and history
  // (src/lib/garmin/worker.ts). Only where the Garmin feature is enabled.
  if (env.GARMIN_KEY_ENCRYPTION_KEY) {
    const { garminWorkerLoop, TICK_MS } = await import("@/lib/garmin/worker");
    stopOnShutdown(setInterval(() => void garminWorkerLoop(), TICK_MS)).unref();
    console.log(`[garmin] background import checks every ${TICK_MS / 1000}s`);
  }

  // Ride step alerts (docs/plans/bike-ride-logger.md, 4.7): sends the due
  // pushes every 5 s. Only when the VAPID keys are set; else push is off.
  const { startRidePushLoop, RIDE_PUSH_TICK_MS } = await import("@/lib/push");
  if (stopOnShutdown(startRidePushLoop())) console.log(`[ridePush] alerts send every ${RIDE_PUSH_TICK_MS / 1000}s`);

  // The evening check-in (src/lib/checkin.ts): at 20:00 in each user's time
  // zone, one push when a workout planned today is not logged. Only with push on.
  const { pushKeys } = await import("@/lib/push");
  if (pushKeys()) {
    const { checkinTick, CHECKIN_TICK_MS } = await import("@/lib/checkin");
    stopOnShutdown(setInterval(() => void checkinTick(), CHECKIN_TICK_MS)).unref();
    console.log(`[checkin] runs every ${CHECKIN_TICK_MS / 1000}s`);
  }

  // Adaptive coach (docs/plans/adaptive-coach.md): miss checks at 23:00, due
  // checks sent as Message Batches, results collected. Only with the API key.
  if (env.ANTHROPIC_API_KEY) {
    const { coachTick, COACH_TICK_MS } = await import("@/lib/coach/jobs");
    stopOnShutdown(setInterval(() => void coachTick(), COACH_TICK_MS)).unref();
    console.log(`[coach] checks run every ${COACH_TICK_MS / 1000}s`);
  }

  const adminEmail = env.ADMIN_EMAIL;
  const adminPassword = env.ADMIN_PASSWORD;
  const adminName = env.ADMIN_NAME;

  if (!adminEmail || !adminPassword) return;

  try {
    const { auth } = await import("@/lib/auth");
    const { db } = await import("@/db");
    const { users } = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");

    // Check if this admin already exists
    const existing = await db.query.users.findFirst({
      where: eq(users.email, adminEmail),
    });

    if (existing) return;

    // Create the account via Better Auth
    const result = await auth.api.signUpEmail({
      body: { name: adminName, email: adminEmail, password: adminPassword },
    });

    if (!result?.user) return;

    // Promote to admin directly — no session available at startup
    await db
      .update(users)
      .set({ role: "admin" })
      .where(eq(users.id, result.user.id));

    console.log(`[auth] Admin account created: ${adminEmail}`);
  } catch (err) {
    // Non-fatal — app still starts normally
    console.error("[auth] Failed to auto-create admin account:", err);
  }
}
