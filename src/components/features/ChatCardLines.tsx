import type { ChatCardLines } from "@/lib/utils/coach-chat";

/**
 * The extra lines of a coach chat card (docs/plans/coach-gaps.md, section
 * 6), each part on its own so another card kind can use it: the scope line,
 * the steps, the data lines and the warning box. The server builds the text.
 */
const UNIT_AFTER_NUMBER = /(\d) (?=(?:W|bpm|rpm|min|s|m|km|kg|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b)/g;

/**
 * The text with a no-break space after each number that a unit or month follows, so "40 min"
 * never splits over two lines, a no-break hyphen in a range ("80-90"), and a no-break space
 * before each middle dot, so no line starts with one.
 */
export function keepUnits(text: string): string {
  return text.replace(UNIT_AFTER_NUMBER, "$1\u00a0").replace(/(\d)-(?=\d)/g, "$1\u2011").replaceAll(" · ", "\u00a0· ");
}

export function ChatCardLinesView({ lines }: { lines: ChatCardLines }) {
  return (
    <>
      {lines.scope && <CardScope text={lines.scope} />}
      {lines.steps?.length ? <CardSteps steps={lines.steps} /> : null}
      {lines.data?.length ? <CardData lines={lines.data} /> : null}
      {lines.warning && <CardWarning label={lines.warning.label} text={lines.warning.text} />}
    </>
  );
}

/** What the change reaches: "This day only. The program and other days stay." */
export function CardScope({ text }: { text: string }) {
  return (
    <p className="mt-1 text-[13px] font-semibold" data-testid="card-scope">
      {text}
    </p>
  );
}

/** One line per step: how long, then what to do. */
export function CardSteps({ steps }: { steps: NonNullable<ChatCardLines["steps"]> }) {
  return (
    <ul className="mt-2 text-sm" data-testid="card-steps">
      {steps.map((s, i) => (
        <li key={i} className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-2 border-t border-hairline py-1.5 first:border-t-0 first:pt-0">
          <span className="font-semibold">{keepUnits(s.lead)}</span>
          <span className="break-words">{keepUnits(s.text)}</span>
        </li>
      ))}
    </ul>
  );
}

/** The data a change rests on: which thresholds, and the time against the plan. */
export function CardData({ lines }: { lines: string[] }) {
  return (
    <div className="mt-1.5 flex flex-col gap-0.5 text-[13px]" data-testid="card-data">
      {lines.map((l, i) => (
        <p key={i}>{keepUnits(l)}</p>
      ))}
    </div>
  );
}

/** A conflict in the data, with the numbers. */
export function CardWarning({ label, text }: { label: string; text: string }) {
  return (
    <p className="mt-2 mb-1 rounded-[10px] bg-destructive/10 px-2.5 py-1.5 text-[13px]" data-testid="card-warning">
      <span className="font-semibold text-destructive">{label}</span> {keepUnits(text)}
    </p>
  );
}
