"use client";

import { type BackDecision, type BackTarget, planLeave, resolveBack, returnsByPop } from "@/lib/utils/back-nav";
import { readPrevEntries, readPrevEntry } from "@/lib/utils/nav-history";
import { markProgrammaticBack } from "@/lib/utils/nav-intent";
import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type MouseEvent, useLayoutEffect, useState } from "react";

function decide(fallback: BackTarget): BackDecision {
  return resolveBack(readPrevEntry(), window.location.pathname + window.location.search, fallback);
}

/**
 * Back for a page: to where the user came from when that is in the app, else
 * to `fallback`, the page's parent. Use `BackLink` for a header; this hook is
 * for a button or a gesture.
 *
 * The decision is read once, on mount, in a layout effect. By then the router
 * has written this page's history entry (it does so in an insertion effect of
 * the same commit), and it is still before paint, so a client navigation never
 * shows the wrong name. The server and the hydrating client render the
 * fallback, so after a reload of a deep page the name can change once.
 */
export function useBack(fallback: BackTarget): {
  label: string;
  /** Where Back goes: the page before when it pops, else the fallback. */
  to: string;
  onClick: (e: MouseEvent) => void;
  go: () => void;
} {
  const router = useRouter();
  const [decision, setDecision] = useState<BackDecision & { to: string }>({ kind: "link", ...fallback, to: fallback.href });
  const { href, label } = fallback;

  useLayoutEffect(() => {
    const d = decide({ href, label });
    // eslint-disable-next-line react-hooks/set-state-in-effect -- history.state is unavailable at SSR render; the first client render must match the server HTML
    setDecision({ ...d, to: d.kind === "pop" ? (readPrevEntry() ?? href) : href });
  }, [href, label]);

  const pop = () => {
    markProgrammaticBack();
    router.back();
  };

  return {
    label: decision.label,
    to: decision.to,
    onClick: (e) => {
      // The link to the parent is a back step too: it slides back.
      if (decision.kind !== "pop") return markProgrammaticBack();
      e.preventDefault();
      pop();
    },
    // Read again at the call: the page may have changed its own entry since mount.
    go: () => {
      if (decide({ href, label }).kind === "pop") pop();
      else {
        markProgrammaticBack();
        router.replace(href);
      }
    },
  };
}

/**
 * The "< Name" header control. Renders a real link to the fallback.
 *
 * The link replaces, as `go()` does. A push would tag the parent's entry with
 * this page, and the parent's own Back would pop straight back down here: a
 * deep link to a child, then Back, Back, looped between the two forever.
 */
export function BackLink({ fallback }: { fallback: BackTarget }) {
  const back = useBack(fallback);
  return (
    <Link
      href={fallback.href}
      replace
      onClick={back.onClick}
      // Spoken as "Back to More", not just "More", which is also the tab's name.
      aria-label={`Back to ${back.label}`}
      data-testid="back-link"
      className="flex items-center gap-0.5 text-primary active:opacity-70 -ml-1 min-h-[44px] min-w-0"
    >
      <ChevronLeft className="w-5 h-5 shrink-0" />
      <span className="text-sm font-medium truncate max-w-[60vw]">{back.label}</span>
    </Link>
  );
}

/**
 * The label alone, for a loading skeleton that stands in for a page's header.
 * Without a fallback it says "Back" where there is nothing to go back to.
 */
export function BackLabel({ fallback = { href: "", label: "Back" } }: { fallback?: BackTarget }) {
  const back = useBack(fallback);
  return <>{back.label}</>;
}

/**
 * Leaves a form or a deleted page for `target`. When the page before is the
 * target, pops back to it; otherwise replaces this entry with the target and
 * refreshes it.
 *
 * The pop needs no refresh: the Server Action's `revalidatePath` has already
 * marked the page stale, and it comes back with the change (e2e/back-nav.spec.ts,
 * a season edit and a session delete). A refresh fired on the popstate raced
 * the router's traverse and refetched the deleted page, which threw.
 */
export function useReturnTo(): (target: string) => void {
  const router = useRouter();
  return (target) => {
    if (returnsByPop(readPrevEntry(), target)) {
      markProgrammaticBack();
      router.back();
    } else {
      markProgrammaticBack();
      router.replace(target);
      router.refresh();
    }
  };
}

/**
 * Leaves a record that was just deleted for `target`, stepping back past every
 * page of it in history (`planLeave`), so neither Back nor the edge swipe can
 * reach a deleted page. `deleted` are the record's page paths.
 */
export function useLeaveDeleted(): (target: string, deleted: string[]) => void {
  const router = useRouter();
  return (target, deleted) => {
    const plan = planLeave(readPrevEntries(), target, deleted);
    if (plan.kind === "replace") {
      markProgrammaticBack();
      router.replace(target);
      router.refresh();
      return;
    }
    if (plan.kind === "popThenReplace") {
      // Lands on the deleted record's oldest page; swap it for the target.
      window.addEventListener("popstate", () => router.replace(target), { once: true });
    }
    markProgrammaticBack();
    window.history.go(-plan.steps);
  };
}
