import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The adaptive coach env vars (src/lib/env.ts) and its gate (src/lib/coach/access.ts). */

async function load() {
  vi.resetModules();
  return import("@/lib/env");
}

beforeEach(() => {
  vi.stubEnv("SKIP_ENV_VALIDATION", "");
  vi.stubEnv("DATABASE_URL", "postgres://u:p@localhost:5432/db");
  vi.stubEnv("BETTER_AUTH_SECRET", "a-test-secret-of-enough-length");
  vi.stubEnv("ANTHROPIC_API_KEY", undefined);
  vi.stubEnv("COACH_MONTHLY_USD", undefined);
});

afterEach(() => vi.unstubAllEnvs());

describe("adaptive coach env", () => {
  it("unset: the app boots, the coach is off for everyone, the limit is 50", async () => {
    const { env } = await load();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.COACH_MONTHLY_USD).toBe(50);
    const { coachAllowed } = await import("@/lib/coach/access");
    expect(coachAllowed("admin")).toBe(false);
  });

  it("an empty key counts as unset, so an empty secret field cannot stop the boot", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("COACH_MONTHLY_USD", "");
    const { env } = await load();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.COACH_MONTHLY_USD).toBe(50);
  });

  it("key set: on for admins only", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test");
    await load();
    const { coachAllowed } = await import("@/lib/coach/access");
    expect(coachAllowed("admin")).toBe(true);
    expect(coachAllowed("user")).toBe(false);
    expect(coachAllowed(null)).toBe(false);
  });

  it("reads the monthly limit, and refuses a value that is not a positive number", async () => {
    vi.stubEnv("COACH_MONTHLY_USD", "20");
    expect((await load()).env.COACH_MONTHLY_USD).toBe(20);
    vi.stubEnv("COACH_MONTHLY_USD", "-5");
    await expect(load()).rejects.toThrow(/COACH_MONTHLY_USD/);
  });
});
