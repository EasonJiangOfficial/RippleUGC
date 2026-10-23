/**
 * The plan walls `canCreatePost` (lib/plan.ts) refuses on BEFORE its daily-cap
 * count, as a pure check. Its own module so the worker can ask it: lib/plan.ts
 * pulls next/server + next-auth, and the daily target reminders reach this
 * from the email outbox, which lib/scheduling loads (guarded by
 * lib/scheduling/__tests__/import-boundary.test.ts).
 */
import type { Prisma } from "@prisma/client";
import { TRIAL_TOTAL_DAYS } from "@/app/trial-copy";
import { EFFECTIVE_PLAN_SELECT } from "@/lib/plan-entitlement";
import { needsExpiredPlanDecision } from "@/lib/plan-expiry";
import { isTrialFunded, needsFreePlanUpgrade, needsTrialDecision } from "@/lib/trial-gate";

/**
 * `EFFECTIVE_PLAN_SELECT` plus the columns the walls read. Spread at the CALL
 * SITE, never folded into the shared constant: that select is mirrored
 * key-for-key by `lib/credits/effective-plan.ts` and
 * `lib/scheduling/destination.ts` under two drift sentinels.
 */
export const POSTING_WALL_SELECT = {
  ...EFFECTIVE_PLAN_SELECT,
  adminRole: true,
  planExpiresAt: true,
  isCoachingAccount: true,
} as const;

export type PostingWallUser = Prisma.UserGetPayload<{ select: typeof POSTING_WALL_SELECT }>;

/**
 * The sentence `canCreatePost` returns once the trial's days are up.
 *
 * ⚠️ RENAMED FROM `trialPostBudgetSpentReason` AND REWRITTEN, 2026-08-31. It
 * read *"You have posted all 5 videos in your free trial"*, which was the
 * ending the owner deleted: *"theres no 5 posts and the trial is over, the
 * person can use normal api posting"*. A refusal that names the wrong reason
 * sends the creator looking for a post budget that does not exist.
 *
 * ⛔ The day count is interpolated from `TRIAL_DURATION_MS`, never typed.
 *
 * ═══ WHAT WAS DELETED WITH IT ═════════════════════════════════════════════
 * `remainingTrialPosts` / `TrialPostAllowance` / `trialPostBudgetExtraReason`
 * / `countTrialPostBudgetUsed` / `trialPostBudgetLockKey`. They existed for
 * ONE job: `POST /api/posts/batch-plan` needed the QUANTITY of trial slots
 * left, because a yes/no gate at 4/5 used would admit a 50-item batch and
 * overshoot the five. With no five to overshoot, a batch of fifty from a
 * trialing creator is fifty free API posts, which is what the owner said they
 * may have. The advisory lock went with them — it serialised a read whose
 * answer no longer decides anything.
 */
export function trialEndedReason(): string {
  return `Your ${TRIAL_TOTAL_DAYS} day free trial has ended. Choose a plan to keep posting.`;
}

/**
 * The sentence `canCreatePost` returns for the OTHER two decision walls — a
 * creator on the retired FREE plan, and one whose recorded paid access has run
 * out.
 *
 * ⚠️ IT MUST NOT SAY "TRIAL". Both cohorts here may never have had one (a
 * legacy FREE row, a cancelled subscriber), and a refusal that names the wrong
 * reason sends the creator looking for something that does not apply to them.
 * It names the same destination the client wall does, /pricing/decide, in
 * words: choose a plan.
 */
export function planDecisionRequiredReason(): string {
  return "Your plan has ended. Choose a plan to keep posting.";
}

/**
 * A lapsed trial, a FREE plan that owes a decision (unless Ripple still funds
 * the trial) and an expired plan. ADMIN is exempt from all three. Pure, so a
 * batch reader (the daily target reminders) asks the same question with no
 * per-user query — and without the daily cap, which says "not today", not
 * "cannot post". null = the account may post.
 */
export function postingWallReason(user: PostingWallUser): string | null {
  if (user.adminRole === "ADMIN") return null;
  if (needsTrialDecision(user)) return trialEndedReason();
  if (
    !isTrialFunded(user) &&
    needsFreePlanUpgrade({ plan: user.plan, isCoachingAccount: user.isCoachingAccount })
  ) {
    return planDecisionRequiredReason();
  }
  if (
    needsExpiredPlanDecision({
      creatorTrialAcceptedAt: user.creatorTrialAcceptedAt,
      creatorTrialCompletedAt: user.creatorTrialCompletedAt,
      planExpiresAt: user.planExpiresAt,
      plan: user.plan,
      isCoachingAccount: user.isCoachingAccount,
    })
  ) {
    return planDecisionRequiredReason();
  }
  return null;
}
