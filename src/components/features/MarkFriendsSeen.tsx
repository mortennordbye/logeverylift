"use client";

import { markFriendsSeen } from "@/lib/actions/friends";
import { callAction } from "@/lib/utils/stale-bundle";
import { useEffect, useRef } from "react";

/**
 * Once the Friends page is on screen, mark what it read as seen. Runs from
 * the browser, as a Server Action, so it can refresh More's cached badge count.
 *
 * Once per visit: the save revalidates, so Next re-renders this page in its
 * answer with a new read time. Saving on each new time sent it again and
 * again for as long as the page was open.
 */
export function MarkFriendsSeen({ at }: { at: string }) {
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    void callAction(markFriendsSeen({ at })).catch(() => {});
  }, [at]);
  return null;
}
