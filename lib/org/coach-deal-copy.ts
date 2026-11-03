/**
 * What a community coach reads when acting for a student (owner, 2026-11-03:
 * "I want to be able to change whatever for them"). Third person about the
 * student, second person about the coach. Short plain sentences; "UGC deal",
 * never "campaign".
 */
import type { DealCapRefusal } from "@/lib/campaigns/deal-write";
import { PLAN_TIER_LABELS } from "@/lib/plan-tiers";

/** The 403 `code` when the student's plan cap refuses a new or restored deal. */
export const DEAL_CAP_CODE = "DEAL_CAP";

/**
 * The cap sentence, built from the same numbers the student's own sentence uses
 * (lib/plan.ts `dealCapStatus`), so the two can never disagree.
 */
export function coachDealCapSentence(
  studentName: string,
  cap: Pick<DealCapRefusal, "reason" | "plan" | "limit" | "count">,
): string {
  if (cap.reason === "TRIAL_ENDED") {
    return `${studentName}'s trial has ended, so you can't add UGC deals for them.`;
  }
  const deals = `${cap.limit} UGC deal${cap.limit === 1 ? "" : "s"}`;
  return (
    `${studentName} is on ${PLAN_TIER_LABELS[cap.plan]}, which includes ${deals}, ` +
    `and they have ${cap.count}. They can upgrade, or you can archive one.`
  );
}

export const COACH_DEAL_RATE_LIMITED = "You added a lot of UGC deals in the last hour. Try again later.";
export const COACH_ACCOUNT_RATE_LIMITED = "You added a lot of accounts in the last hour. Try again later.";

const at = (handle: string) => `@${handle.replace(/^@+/, "")}`;

export const accountAlreadyConnected = (handle: string) => `${at(handle)} is already connected.`;
export const accountHeldByOtherUser = (handle: string) =>
  `${at(handle)} is connected to another Ripple account.`;
export const accountNotFoundWarning = (handle: string, platformLabel: string) =>
  `We couldn't find ${at(handle)} on ${platformLabel}. Check the spelling.`;

export const LOGIN_ACCOUNT_DISCONNECT_REFUSED = "Only the student can disconnect a logged-in account.";
export const ACCOUNT_ON_LOCKED_DEAL = "This account is on a UGC deal you can't change.";
export const ACCOUNT_CHANGED = "This account changed since you opened it.";
