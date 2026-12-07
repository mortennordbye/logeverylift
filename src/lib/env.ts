import { z } from "zod";

const isBuild = process.env.NEXT_PHASE === "phase-production-build";
const skipValidation =
  process.env.SKIP_ENV_VALIDATION === "true" ||
  process.env.SKIP_ENV_VALIDATION === "1";

/** An empty value counts as unset: an ExternalSecret with an empty field must not stop the boot. */
const unsetIfEmpty = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === "" ? undefined : v), schema);

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),
  DATABASE_URL: z.string().url(),
  BETTER_AUTH_SECRET: z.string().min(16, "must be at least 16 chars"),
  BETTER_AUTH_URL: z.string().url().default("http://localhost:3000"),
  BETTER_AUTH_TRUSTED_ORIGINS: z.string().optional(),
  OPENROUTER_API_KEY: z.string().optional(),
  GOOGLE_API_KEY: z.string().optional(),
  ADMIN_EMAIL: z.string().email().optional(),
  ADMIN_PASSWORD: z.string().min(8).optional(),
  ADMIN_NAME: z.string().default("Admin"),
  SENTRY_DSN: z.string().url().optional(),
  // Countries (ISO 3166-1 codes, comma-separated, e.g. "NO") whose gyms are
  // copied from OpenStreetMap weekly, so "Gyms near me" answers from the
  // database there (src/lib/gym-import.ts). Unset: no import.
  GYM_IMPORT_COUNTRIES: z
    .string()
    .regex(/^[A-Z]{2}(,[A-Z]{2})*$/)
    .transform((v) => v.split(","))
    .optional(),
  // 32-byte base64 key (`openssl rand -base64 32`) that encrypts users'
  // Garmin Personal API keys at rest. Also the feature flag: unset hides the
  // Garmin settings row and Progress tab, and the Garmin actions refuse.
  GARMIN_KEY_ENCRYPTION_KEY: z
    .string()
    .refine((v) => Buffer.from(v, "base64").length === 32, "must be 32 bytes, base64")
    .optional(),
  // The adaptive coach (docs/plans/adaptive-coach.md): an Anthropic API key,
  // also the feature flag (unset: the coach is off), and the monthly spend
  // limit in US dollars. Admin accounts only (src/lib/coach/access.ts).
  ANTHROPIC_API_KEY: unsetIfEmpty(z.string().optional()),
  COACH_MONTHLY_USD: unsetIfEmpty(z.coerce.number().positive().max(1000).default(50)),
  // The coach chat's own monthly limit in US dollars, apart from the checks'
  // (docs/plans/coach-chat-and-swap.md, D4), and the model address for tests
  // (e2e points it at a fake model server; unset in prod: Anthropic's API).
  COACH_CHAT_MONTHLY_USD: unsetIfEmpty(z.coerce.number().positive().max(1000).default(20)),
  COACH_CHAT_BASE_URL: unsetIfEmpty(z.string().url().optional()),
  // Web push for ride step alerts (src/lib/push.ts). All three or none: unset,
  // push is off and the bike screen says "Step alerts are off". Make a pair
  // with `npx web-push generate-vapid-keys`.
  VAPID_PUBLIC_KEY: unsetIfEmpty(
    z
      .string()
      .refine((v) => /^[A-Za-z0-9_-]+$/.test(v) && Buffer.from(v, "base64url").length === 65, "must be a P-256 public key, base64url")
      .optional(),
  ),
  VAPID_PRIVATE_KEY: unsetIfEmpty(
    z
      .string()
      .refine((v) => /^[A-Za-z0-9_-]+$/.test(v) && Buffer.from(v, "base64url").length === 32, "must be 32 bytes, base64url")
      .optional(),
  ),
  VAPID_SUBJECT: unsetIfEmpty(
    z
      .string()
      .regex(/^(mailto:|https:\/\/)/, "must start with mailto: or https://")
      .optional(),
  ),
}).superRefine((v, ctx) => {
  const set = [v.VAPID_PUBLIC_KEY, v.VAPID_PRIVATE_KEY, v.VAPID_SUBJECT].filter((x) => x !== undefined).length;
  if (set !== 0 && set !== 3) {
    ctx.addIssue({ code: "custom", path: ["VAPID_PUBLIC_KEY"], message: "set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT together, or none" });
  }
});

type Env = z.infer<typeof envSchema>;

function loadEnv(): Env {
  if (isBuild || skipValidation) {
    // During `next build`, env vars are not all available. We trust the
    // runtime instrumentation hook + the parse below to catch issues at boot.
    // Still return a shape-compatible object so type checks stay happy.
    return envSchema.parse({
      NODE_ENV: process.env.NODE_ENV,
      DATABASE_URL: process.env.DATABASE_URL ?? "postgres://build:build@build:5432/build",
      BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? "build-time-placeholder-secret",
      BETTER_AUTH_URL: process.env.BETTER_AUTH_URL,
      BETTER_AUTH_TRUSTED_ORIGINS: process.env.BETTER_AUTH_TRUSTED_ORIGINS,
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
      GOOGLE_API_KEY: process.env.GOOGLE_API_KEY,
      ADMIN_EMAIL: process.env.ADMIN_EMAIL,
      ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
      ADMIN_NAME: process.env.ADMIN_NAME,
      SENTRY_DSN: process.env.SENTRY_DSN,
      GYM_IMPORT_COUNTRIES: process.env.GYM_IMPORT_COUNTRIES,
      GARMIN_KEY_ENCRYPTION_KEY: process.env.GARMIN_KEY_ENCRYPTION_KEY,
      VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY,
      VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY,
      VAPID_SUBJECT: process.env.VAPID_SUBJECT,
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
      COACH_MONTHLY_USD: process.env.COACH_MONTHLY_USD,
      COACH_CHAT_MONTHLY_USD: process.env.COACH_CHAT_MONTHLY_USD,
      COACH_CHAT_BASE_URL: process.env.COACH_CHAT_BASE_URL,
    });
  }

  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(
      `[env] Invalid or missing environment variables:\n${issues}\n\nSee .env.example for required variables.`,
    );
  }

  if (parsed.data.NODE_ENV === "production") {
    // A known/placeholder signing secret means anyone can forge sessions. Refuse
    // to boot rather than ship a publicly-known secret.
    const secret = parsed.data.BETTER_AUTH_SECRET;
    if (secret === "build-time-placeholder-secret" || secret.includes("replace-me")) {
      throw new Error(
        "[env] BETTER_AUTH_SECRET is still a placeholder in production. " +
          "Generate a real one with `openssl rand -base64 32` and set it.",
      );
    }
  }

  return parsed.data;
}

export const env: Env = loadEnv();

export function trustedOrigins(): string[] {
  const fromEnv = env.BETTER_AUTH_TRUSTED_ORIGINS
    ? env.BETTER_AUTH_TRUSTED_ORIGINS.split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const set = new Set<string>([env.BETTER_AUTH_URL, ...fromEnv]);
  if (env.NODE_ENV !== "production") {
    set.add("http://localhost:3000");
    set.add("http://127.0.0.1:3000");
  }
  return Array.from(set);
}
