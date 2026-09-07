import { TRIAL_DURATION_MS } from "@/lib/trial-duration";

export interface CreatorTrialRolloutUser {
  creatorTrialOfferAt?: Date | null;
  creatorTrialAcceptedAt?: Date | null;
  creatorTrialCompletedAt?: Date | null;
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
  return Boolean(user.creatorTrialOfferAt && user.creatorTrialOfferAt.getTime() <= now.getTime() && !user.creatorTrialAcceptedAt && !user.creatorTrialCompletedAt);
}
