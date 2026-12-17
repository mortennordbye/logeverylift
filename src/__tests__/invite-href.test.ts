import { inviteHref } from "@/lib/utils/invite-href";
import { describe, expect, it } from "vitest";

describe("inviteHref", () => {
  it("adds the invite token and share ref of the page, trimmed, after the link's own query", () => {
    const params = new URLSearchParams("token=%20abc%20&ref=x_Y-1&lang=no");
    expect(inviteHref("/signup", params)).toBe("/signup?token=abc&ref=x_Y-1");
    expect(inviteHref("/welcome?lang=no", params)).toBe("/welcome?lang=no&token=abc&ref=x_Y-1");
  });

  it("leaves the link as it is without an invite", () => {
    expect(inviteHref("/signup", new URLSearchParams())).toBe("/signup");
    expect(inviteHref("/welcome", new URLSearchParams("token=%20%20"))).toBe("/welcome");
  });
});
