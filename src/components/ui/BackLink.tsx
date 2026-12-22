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

/** The longest Back is waited for: it always lands, but nothing may hang on that. */
const BACK_LANDS_MAX_MS = 1_000;

/** Resolves at the next popstate: a step back in history is done. */
function nextPopstate(): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      window.removeEventListener("popstate", done);
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(done, BACK_LANDS_MAX_MS);
    window.addEventListener("popstate", done);
  });
}

/** Resolves once the address bar shows `href`: the router has replaced this page with it. */
function urlIs(href: string): Promise<void> {
  return new Promise((resolve) => {
    const until = Date.now() + BACK_LANDS_MAX_MS;
    const check = () => {
      // The page can be gone before Back lands (a test's window is torn down).
      if (typeof window === "undefined") return resolve();
      if (window.location.pathname + window.location.search === href || Date.now() > until) resolve();
      // A timer, not a frame: frames stop while the app is in the background,
      // and the editor's writes wait on this.
      else window.setTimeout(check, 16);
    };
    check();
  });
}

/**
 * Back for a page: to where the user came from when that is in the app, else
 * to `fallback`, the page's parent. Use `BackLink` for a header; this hook is
 * for a button or a gesture.
 *
 * The name shown is read once, on mount, in a layout effect. By then the router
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
  /** Goes Back; resolves once it has landed on the page it goes to. */
  go: () => Promise<void>;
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
      // Read again at the tap: a page the router kept can be shown on a new
      // entry, and the decision of its old one would pop to the wrong page.
      // The link to the parent is a back step too: it slides back.
      if (decide({ href, label }).kind !== "pop") return markProgrammaticBack();
      e.preventDefault();
      pop();
    },
    // Read again at the call: the page may have changed its own entry since mount.
    go: () => {
      if (decide({ href, label }).kind === "pop") {
        const stepped = nextPopstate();
        pop();
        return stepped;
      }
      markProgrammaticBack();
      router.replace(href);
      return urlIs(href);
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
      // A pop opens the page before, not the fallback: load that one on press (PressPrefetch).
      data-prefetch-href={back.to}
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
