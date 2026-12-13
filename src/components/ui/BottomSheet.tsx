"use client";
import { useKeyboardHeight } from "@/components/ui/use-keyboard-height";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

const SheetCloseContext = createContext<(() => void) | undefined>(undefined);

/** The open sheet's close function, for a close button inside it; undefined outside a sheet. */
export const useSheetClose = () => useContext(SheetCloseContext);

type Props = {
  open: boolean;
  onClose?: () => void;
  children: React.ReactNode;
  blur?: boolean;
};

/** The panel's slide, as `.sheet-panel` in globals.css. */
const SHEET_MS = 280;

/**
 * A closed sheet stays mounted while it animates out, and looks gone well before
 * that ends, so it lets go of the screen early or a tap on what is behind it does
 * nothing. Not at once: the second tap of a double tap on Done would land there.
 */
const RELEASE_TAPS_MS = 150;

export function BottomSheet({ open, onClose, children, blur = false }: Props) {
  const backdropRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // Mounted from open until the close slide ends.
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  // The sheet mounts below the screen and is moved up one commit later, which
  // is what makes the move a transition. Reopened mid-close it is already in
  // place, and turns back from where it is.
  const [entered, setEntered] = useState(false);
  const state = !entered ? "start" : open ? "open" : "closing";

  useLayoutEffect(() => {
    if (!mounted || !open || entered) return;
    // Resolve the start position's style first, or the browser sees only the
    // end position and there is nothing to transition from.
    panelRef.current?.getBoundingClientRect();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the move up has to come after the start position is styled
    setEntered(true);
  }, [mounted, open, entered]);

  // Removed when both the panel's slide and the backdrop's fade have ended
  // (onTransitionEnd below): with reduced motion the slide is instant but the
  // fade is not. The timer is for a close that starts no transition: closed
  // before the sheet ever moved.
  const endedRef = useRef(new Set<"panel" | "backdrop">());
  const ended = (part: "panel" | "backdrop", e: React.TransitionEvent) => {
    // Transitions inside the sheet bubble up here too.
    if (open || e.target !== e.currentTarget) return;
    if (e.propertyName !== (part === "panel" ? "transform" : "opacity")) return;
    endedRef.current.add(part);
    if (endedRef.current.size < 2) return;
    setMounted(false);
    setEntered(false);
  };
  useEffect(() => {
    if (open) endedRef.current.clear();
  }, [open]);
  useEffect(() => {
    if (open || !mounted) return;
    const timer = setTimeout(() => {
      setMounted(false);
      setEntered(false);
    }, SHEET_MS + 100);
    return () => clearTimeout(timer);
  }, [open, mounted]);

  // While it closes, the sheet shows what it showed when it was last open:
  // callers often clear the content's data in the same render as `open`.
  /* eslint-disable react-hooks/refs */
  const lastOpenChildren = useRef(children);
  if (open) lastOpenChildren.current = children;
  const content = open ? children : lastOpenChildren.current;
  /* eslint-enable react-hooks/refs */

  useEffect(() => {
    const setPointerEvents = (value: string) => {
      for (const el of [backdropRef.current, panelRef.current]) {
        if (el) el.style.pointerEvents = value;
      }
    };
    if (open) {
      // Reopened mid-close, these are the same elements.
      setPointerEvents("");
      return;
    }
    const timer = setTimeout(() => setPointerEvents("none"), RELEASE_TAPS_MS);
    return () => clearTimeout(timer);
  }, [open]);

  // Escape closes the sheet, as a tap on the backdrop does.
  useEffect(() => {
    if (!open || !onClose) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose!();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // The sheet lifts above the keyboard.
  const kbHeight = useKeyboardHeight(open);

  if (!mounted) return null;
  return (
    <>
      <div
        ref={backdropRef}
        data-state={state}
        className={`sheet-backdrop fixed inset-0 z-50 ${
          blur ? "bg-background/80 backdrop-blur-sm" : "bg-black/50"
        }`}
        onClick={onClose}
        onTransitionEnd={(e) => ended("backdrop", e)}
      />
      <div
        ref={panelRef}
        data-state={state}
        className="sheet-panel fixed inset-x-0 bottom-0 z-50"
        style={{ marginBottom: kbHeight }}
        role="dialog"
        aria-modal="true"
        onTransitionEnd={(e) => ended("panel", e)}
      >
        <SheetCloseContext.Provider value={onClose}>{content}</SheetCloseContext.Provider>
      </div>
    </>
  );
}
