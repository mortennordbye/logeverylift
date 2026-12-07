/**
 * The coach chat's message route (docs/plans/coach-chat-and-swap.md, B2,
 * step 3). A route handler, not a Server Action: the answer streams as
 * server-sent events (turn, text, tool, done, error), with a keep-alive
 * comment every few seconds so a proxy keeps the connection open.
 *
 * The middleware lets this path through, so the checks are here: 401 when
 * logged out, 403 for an account without the coach, 403 for a request from
 * another site (the Origin header must match the host).
 *
 * The answer is saved whatever happens to the connection: a user who closes
 * the screen finds it there when they come back.
 */

import { coachAllowed } from "@/lib/coach/access";
import { chatClient, runChatTurn, startChatTurn } from "@/lib/coach/chat";
import { CHAT_KEEPALIVE_MS, CHAT_TEXT_MAX, chatRequestProblem, sseEvent } from "@/lib/utils/coach-chat";
import { getOptionalSession } from "@/lib/utils/session";
import { z } from "zod";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bodySchema = z.object({
  text: z.string().trim().min(1).max(CHAT_TEXT_MAX),
  chatId: z.number().int().positive().optional(),
  plannedSessionId: z.number().int().positive().optional(),
});

export async function POST(request: Request): Promise<Response> {
  const session = await getOptionalSession();
  const problem = chatRequestProblem({
    loggedIn: Boolean(session),
    allowed: coachAllowed(session?.user.role),
    origin: request.headers.get("origin"),
    host: request.headers.get("x-forwarded-host") ?? request.headers.get("host"),
  });
  if (problem) return Response.json({ error: problem.error }, { status: problem.status });

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid input" }, { status: 400 });
  const client = chatClient();
  if (!client) return Response.json({ error: "The coach chat is not on for this account." }, { status: 403 });

  const turn = await startChatTurn({ userId: session!.user.id, ...parsed.data });
  if ("refused" in turn) {
    const status = turn.refused === "not_found" ? 404 : 429;
    return Response.json({ error: turn.message, refused: turn.refused }, { status });
  }

  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const send = (chunk: string) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          open = false; // The user left; the answer is still saved.
        }
      };
      const ping = setInterval(() => send(": ping\n\n"), CHAT_KEEPALIVE_MS);
      send(sseEvent("turn", { chatId: turn.chatId, turnId: turn.turnId }));
      const result = await runChatTurn(turn, client, {
        onText: (delta) => send(sseEvent("text", { delta })),
        onTool: (name) => send(sseEvent("tool", { name })),
      });
      clearInterval(ping);
      if (result.status === "done") send(sseEvent("done", { turnId: turn.turnId, text: result.text, proposals: result.proposals }));
      else send(sseEvent("error", { turnId: turn.turnId, error: "The coach could not answer. Try again." }));
      if (open) controller.close();
    },
  });

  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
