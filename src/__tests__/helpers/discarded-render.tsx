import { Suspense, startTransition, use, useState, type ReactNode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";

function Wait({ until }: { until: Promise<void> | null }) {
  if (until) use(until);
  return null;
}

/**
 * Shows `before`, then `after` the way a `router.refresh()` can bring it: in a
 * transition that React renders, throws away because something beside it is
 * not ready, and renders again. A component that writes a ref while it renders
 * keeps the write and loses the state update of the first try.
 */
export async function renderThroughDiscardedRefresh<T>(before: T, after: T, view: (value: T) => ReactNode) {
  let ready = () => {};
  const until = new Promise<void>((r) => (ready = r));
  function Host() {
    const [value, setValue] = useState({ shown: before, until: null as Promise<void> | null });
    return (
      <>
        {view(value.shown)}
        <Wait until={value.until} />
        <button onClick={() => startTransition(() => setValue({ shown: after, until }))}>Bring the refresh</button>
      </>
    );
  }
  render(
    <Suspense fallback="loading">
      <Host />
    </Suspense>,
  );
  await act(async () => void fireEvent.click(screen.getByText("Bring the refresh")));
  await act(async () => ready());
}
