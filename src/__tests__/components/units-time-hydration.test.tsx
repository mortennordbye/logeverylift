// @vitest-environment jsdom
import { UnitsAndTimeSettings } from "@/components/features/UnitsAndTimeSettings";
import { act } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Settings, Units and time: the server (Node) and the browser have different
 * time zone lists (WebKit's is not Node's), so the list must not be in the
 * server render, or hydration fails (React #418, seen in e2e on WebKit).
 */

vi.mock("@/lib/actions/user-settings", () => ({ setDisplayUnits: vi.fn(), setTimeZone: vi.fn() }));
vi.mock("@/lib/actions/garmin", () => ({ takeGarminField: vi.fn() }));
vi.mock("@/lib/utils/stale-bundle", () => ({ callAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const props = { timeZone: "Europe/Oslo", distanceUnit: "km", swimUnit: "m", enduranceEnabled: false, sync: {} } as const;

afterEach(() => vi.restoreAllMocks());

describe("UnitsAndTimeSettings hydration", () => {
  it("hydrates with no mismatch when the browser's zone list differs from the server's", async () => {
    const spy = vi.spyOn(Intl, "supportedValuesOf");
    spy.mockReturnValue(["Europe/Oslo", "Europe/Kyiv"]);
    const html = renderToString(<UnitsAndTimeSettings {...props} />);
    spy.mockReturnValue(["Europe/Oslo", "Europe/Kiev", "Europe/Kyiv"]);
    const host = document.createElement("div");
    host.innerHTML = html;
    document.body.appendChild(host);
    const errors: unknown[] = [];
    await act(async () => {
      hydrateRoot(host, <UnitsAndTimeSettings {...props} />, { onRecoverableError: (e) => errors.push(e) });
    });
    expect(errors).toEqual([]);
    // After hydration the browser's own list is offered.
    expect([...host.querySelectorAll("option")].map((o) => o.value)).toContain("Europe/Kiev");
  });
});
