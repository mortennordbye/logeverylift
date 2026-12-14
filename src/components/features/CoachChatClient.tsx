"use client";

import { applyChatProposal, declineChatProposal, loadCoachChat, type CoachChatView } from "@/lib/actions/coach-chat";
import { CHAT_TEXT_MAX, chatCostLine, chatToolLabel, parseSse, type ChatTurnView } from "@/lib/utils/coach-chat";
import { ChatCardLinesView } from "@/components/features/ChatCardLines";
import { keepUnits } from "@/lib/utils/no-break";
import { parseChatMarkdown, type ChatLine } from "@/lib/utils/chat-markdown";
import { BackLink } from "@/components/ui/BackLink";
import { useKeyboardHeight } from "@/components/ui/use-keyboard-height";
import { callAction } from "@/lib/utils/stale-bundle";
import { ArrowLeftRight, ArrowUp, Check, Sparkles, Square } from "lucide-react";
import Link from "next/link";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";

const SUGGESTIONS = ["What is on today?", "I did another sport today", "Was last week too hard?"];

type Props = { sessionId: number | null };

/**
 * The coach chat (docs/plans/coach-chat-and-swap.md, B3). The conversation is
 * read by POST (`loadCoachChat`), so the service worker keeps no copy. A
 * message goes to the streaming route; the answer is saved on the server
 * whatever happens here, and the screen reloads it when the stream ends.
 */
export function CoachChatClient({ sessionId }: Props) {
  const [view, setView] = useState<CoachChatView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [chatId, setChatId] = useState<number | null>(null);
  const [context, setContext] = useState<{ id: number; label: string } | null>(null);
  const [turns, setTurns] = useState<ChatTurnView[]>([]);
  const [draft, setDraft] = useState("");
  const [live, setLive] = useState<{ text: string; tool: string | null } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [busyCard, setBusyCard] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement | null>(null);
  // Read again after the iOS keyboard animation; --kb-height can stay short.
  const keyboard = useKeyboardHeight(true);

  const load = useCallback(async (sid: number | null) => {
    const r = await callAction(loadCoachChat(sid ? { sessionId: sid } : {}));
    if (!r.success) {
      setLoadError(r.error);
      return;
    }
    setView(r.data);
    setChatId(r.data.chatId);
    setTurns(r.data.turns);
    if (r.data.session) setContext(r.data.session);
    setBlocked(r.data.blocked);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the first read, by POST
    void load(sessionId);
  }, [load, sessionId]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [turns, live, failed, keyboard]);

  async function send(text: string) {
    const body = text.trim();
    // Before the chat has loaded, a message would go out without its session, and the load would replace it.
    if (!body || live || !view) return;
    setDraft("");
    setFailed(null);
    setTurns((t) => [...t, { id: -Date.now(), role: "user", text: body, status: "done", proposals: [] }]);
    setLive({ text: "", tool: null });
    const ctrl = new AbortController();
    abort.current = ctrl;
    let sentChat = chatId;
    try {
      const res = await fetch("/api/coach/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: body, ...(chatId ? { chatId } : {}), ...(!chatId && context ? { plannedSessionId: context.id } : {}) }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) {
        const err = (await res.json().catch(() => null)) as { error?: string; refused?: string } | null;
        setLive(null);
        setTurns((t) => t.slice(0, -1));
        if (res.status === 429) setBlocked(err?.error ?? "The coach chat is closed for now.");
        else setFailed(err?.error ?? "The coach could not answer.");
        if (res.status !== 429) setDraft(body);
        return;
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const parsed = parseSse(buffer + value);
        buffer = parsed.rest;
        for (const ev of parsed.events) {
          const d = ev.data as { chatId?: number; delta?: string; name?: string };
          if (ev.event === "turn" && d.chatId) sentChat = d.chatId;
          if (ev.event === "text" && d.delta) setLive((l) => (l ? { text: l.text + d.delta, tool: null } : l));
          if (ev.event === "tool" && d.name) setLive((l) => (l ? { ...l, tool: chatToolLabel(d.name!) } : l));
          if (ev.event === "error") setFailed("The coach could not answer.");
        }
      }
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) setFailed("The coach could not answer.");
    } finally {
      abort.current = null;
    }
    // The saved conversation is the truth: read it back with the cards and the cost.
    setLive(null);
    const r = await callAction(loadCoachChat({}));
    if (r.success && (sentChat == null || r.data.chatId === sentChat)) {
      setView(r.data);
      setChatId(r.data.chatId);
      setTurns(r.data.turns);
    }
  }

  function retry() {
    const lastUser = [...turns].reverse().find((t) => t.role === "user");
    if (lastUser) void send(lastUser.text);
  }

  function newChat() {
    if (live) return;
    setChatId(null);
    setTurns([]);
    setContext(null);
    setFailed(null);
  }

  async function decide(turnId: number, index: number, apply: boolean) {
    const key = `${turnId}:${index}`;
    setBusyCard(key);
    const r = await callAction((apply ? applyChatProposal : declineChatProposal)({ turnId, index }));
    setBusyCard(null);
    const outcome = r.success ? r.data.outcome : { status: "refused" as const, why: r.error };
    setTurns((all) =>
      all.map((t) => (t.id === turnId ? { ...t, proposals: t.proposals.map((p, i) => (i === index ? { ...p, outcome } : p)) } : t)),
    );
  }

  const last = turns.at(-1);
  // The last message has no answer: the saved answer failed, or the request never got one.
  const lastFailed = last?.role === "assistant" && last.status === "failed";
  const canRetry = !live && !blocked && (lastFailed || (failed !== null && last?.role === "user"));

  return (
    <>
      <div className="flex shrink-0 items-center border-b border-hairline px-4 pb-1 pt-6">
        <div className="flex min-w-0 flex-1">
          <BackLink fallback={{ href: "/more/ai-coach", label: "AI coach" }} />
        </div>
        <h1 className="text-[17px] font-semibold">Coach</h1>
        <div className="flex flex-1 justify-end">
          <button type="button" onClick={newChat} disabled={!!live || !!blocked || (turns.length === 0 && !failed)} className="-mr-2 min-h-11 px-2 text-sm font-medium text-primary active:opacity-60 disabled:opacity-40">
            New chat
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-4" data-testid="coach-chat-log">
        <div className="mt-auto flex flex-col gap-4">
          {context && (
            <span className="text-sm font-medium text-muted-foreground" data-testid="coach-chat-context">
              {context.label}
            </span>
          )}
          {loadError && (
            <p role="alert" className="text-sm text-destructive">
              {loadError}
            </p>
          )}
          {view && turns.length === 0 && !live && (
            <div className="flex flex-col gap-2.5">
              <p className="pb-1.5 text-[15px] leading-relaxed text-muted-foreground">
                Ask about your plan, a session or how a week went. The coach reads your plan, Garmin and memory. It can
                propose changes. Nothing changes until you tap Apply.
              </p>
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => void send(s)}
                  disabled={!!blocked}
                  className="flex min-h-11 items-center rounded-full border border-hairline bg-card px-4 text-left text-[15px] active:opacity-70 disabled:opacity-40"
                >
                  {s}
                </button>
              ))}
            </div>
          )}

          {turns.map((t) =>
            t.role === "user" ? (
              <p key={t.id} className="max-w-[80%] self-end whitespace-pre-wrap rounded-[18px] rounded-br-[4px] bg-primary px-3.5 py-2.5 text-base text-primary-foreground">
                {t.text}
              </p>
            ) : (
              <div key={t.id} className="flex flex-col gap-2.5" data-testid="coach-chat-answer">
                <CoachName />
                {t.text && <CoachText text={t.text} />}
                {t.status === "failed" && <p className="text-sm text-muted-foreground">{t.text ? "This answer was cut off." : "The coach could not answer."}</p>}
                {t.proposals.map((p, i) => (
                  <ProposalCard key={i} p={p} busy={busyCard === `${t.id}:${i}`} onDecide={(apply) => void decide(t.id, i, apply)} />
                ))}
              </div>
            ),
          )}

          {live && (
            <div className="flex flex-col gap-2" data-testid="coach-chat-live">
              <CoachName />
              {live.text && <CoachText text={live.text} />}
              {(live.tool || !live.text) && (
                <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                  <span className="flex gap-[3px]" aria-hidden>
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-muted-foreground" />
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-muted-foreground [animation-delay:150ms]" />
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-muted-foreground [animation-delay:300ms]" />
                  </span>
                  {live.tool ?? "Thinking"}
                </p>
              )}
            </div>
          )}

          {failed && !lastFailed && (
            <p role="alert" className="text-sm text-muted-foreground">
              {failed}
            </p>
          )}
          {canRetry && (
            <button type="button" onClick={retry} className="min-h-11 self-start rounded-xl bg-muted px-3.5 text-sm font-semibold active:opacity-70">
              Try again
            </button>
          )}
          <div ref={bottom} />
        </div>
      </div>

      <div
        className="shrink-0 border-t border-hairline px-3 pt-2"
        // An open keyboard covers the bottom nav, so the field sits just above the keyboard.
        style={{ paddingBottom: keyboard > 0 ? `${keyboard + 8}px` : "calc(4.75rem + env(safe-area-inset-bottom, 0px))" }}
      >
        {blocked ? (
          <p role="status" className="px-1 pb-1 text-[15px] leading-relaxed" data-testid="coach-chat-blocked">
            {blocked}
          </p>
        ) : (
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void send(draft);
            }}
          >
            <label className="flex min-h-11 flex-1 items-center rounded-[22px] border border-hairline bg-card px-4">
              <span className="sr-only">Message</span>
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send(draft);
                  }
                }}
                rows={1}
                maxLength={CHAT_TEXT_MAX}
                placeholder="Message the coach"
                className="max-h-32 flex-1 resize-none bg-transparent py-2.5 text-base outline-none [field-sizing:content]"
              />
            </label>
            {live ? (
              <button type="button" onClick={() => abort.current?.abort()} aria-label="Stop" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-muted active:opacity-70">
                <Square className="h-4 w-4 fill-current" />
              </button>
            ) : (
              <button type="submit" aria-label="Send" disabled={!draft.trim() || !view} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground active:opacity-70 disabled:opacity-40">
                <ArrowUp className="h-5 w-5" />
              </button>
            )}
          </form>
        )}
        {view && (
          <p className="px-1 pt-2 text-xs text-muted-foreground" data-testid="coach-chat-cost">
            {live ? "The answer is saved even if you leave this screen." : chatCostLine(view.cost.spent, view.cost.limit)}
          </p>
        )}
      </div>
    </>
  );
}

/** A coach answer: paragraphs, lists and bold parts (src/lib/utils/chat-markdown.ts), never HTML. */
function CoachText({ text }: { text: string }) {
  const line = (spans: ChatLine) => spans.map((s, i) => (s.bold ? <strong key={i} className="font-semibold">{s.text}</strong> : s.text));
  return (
    <div className="flex flex-col gap-2.5 text-base leading-relaxed">
      {parseChatMarkdown(text).map((b, i) =>
        b.kind === "p" ? (
          <p key={i}>
            {b.lines.map((l, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {line(l)}
              </Fragment>
            ))}
          </p>
        ) : b.kind === "ul" ? (
          <ul key={i} className="flex list-disc flex-col gap-1 pl-5">
            {b.items.map((l, j) => <li key={j}>{line(l)}</li>)}
          </ul>
        ) : (
          <ol key={i} start={b.start} className="flex list-decimal flex-col gap-1 pl-5">
            {b.items.map((l, j) => <li key={j}>{line(l)}</li>)}
          </ol>
        ),
      )}
    </div>
  );
}

function CoachName() {
  return (
    <span className="flex items-center gap-1.5 text-[13px] font-semibold text-muted-foreground">
      <Sparkles className="h-[15px] w-[15px]" aria-hidden />
      Coach
    </span>
  );
}

function ProposalCard({ p, busy, onDecide }: { p: ChatTurnView["proposals"][number]; busy: boolean; onDecide: (apply: boolean) => void }) {
  const o = p.outcome;
  const caption = !o ? "Proposed change" : o.status === "applied" ? "Applied" : o.status === "refused" ? "Could not apply" : "Not applied";
  return (
    <div className="rounded-widget bg-widget p-3.5 ring-1 ring-inset ring-hairline" data-testid="coach-chat-card">
      <span className={`flex items-center gap-1.5 text-[13px] font-semibold ${o?.status === "applied" ? "text-pos" : "text-muted-foreground"}`}>
        {!o && <ArrowLeftRight className="h-[15px] w-[15px]" aria-hidden />}
        {o?.status === "applied" && <Check className="h-[15px] w-[15px]" aria-hidden />}
        {caption}
      </span>
      <p className={`mt-1.5 text-[15px] font-semibold ${o && o.status !== "applied" && o.status !== "refused" ? "text-muted-foreground" : ""}`}>{keepUnits(p.title)}</p>
      {p.detail && (!o || o.status === "applied") && <p className="mt-0.5 text-sm">{p.detail}</p>}
      {p.lines && (!o || o.status === "applied") && <ChatCardLinesView lines={p.lines} />}
      {(!o || o.status === "refused") && (
        <p className="mt-1.5 text-sm text-muted-foreground" data-testid="card-reason">
          <span className="font-semibold text-foreground">Why</span> <span>{keepUnits(p.reason)}</span>
        </p>
      )}
      {o?.status === "refused" && (
        <p role="alert" className="mt-0.5 text-sm">
          {keepUnits(o.why)}
        </p>
      )}
      {o?.status === "applied" && (
        <div className="-mb-2 mt-0.5 flex justify-end">
          <Link href="/more/assistants/changes" className="flex min-h-11 items-center text-sm text-primary active:opacity-60">
            Undo in Changes
          </Link>
        </div>
      )}
      {!o && (
        <div className="mt-3 flex gap-2">
          <button type="button" disabled={busy} onClick={() => onDecide(false)} className="min-h-11 flex-1 rounded-xl bg-muted text-sm font-semibold active:opacity-80 disabled:opacity-50">
            No
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onDecide(true)}
            className="min-h-11 flex-1 rounded-xl bg-primary text-sm font-semibold text-primary-foreground active:opacity-80 disabled:opacity-50"
          >
            {busy ? "Saving…" : "Apply"}
          </button>
        </div>
      )}
    </div>
  );
}
