"use client";

/**
 * The Notifications section of Settings: one row that allows notifications
 * on this phone, then one switch per kind (src/lib/push.ts `notify`). The
 * bike, run and coach screens keep their own short row when this phone is
 * off; all of them use `useStepAlerts`.
 */

import { useStepAlerts } from "@/components/features/bike/StepAlerts";
import type { NotificationKind } from "@/db/schema/push";
import { setNotificationPref } from "@/lib/actions/push";
import { requestNotificationPermission } from "@/lib/notifications";
import { callAction } from "@/lib/utils/stale-bundle";
import Link from "next/link";
import { useEffect, useState } from "react";

export const NOTIFICATION_ROWS: { kind: NotificationKind; label: string; detail: string }[] = [
  { kind: "checkin", label: "Evening check-in", detail: "20:00 if a workout is not logged" },
  { kind: "rest", label: "Rest timer", detail: "When rest is done" },
  { kind: "friends", label: "Friends", detail: "Reactions, nudges and friend requests" },
  { kind: "steps", label: "Bike and run steps", detail: "Each step and 1 min left" },
  { kind: "coach", label: "Coach", detail: "New plan changes" },
];

/** An on/off switch, 44 px tall to tap. */
export function SwitchButton({ on, label, disabled, onToggle }: { on: boolean; label: string; disabled?: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={onToggle}
      disabled={disabled}
      className="relative flex h-11 w-12 shrink-0 items-center disabled:opacity-50"
    >
      <span className={`relative block h-7 w-12 rounded-full transition-colors ${on ? "bg-primary" : "bg-border"}`}>
        <span className={`absolute left-0 top-0.5 block h-6 w-6 rounded-full bg-white shadow transition-transform ${on ? "translate-x-[22px]" : "translate-x-0.5"}`} />
      </span>
    </button>
  );
}

/**
 * Push is off on the server (no VAPID keys, as in dev): only the browser's
 * permission, which the rest timer needs.
 */
function usePermissionOnly(active: boolean) {
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("default");
  useEffect(() => {
    if (!active) return;
    // Read from window.Notification, which SSR does not have.
    /* eslint-disable react-hooks/set-state-in-effect */
    setPermission(typeof window === "undefined" || !("Notification" in window) ? "unsupported" : Notification.permission);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [active]);
  const turnOn = async () => setPermission((await requestNotificationPermission()) ? "granted" : Notification.permission);
  return { permission, turnOn };
}

function ThisPhoneRow({ publicKey }: { publicKey: string | null }) {
  const { state, busy, error, turnOn } = useStepAlerts(publicKey);
  // No push here (server off, or a browser with notifications but no push): the permission alone, for the rest timer.
  const local = usePermissionOnly(state === "server_off" || state === "unsupported");

  let status: string;
  let action: React.ReactNode = null;
  const turnOnButton = (onClick: () => void) => (
    <button type="button" onClick={onClick} disabled={busy} className="min-h-11 px-2 text-sm font-semibold text-primary whitespace-nowrap active:opacity-70 disabled:opacity-50">
      Turn on
    </button>
  );
  if (state === "server_off" || state === "unsupported") {
    const p = local.permission;
    status = p === "granted" ? "Allowed" : p === "denied" ? "Blocked in your phone's settings" : p === "unsupported" ? "This browser cannot show notifications" : "Not allowed yet";
    if (p === "default") action = turnOnButton(() => void local.turnOn());
  } else if (state === "on") {
    status = "Allowed";
  } else if (state === "off") {
    status = "Not allowed yet";
    action = turnOnButton(() => void turnOn());
  } else if (state === "blocked") {
    status = "Blocked in your phone's settings · Open Settings, LogEveryLift, Notifications";
  } else if (state === "home_screen") {
    status = "Add the app to your home screen first";
    action = (
      <Link href="/more/install" className="flex min-h-11 items-center px-2 text-sm font-semibold text-primary whitespace-nowrap active:opacity-70">
        How
      </Link>
    );
  } else {
    status = "Checking";
  }
  const on = state === "on" || ((state === "server_off" || state === "unsupported") && local.permission === "granted");

  return (
    <div className="flex items-center justify-between gap-3" data-testid="this-phone">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">This phone</p>
        <p className="text-xs text-muted-foreground">{status}</p>
        {error && (
          <p role="alert" className="text-xs text-muted-foreground">
            {error}
          </p>
        )}
      </div>
      {on ? <span className="text-xs font-semibold text-primary flex-none">On</span> : action}
    </div>
  );
}

function KindRow({ kind, label, detail, initial }: { kind: NotificationKind; label: string; detail: string; initial: boolean }) {
  const [on, setOn] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    if (saving) return;
    const next = !on;
    setOn(next);
    setSaving(true);
    setError(null);
    const r = await callAction(setNotificationPref({ kind, enabled: next }));
    setSaving(false);
    if (!r.success) {
      setOn(!next);
      setError(r.error);
    }
  }

  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{label}</p>
        <p className="text-xs text-muted-foreground">{detail}</p>
        {error && (
          <p role="alert" className="text-xs text-muted-foreground">
            {error}
          </p>
        )}
      </div>
      <SwitchButton on={on} label={label} disabled={saving} onToggle={() => void toggle()} />
    </div>
  );
}

/**
 * The section's rows. `kinds` are the switches this user has: bike and run
 * steps need the endurance add-on, Coach needs the coach.
 */
export function NotificationSettings({
  publicKey,
  prefs,
  kinds,
  Row,
}: {
  publicKey: string | null;
  prefs: Record<NotificationKind, boolean>;
  kinds: NotificationKind[];
  Row: (p: { children: React.ReactNode; last?: boolean }) => React.ReactNode;
}) {
  const rows = NOTIFICATION_ROWS.filter((r) => kinds.includes(r.kind));
  return (
    <>
      <Row>
        <ThisPhoneRow publicKey={publicKey} />
      </Row>
      {rows.map((r, i) => (
        <Row key={r.kind} last={i === rows.length - 1}>
          <KindRow kind={r.kind} label={r.label} detail={r.detail} initial={prefs[r.kind]} />
        </Row>
      ))}
    </>
  );
}
