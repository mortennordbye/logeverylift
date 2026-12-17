// @vitest-environment jsdom
import { ImpersonationBanner } from "@/components/features/ImpersonationBanner";
import { DEMO_USER_EMAIL } from "@/lib/constants/demo";
import { getOptionalSession } from "@/lib/utils/session";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/utils/session", () => ({ getOptionalSession: vi.fn() }));

/** The DEMO pill reads the session on the server: it shows only while an admin views the demo account. */

type Session = Awaited<ReturnType<typeof getOptionalSession>>;
const session = (email: string, impersonatedBy: string | null) =>
  ({ user: { email }, session: { impersonatedBy } }) as unknown as Session;

async function renderWith(s: Session) {
  vi.mocked(getOptionalSession).mockResolvedValue(s);
  render(await ImpersonationBanner());
}

describe("ImpersonationBanner", () => {
  it("shows DEMO while an admin views the demo account", async () => {
    await renderWith(session(DEMO_USER_EMAIL, "admin-id"));
    expect(screen.getByText("DEMO")).toBeTruthy();
  });

  it("shows nothing to the demo account itself", async () => {
    await renderWith(session(DEMO_USER_EMAIL, null));
    expect(screen.queryByText("DEMO")).toBeNull();
  });

  it("shows nothing while an admin views another user", async () => {
    await renderWith(session("someone@example.com", "admin-id"));
    expect(screen.queryByText("DEMO")).toBeNull();
  });

  it("shows nothing when nobody is signed in", async () => {
    await renderWith(null);
    expect(screen.queryByText("DEMO")).toBeNull();
  });
});
