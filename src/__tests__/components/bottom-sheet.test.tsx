// @vitest-environment jsdom
import { BottomSheet } from "@/components/ui/BottomSheet";
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * BottomSheet's enter and exit. The slide is CSS (`.sheet-panel` and
 * `.sheet-backdrop` in globals.css); these tests read the `data-state`
 * and check the sheet stays mounted, showing what it showed, until its slide
 * out ends.
 */

afterEach(() => vi.useRealTimers());

function Sheet({ open, name }: { open: boolean; name: string | null }) {
  return (
    <BottomSheet open={open} onClose={() => {}}>
      {name && <p>{name}</p>}
    </BottomSheet>
  );
}

/** A `transitionend` of `propertyName` on `el`. jsdom has no TransitionEvent, so the field is set by hand. */
function endSlide(el: Element, propertyName = "transform") {
  const event = new Event("transitionend", { bubbles: true });
  Object.defineProperty(event, "propertyName", { value: propertyName });
  act(() => {
    el.dispatchEvent(event);
  });
}

const backdrop = (c: HTMLElement) => c.querySelector<HTMLElement>(".sheet-backdrop");

describe("BottomSheet", () => {
  it("renders nothing while closed", () => {
    const { container } = render(<Sheet open={false} name="Weight" />);
    expect(container.innerHTML).toBe("");
  });

  it("mounts below the screen and then moves up, so the move is a transition", () => {
    const { container, rerender } = render(<Sheet open={false} name="Weight" />);
    const seen: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const r of records) seen.push(`${r.oldValue}>${(r.target as HTMLElement).dataset.state}`);
    });
    observer.observe(container, { subtree: true, attributes: true, attributeFilter: ["data-state"], attributeOldValue: true });
    rerender(<Sheet open name="Weight" />);
    const records = observer.takeRecords();
    observer.disconnect();
    for (const r of records) seen.push(`${r.oldValue}>${(r.target as HTMLElement).dataset.state}`);

    expect(seen).toContain("start>open");
    expect(screen.getByRole("dialog").dataset.state).toBe("open");
    expect(backdrop(container)!.dataset.state).toBe("open");
  });

  it("stays mounted while it slides out, showing what it showed, and goes when the slide and the fade end", () => {
    const { container, rerender } = render(<Sheet open name="Weight" />);
    // Callers often clear the sheet's data in the same render as `open`.
    rerender(<Sheet open={false} name={null} />);

    const dialog = screen.getByRole("dialog");
    expect(dialog.dataset.state).toBe("closing");
    expect(backdrop(container)!.dataset.state).toBe("closing");
    expect(dialog.textContent).toBe("Weight");

    // A transition inside the sheet, or of another property, is not the end of the slide.
    endSlide(dialog.querySelector("p")!);
    endSlide(dialog, "margin-bottom");
    expect(screen.queryByRole("dialog")).not.toBeNull();

    // Both the slide and the backdrop's fade end first: with reduced motion
    // the slide is instant but the fade is not.
    endSlide(dialog);
    expect(screen.queryByRole("dialog")).not.toBeNull();
    endSlide(backdrop(container)!, "opacity");
    expect(container.innerHTML).toBe("");
  });

  it("reopened while it closes, turns back with the same elements", () => {
    const { rerender } = render(<Sheet open name="Weight" />);
    const dialog = screen.getByRole("dialog");
    rerender(<Sheet open={false} name="Weight" />);
    rerender(<Sheet open name="Reps" />);

    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(dialog.dataset.state).toBe("open");
    expect(dialog.textContent).toBe("Reps");
    // An end event of the interrupted close does not take it away.
    endSlide(dialog);
    expect(screen.queryByRole("dialog")).not.toBeNull();
  });

  it("goes after the slide's time when no slide ran", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<Sheet open name="Weight" />);
    rerender(<Sheet open={false} name="Weight" />);
    act(() => vi.advanceTimersByTime(300));
    expect(screen.queryByRole("dialog")).not.toBeNull();
    act(() => vi.advanceTimersByTime(100));
    expect(container.innerHTML).toBe("");
  });
});
