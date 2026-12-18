import { POST } from "@/app/api/phone-speed/route";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createUser } from "./factories";
import { asUser } from "./setup";

/**
 * The phone speed route (Phone speed numbers plan, option A): only an admin's
 * page may post, and only known measures on known route patterns reach the log.
 */

function post(body: unknown, origin: string | null = "http://app.test") {
  const headers: Record<string, string> = { host: "app.test", "content-type": "application/json" };
  if (origin) headers.origin = origin;
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return POST(new Request("http://app.test/api/phone-speed", { method: "POST", headers, body: text }));
}

const good = { m: [{ n: "screen", p: "/programs/[id]/workout", v: 412 }, { n: "cls", p: "/", v: 0.012 }] };

describe("POST /api/phone-speed", () => {
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  afterEach(() => info.mockClear());

  it("logs one line per measure for an admin", async () => {
    const user = await createUser();
    asUser(user.id, "admin");
    const res = await post(good);
    expect(res.status).toBe(204);
    expect(info.mock.calls.map((c) => c[0])).toEqual([
      '[phone-speed] n=screen p="/programs/[id]/workout" v=412',
      '[phone-speed] n=cls p="/" v=0.012',
    ]);
  });

  it("refuses a user who is not an admin, and logs nothing", async () => {
    const user = await createUser();
    asUser(user.id, "user");
    expect((await post(good)).status).toBe(403);
    expect(info).not.toHaveBeenCalled();
  });

  it("refuses a post from another site", async () => {
    const user = await createUser();
    asUser(user.id, "admin");
    expect((await post(good, "https://evil.test")).status).toBe(403);
    expect((await post(good, null)).status).toBe(403);
    expect(info).not.toHaveBeenCalled();
  });

  it("refuses a real path, an unknown measure, a bad value or too much", async () => {
    const user = await createUser();
    asUser(user.id, "admin");
    expect((await post({ m: [{ n: "screen", p: "/programs/97/workout", v: 1 }] })).status).toBe(400);
    expect((await post({ m: [{ n: "email", p: "/", v: 1 }] })).status).toBe(400);
    expect((await post({ m: [{ n: "screen", p: "/", v: -1 }] })).status).toBe(400);
    expect((await post({ m: [] })).status).toBe(400);
    expect((await post("not json")).status).toBe(400);
    expect((await post({ m: Array(41).fill(good.m[0]) })).status).toBe(400);
    expect((await post({ m: [{ n: "screen", p: "/", v: 1, pad: "x".repeat(9_000) }] })).status).toBe(413);
    expect(info).not.toHaveBeenCalled();
  });
});
