import { parseChatMarkdown, parseInline } from "@/lib/utils/chat-markdown";
import { describe, expect, it } from "vitest";

const plain = (text: string) => ({ text, bold: false });
const bold = (text: string) => ({ text, bold: true });

describe("parseInline", () => {
  it("marks **text** as bold", () => {
    expect(parseInline("Sov **godt** i natt")).toEqual([plain("Sov "), bold("godt"), plain(" i natt")]);
  });

  it("keeps an unclosed ** as text while the answer streams", () => {
    expect(parseInline("**Eksamen eller")).toEqual([plain("**Eksamen eller")]);
  });

  it("returns plain text without markers unchanged", () => {
    expect(parseInline("Rest today.")).toEqual([plain("Rest today.")]);
  });
});

describe("parseChatMarkdown", () => {
  it("splits paragraphs, bullet lists and bold lead-ins", () => {
    const text = [
      "Du er uthvilt. HRV er over normalen.",
      "",
      "**Hva slags prøve er det?**",
      "- **Eksamen:** Sov godt.",
      "- **Fysisk test:** Hopp over knebøyen.",
    ].join("\n");
    expect(parseChatMarkdown(text)).toEqual([
      { kind: "p", lines: [[plain("Du er uthvilt. HRV er over normalen.")]] },
      { kind: "p", lines: [[bold("Hva slags prøve er det?")]] },
      {
        kind: "ul",
        items: [
          [bold("Eksamen:"), plain(" Sov godt.")],
          [bold("Fysisk test:"), plain(" Hopp over knebøyen.")],
        ],
      },
    ]);
  });

  it("keeps line breaks inside a paragraph", () => {
    expect(parseChatMarkdown("Line one\nLine two")).toEqual([{ kind: "p", lines: [[plain("Line one")], [plain("Line two")]] }]);
  });

  it("makes a numbered list and keeps its first number", () => {
    expect(parseChatMarkdown("2. Ride easy\n3) Lift light")).toEqual([
      { kind: "ol", start: 2, items: [[plain("Ride easy")], [plain("Lift light")]] },
    ]);
  });

  it("accepts * and • bullets", () => {
    expect(parseChatMarkdown("* One\n• Two")).toEqual([{ kind: "ul", items: [[plain("One")], [plain("Two")]] }]);
  });

  it("shows a heading as a bold line of its own", () => {
    expect(parseChatMarkdown("## Plan for **Tuesday**\nRide easy.")).toEqual([
      { kind: "p", lines: [[bold("Plan for Tuesday")]] },
      { kind: "p", lines: [[plain("Ride easy.")]] },
    ]);
  });

  it("does not take a bold line for a bullet", () => {
    expect(parseChatMarkdown("**Note** this")).toEqual([{ kind: "p", lines: [[bold("Note"), plain(" this")]] }]);
  });

  it("starts a paragraph after a list", () => {
    expect(parseChatMarkdown("- One\nAfter")).toEqual([
      { kind: "ul", items: [[plain("One")]] },
      { kind: "p", lines: [[plain("After")]] },
    ]);
  });

  it("gives nothing for empty text", () => {
    expect(parseChatMarkdown("\n\n")).toEqual([]);
  });
});
