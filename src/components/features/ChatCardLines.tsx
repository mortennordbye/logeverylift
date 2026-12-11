import type { ChatCardLines } from "@/lib/utils/coach-chat";
import { keepUnits } from "@/lib/utils/no-break";

/**
 * The extra lines of a coach chat card (docs/plans/coach-gaps.md, section
 * 6), each part on its own so another card kind can use it: the scope line,
 * the steps, the data lines and the warning box. The server builds the text.
 */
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
      {keepUnits(text)}
    </p>
  );
}

/**
 * One line per step: how long, then what to do. The label column is as wide
 * as the longest label (4.5rem to 8rem), the same in every row.
 */
export function CardSteps({ steps }: { steps: NonNullable<ChatCardLines["steps"]> }) {
  return (
    <ul className="mt-2 grid grid-cols-[fit-content(8rem)_minmax(0,1fr)] gap-x-2 text-sm" data-testid="card-steps">
      {steps.map((s, i) => (
        <li key={i} className="col-span-2 grid grid-cols-subgrid border-t border-hairline py-1.5 first:border-t-0 first:pt-0">
          <span className="min-w-[4.5rem] font-semibold">{keepUnits(s.lead)}</span>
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
