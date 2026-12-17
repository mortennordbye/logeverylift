/**
 * What the check-in card asks. Apart from ai-checkin.ts, so the card on the
 * home does not load the plan templates and zod behind it.
 */

export const CHECKIN_NOTE_MAX = 300;

export const CHECKIN_ISSUES = [
  { id: "too_long", label: "Sessions take too long" },
  { id: "wrong_days", label: "Too few or too many training days" },
  { id: "equipment", label: "Equipment doesn't match my gym" },
  { id: "too_hard", label: "Too hard" },
  { id: "too_easy", label: "Too easy" },
  { id: "dislike_exercises", label: "I don't like some exercises" },
  { id: "other", label: "Something else" },
] as const;

export type CheckinIssue = (typeof CHECKIN_ISSUES)[number]["id"];
export const CHECKIN_ISSUE_IDS = CHECKIN_ISSUES.map((i) => i.id) as [CheckinIssue, ...CheckinIssue[]];
