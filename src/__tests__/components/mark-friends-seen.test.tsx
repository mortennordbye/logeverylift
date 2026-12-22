// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const markFriendsSeen = vi.fn<(data: unknown) => Promise<{ success: true; data: undefined }>>(() =>
  Promise.resolve({ success: true, data: undefined }),
);
vi.mock("@/lib/actions/friends", () => ({ markFriendsSeen: (data: unknown) => markFriendsSeen(data) }));

import { MarkFriendsSeen } from "@/components/features/MarkFriendsSeen";

describe("MarkFriendsSeen", () => {
  beforeEach(() => markFriendsSeen.mockClear());

  it("saves once per visit, though the save's own refresh brings a new read time", () => {
    // The save revalidates, Next re-renders the Friends page in its answer, and
    // the page reads the time again. Saving on each new time sent the save
    // again and again for as long as the page was open.
    const { rerender } = render(<MarkFriendsSeen at="2026-12-13T12:00:00.000001Z" shown=";7" />);
    rerender(<MarkFriendsSeen at="2026-12-13T12:00:00.200001Z" shown=";7" />);
    rerender(<MarkFriendsSeen at="2026-12-13T12:00:00.400001Z" shown=";7" />);
    expect(markFriendsSeen).toHaveBeenCalledTimes(1);
    expect(markFriendsSeen).toHaveBeenCalledWith({ at: "2026-12-13T12:00:00.000001Z" });
  });

  it("saves again when a page kept from before a reaction comes back with it", () => {
    const { rerender } = render(<MarkFriendsSeen at="2026-12-13T12:00:00Z" shown=";" />);
    rerender(<MarkFriendsSeen at="2026-12-13T12:04:00Z" shown=";7" />);
    expect(markFriendsSeen).toHaveBeenLastCalledWith({ at: "2026-12-13T12:04:00Z" });
    rerender(<MarkFriendsSeen at="2026-12-13T12:04:01Z" shown=";7" />);
    expect(markFriendsSeen).toHaveBeenCalledTimes(2);
  });
});
