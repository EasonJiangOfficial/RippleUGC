import type { Prisma } from "@prisma/client";
import { creatorRolloutTrialEndsAt, type CreatorTrialRolloutUser } from "./creator-trial-rollout";

/** Preserve native trial reminders and include accepted FREE signup offers.
 * Billed accounts and completed plan choices keep their existing exclusion. */
export const TRIAL_END_REMINDER_WHERE = {
  plan: { not: "ADMIN" },
  stripeSubscriptionId: null,
  trialDecisionMade: false,
  creatorTrialCompletedAt: null,
  trialEndsAt: { not: null },
  OR: [{ plan: "MAX" }, { creatorTrialAcceptedAt: { not: null } }],
} satisfies Prisma.UserWhereInput;

/** The accepted clock is authoritative even if legacy expiry sync changes the
 * stored deadline. Null means no reminder; zero means the trial has ended. */
export function trialEndReminderDaysLeft(
  user: CreatorTrialRolloutUser & { trialEndsAt: Date | null },
  now: Date,
): number | null {
  if (user.creatorTrialCompletedAt) return null;
  const end = creatorRolloutTrialEndsAt(user) ?? user.trialEndsAt;
  if (!end) return null;
  const days = Math.max(0, Math.ceil((end.getTime() - now.getTime()) / 86_400_000));
  return days > 1 ? null : days;
}
