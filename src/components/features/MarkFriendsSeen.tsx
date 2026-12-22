"use client";

import { markFriendsSeen } from "@/lib/actions/friends";
import { callAction } from "@/lib/utils/stale-bundle";
import { useEffect, useRef } from "react";

/**
 * Once the Friends page is on screen, mark what it read as seen. Runs from
 * the browser, as a Server Action, so it can refresh More's cached badge count.
 *
 * Once per `shown`, the nudges and reactions on the page: the save
 * revalidates, so Next re-renders this page in its answer with a new read
 * time. Saving on each new time sent it again and again for as long as the
 * page was open. Saving once per visit left a reaction unseen when the page
 * opened as the router had kept it, from before the reaction.
 */
export function MarkFriendsSeen({ at, shown }: { at: string; shown: string }) {
  const sent = useRef<string | null>(null);
  useEffect(() => {
    if (sent.current === shown) return;
    sent.current = shown;
    void callAction(markFriendsSeen({ at })).catch(() => {});
  }, [at, shown]);
  return null;
}
