import { middleware } from "@/middleware";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

const BASE = "https://app.test";
const req = (path: string, cookie?: string) =>
  new NextRequest(`${BASE}${path}`, cookie ? { headers: { cookie } } : undefined);
const SIGNED_IN = "better-auth.session_token=abc";

describe("middleware", () => {
  it("serves the launch screens without a session (iOS fetches them when the app is added)", () => {
    const res = middleware(req("/splash/dark-1320x2868.png"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("sends a signed-in visitor from the front page to the app, invite query or not", () => {
    for (const path of ["/welcome", "/welcome?token=abc", "/welcome?lang=no", "/welcome/no"]) {
      const res = middleware(req(path, SIGNED_IN));
      expect(res.status, path).toBe(307);
      expect(res.headers.get("location"), path).toBe(`${BASE}/`);
    }
  });

  it("serves the Norwegian front page for ?lang=no under the same address, keeping the invite query", () => {
    const res = middleware(req("/welcome?lang=no&token=abc"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-middleware-rewrite")).toBe(`${BASE}/welcome/no?lang=no&token=abc`);
  });

  it("serves the English front page for a signed-out visitor otherwise", () => {
    for (const path of ["/welcome", "/welcome?token=abc", "/welcome?lang=xx"]) {
      const res = middleware(req(path));
      expect(res.headers.get("x-middleware-rewrite"), path).toBeNull();
      expect(res.headers.get("x-middleware-next"), path).toBe("1");
    }
  });
});
