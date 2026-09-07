/** Presentation only. Trial/paid choice activates the guide; no achievement resets. */
export interface RoadmapRolloutUser {
  creatorTrialOfferAt?: Date | null;
  creatorTrialAcceptedAt?: Date | null;
  creatorTrialCompletedAt?: Date | null;
  roadmapRolloutSeenOfferAt?: Date | null;
}
export function roadmapRolloutPresentation(user: RoadmapRolloutUser | null | undefined, now = new Date()) {
  const offer = user?.creatorTrialOfferAt;
  const active = !!offer && offer <= now && !!(user?.creatorTrialAcceptedAt || user?.creatorTrialCompletedAt);
  return {
    rolloutVersion: active ? offer.toISOString() : null,
    rolloutPending: active && (!user?.roadmapRolloutSeenOfferAt || user.roadmapRolloutSeenOfferAt.getTime() !== offer.getTime()),
  };
}
