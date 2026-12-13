/**
 * The part of Markdown the coach chat shows: bold (`**text**`), bullet lists
 * (`-`, `*`, `•`), numbered lists (`1.`, `1)`) and headings (`# text`, shown
 * as a bold line). Everything else stays plain text. The result is data for
 * React elements, never HTML. An unclosed `**` (an answer still streaming)
 * stays as text until its closing `**` arrives.
 */

export type ChatSpan = { text: string; bold: boolean };
export type ChatLine = ChatSpan[];
export type ChatBlock =
  | { kind: "p"; lines: ChatLine[] }
  | { kind: "ul"; items: ChatLine[] }
  | { kind: "ol"; start: number; items: ChatLine[] };

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*(\d+)[.)]\s+(.*)$/;
const HEADING = /^\s*#{1,6}\s+(.*)$/;

export function parseInline(text: string): ChatLine {
  const spans: ChatLine = [];
  let at = 0;
  for (const m of text.matchAll(/\*\*(.+?)\*\*/g)) {
    if (m.index > at) spans.push({ text: text.slice(at, m.index), bold: false });
    spans.push({ text: m[1], bold: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) spans.push({ text: text.slice(at), bold: false });
  return spans;
}

export function parseChatMarkdown(text: string): ChatBlock[] {
  const blocks: ChatBlock[] = [];
  let current: ChatBlock | null = null;
  const close = () => {
    if (current) blocks.push(current);
    current = null;
  };

  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      close();
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = NUMBERED.exec(line);
    const heading = HEADING.exec(line);
    if (bullet) {
      if (current?.kind !== "ul") {
        close();
        current = { kind: "ul", items: [] };
      }
      current.items.push(parseInline(bullet[1]));
    } else if (numbered) {
      if (current?.kind !== "ol") {
        close();
        current = { kind: "ol", start: Number(numbered[1]), items: [] };
      }
      current.items.push(parseInline(numbered[2]));
    } else if (heading) {
      close();
      blocks.push({ kind: "p", lines: [[{ text: heading[1].replaceAll("**", ""), bold: true }]] });
    } else {
      if (current?.kind !== "p") {
        close();
        current = { kind: "p", lines: [] };
      }
      current.lines.push(parseInline(line));
    }
  }
  close();
  return blocks;
}
