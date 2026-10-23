import { TRIAL_DURATION_MS } from "@/lib/trial-duration";

export interface CreatorTrialRolloutUser {
  creatorTrialOfferAt?: Date | null;
  creatorTrialAcceptedAt?: Date | null;
  creatorTrialCompletedAt?: Date | null;
  /** A live paid (or operator-granted) sub means the offer is already spent. */
  stripeSubscriptionId?: string | null;
}

/** Permanent claim marker; the clock cannot be shortened by legacy billing sync. */
export function creatorRolloutTrialEndsAt(user: CreatorTrialRolloutUser): Date | null {
  return user.creatorTrialAcceptedAt
    ? new Date(user.creatorTrialAcceptedAt.getTime() + TRIAL_DURATION_MS)
    : null;
}

export function isCreatorRolloutTrialActive(user: CreatorTrialRolloutUser, now = new Date()): boolean {
  if (user.creatorTrialCompletedAt) return false;
  const end = creatorRolloutTrialEndsAt(user);
  return end !== null && end.getTime() > now.getTime();
}

export function needsCreatorTrialOffer(user: CreatorTrialRolloutUser, now = new Date()): boolean {
  // A paying subscriber already chose a plan. Walling them on /pricing/decide
  // because an unaccepted creator-trial offer is still sitting on the row is
  // how Sue Jenna RN got stuck after she was already on live Lite.
  if (user.stripeSubscriptionId) return false;
  return Boolean(user.creatorTrialOfferAt && user.creatorTrialOfferAt.getTime() <= now.getTime() && !user.creatorTrialAcceptedAt && !user.creatorTrialCompletedAt);
}
