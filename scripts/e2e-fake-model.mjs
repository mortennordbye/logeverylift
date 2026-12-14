// A fake Anthropic Messages API for the coach chat's e2e specs
// (docs/plans/coach-chat-and-swap.md, B3). Started by scripts/e2e-serve.sh on
// E2E_MODEL_PORT; the app reaches it through COACH_CHAT_BASE_URL.
//
// Parallel workers share this one server, so an answer depends only on the
// request, never on which spec sent it:
// - "skip" in the message: read the next 7 days, then propose to skip the
//   first coming session, then say so.
// - "ride" in the message: read today's sessions, then propose an easy
//   40 min ride for the first planned one, for that day only.
// - "today" in the message: read today's sessions, then name them.
// - "swap <a> for <b>" in a chat opened from a session: read the session's
//   program, find exercise <b>, then propose to swap <a> for it.
// - "break" in the message: an API error.
// - anything else: one short line.
// It streams the same events the real API does, so the SDK runs as in prod.

import http from "node:http";

const port = Number(process.env.E2E_MODEL_PORT ?? 4917);
let n = 0;

function addDays(day, days) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The user's words in this turn: the last user message that is text, not tool results. */
function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "user") continue;
    if (typeof m.content === "string") return m.content;
    const text = m.content.find((b) => b.type === "text");
    if (text) return text.text;
  }
  return "";
}

/** A tool result's JSON, or null. */
function resultJson(result) {
  try {
    return JSON.parse(typeof result.content === "string" ? result.content : result.content[0].text);
  } catch {
    return null;
  }
}

/** The result of the turn's call to the named tool, or null. */
function toolResult(messages, name) {
  for (let i = 1; i < messages.length; i++) {
    const m = messages[i - 1];
    if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
    const use = m.content.find((b) => b.type === "tool_use" && b.name === name);
    const result = use && messages[i].content.find?.((b) => b.type === "tool_result" && b.tool_use_id === use.id);
    if (result) return resultJson(result);
  }
  return null;
}

/** The swap branch: get_program, find_exercises, then propose_program_edit. */
function swap(full, words, messages, asked) {
  const [, from, to] = /swap (.+?) for (.+?)[.?]?$/i.exec(words) ?? [];
  if (!asked) {
    const sessionId = Number(/planned session (\d+)/.exec(full)?.[1]);
    if (!sessionId || !from) return { text: "Open the chat from a session and name both exercises." };
    return { tool: "get_program", input: { sessionId } };
  }
  if (asked.name === "get_program") return { tool: "find_exercises", input: { query: to } };
  if (asked.name === "find_exercises") {
    const program = toolResult(messages, "get_program");
    const slot = program?.exercises?.find((e) => e.exercise.toLowerCase() === from.toLowerCase());
    const exercise = toolResult(messages, "find_exercises")?.exercises?.find((e) => e.name.toLowerCase() === to.toLowerCase());
    if (!slot || !exercise) return { text: "I could not find both exercises." };
    return {
      text: "That swap loads the back less.",
      tool: "propose_program_edit",
      input: { programId: program.programId, expectedVersion: program.version, edit: { operation: "update", programExerciseId: slot.programExerciseId, exerciseId: exercise.id }, reason: "Test coach says swap." },
    };
  }
  return null;
}

/** What to answer: text, or one tool call. */
function decide(messages) {
  const full = lastUserText(messages);
  const today = /Today is (\d{4}-\d{2}-\d{2})/.exec(full)?.[1] ?? new Date().toISOString().slice(0, 10);
  // The app puts "Today is ..." on a line of its own before the user's words.
  const words = full.replace(/^Today is [^\n]*\n\n/, "");
  const last = messages[messages.length - 1];
  const result = Array.isArray(last.content) ? last.content.find((b) => b.type === "tool_result") : null;
  const asked = result ? messages[messages.length - 2].content.find((b) => b.type === "tool_use" && b.id === result.tool_use_id) : null;
  if (/\bswap\b/i.test(words)) {
    const a = swap(full, words, messages, asked);
    if (a) return a;
  }
  if (!result) {
    if (/skip/i.test(words)) return { tool: "get_sessions", input: { from: addDays(today, 1), to: addDays(today, 7) } };
    if (/ride|today/i.test(words)) return { tool: "get_sessions", input: { from: today, to: today } };
    return { text: "Hello from the test coach." };
  }
  if (asked?.name === "get_sessions") {
    let sessions = [];
    try {
      sessions = JSON.parse(typeof result.content === "string" ? result.content : result.content[0].text).sessions ?? [];
    } catch {}
    if (/skip/i.test(words)) {
      const next = sessions.find((s) => s.state === "planned");
      if (!next) return { text: "There is nothing to skip this week." };
      return { text: "Your week is long, so rest once.", tool: "propose_skip", input: { sessionId: next.id, reason: "Test coach says rest." } };
    }
    if (/ride/i.test(words)) {
      const next = sessions.find((s) => s.state === "planned");
      if (!next) return { text: "Nothing is planned today." };
      const workout = {
        sport: "bike",
        steps: [
          { type: "warmup", end: { type: "time", seconds: 300 }, target: { metric: "power", anchor: "ftp", low: 45, high: 54 } },
          { type: "work", end: { type: "time", seconds: 1800 }, target: { metric: "power", anchor: "ftp", low: 60, high: 72 }, target2: { metric: "hr", anchor: "lthr", zone: 2 }, cadence: { low: 80, high: 90 } },
          { type: "cooldown", end: { type: "time", seconds: 300 }, target: { metric: "power", anchor: "ftp", low: 40, high: 50 } },
        ],
      };
      return { text: "An easy ride works.", tool: "propose_day_workout", input: { sessionId: next.id, workout, reason: "Test coach says ride easy." } };
    }
    const names = sessions.map((s) => s.name ?? s.label ?? s.programName ?? s.program ?? "a session");
    return { text: names.length ? `Today you have ${names.join(" and ")}.` : "Nothing is planned today." };
  }
  const answer = typeof result.content === "string" ? result.content : (result.content?.[0]?.text ?? "");
  const refused = /"error":"([^"]*)"/.exec(answer)?.[1];
  if (refused) return { text: `I could not make that card. ${refused}` };
  return { text: "I proposed it as a card." };
}

function sse(res, type, data) {
  res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
}

const server = http.createServer((req, res) => {
  if (req.method !== "POST" || !req.url.startsWith("/v1/messages")) {
    res.writeHead(404).end();
    return;
  }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const { model, messages } = JSON.parse(body);
    // "break" in the message: an API error, so the screen shows a failed answer.
    if (/break/i.test(lastUserText(messages).replace(/^Today is [^\n]*\n\n/, ""))) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "Test failure" } }));
      return;
    }
    const a = decide(messages);
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    sse(res, "message_start", {
      message: { id: `msg_fake_${++n}`, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1 } },
    });
    let index = 0;
    if (a.text) {
      sse(res, "content_block_start", { index, content_block: { type: "text", text: "" } });
      // Several deltas, so the screen shows the answer as it comes.
      for (const piece of a.text.match(/.{1,6}/gs)) sse(res, "content_block_delta", { index, delta: { type: "text_delta", text: piece } });
      sse(res, "content_block_stop", { index });
      index++;
    }
    if (a.tool) {
      sse(res, "content_block_start", { index, content_block: { type: "tool_use", id: `toolu_fake_${n}`, name: a.tool, input: {} } });
      sse(res, "content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(a.input) } });
      sse(res, "content_block_stop", { index });
    }
    sse(res, "message_delta", { delta: { stop_reason: a.tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 50 } });
    sse(res, "message_stop", {});
    res.end();
  });
});

server.listen(port, "127.0.0.1", () => console.log(`[fake-model] listening on ${port}`));
// The app server is the parent; when it goes, so does this.
const parent = process.ppid;
setInterval(() => {
  if (process.ppid !== parent) process.exit(0);
}, 2000).unref();
