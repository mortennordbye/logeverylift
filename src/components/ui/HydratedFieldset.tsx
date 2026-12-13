"use client";

import { useSyncExternalStore } from "react";

const subscribeNever = () => () => {};

/**
 * The fields of a form that works only with JavaScript, disabled until the
 * page has hydrated. Before that the form is server HTML: a tap on its button
 * is a native POST that returns an empty form, and text typed into it is reset
 * when React takes over. A slow phone, and the prod journey check, hit both.
 * Disabled, the fields take no input too early, and browser automation waits
 * for them to be enabled.
 */
export function HydratedFieldset({ className, children }: { className?: string; children: React.ReactNode }) {
  const hydrated = useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );
  return (
    <fieldset disabled={!hydrated} className={`min-w-0 ${className ?? ""}`}>
      {children}
    </fieldset>
  );
}
