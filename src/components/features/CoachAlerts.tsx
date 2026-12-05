"use client";

import { StepAlertsRow, useStepAlerts } from "@/components/features/bike/StepAlerts";

/**
 * "Coach alerts are off" on the AI coach page (docs/plans/adaptive-coach.md,
 * step 6), with "Turn on" where a tap can fix it. A device turned on here
 * also gets ride and run step alerts: a push subscription is per device.
 * Nothing shows while alerts are on.
 */
export function CoachAlerts({ publicKey }: { publicKey: string | null }) {
  const { state, busy, error, turnOn } = useStepAlerts(publicKey);
  return <StepAlertsRow state={state} busy={busy} error={error} onTurnOn={turnOn} label="Coach alerts" />;
}
