/**
 * A session check runs on every page and every Server Action. The jwt plugin
 * (kept for the MCP access tokens) also signed a JWT on each check and sent it
 * in a `set-auth-jwt` header that nothing reads. Each time it read the signing
 * keys from the database: in prod three times per page load.
 */

import { auth } from "@/lib/auth";
import { describe, expect, it, vi } from "vitest";

let ip = 0;
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": `10.8.0.${++ip}` }),
}));

async function sessionCookie(email: string) {
  await auth.api.signUpEmail({ body: { name: "Lifter", email, password: "correct-horse-battery" } });
  const { headers } = await auth.api.signInEmail({
    body: { email, password: "correct-horse-battery" },
    returnHeaders: true,
  });
  const token = /better-auth\.session_token=[^;]+/.exec(headers.get("set-cookie") ?? "")?.[0];
  expect(token).toBeDefined();
  return new Headers({ cookie: token! });
}

describe("session check", () => {
  it("signs no JWT", async () => {
    const headers = await sessionCookie("check@test.local");
    const { headers: out, response } = await auth.api.getSession({ headers, returnHeaders: true });
    expect(response?.user.email).toBe("check@test.local");
    expect(out.get("set-auth-jwt")).toBeNull();
  });

  it("still signs JWTs where the MCP tokens need them", async () => {
    const { token } = await auth.api.signJWT({ body: { payload: { sub: "someone" } } });
    expect(token.split(".")).toHaveLength(3);
  });
});
