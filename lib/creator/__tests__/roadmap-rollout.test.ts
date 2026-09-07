import { describe, expect, it } from "vitest";
import { roadmapRolloutPresentation } from "../roadmap-rollout";
const offer = new Date("2026-09-07T07:00:00Z");
const now = new Date("2026-09-08T07:00:00Z");
describe("rollout presentation is independent of achievements", () => {
  it.each(["creatorTrialAcceptedAt", "creatorTrialCompletedAt"])("shows after %s even with an old dismissal and finished steps", field => {
    const user = { creatorTrialOfferAt: offer, [field]: now, roadmapDismissedAt: now, onboardingCompleted: true };
    expect(roadmapRolloutPresentation(user, now)).toEqual({rolloutVersion: offer.toISOString(), rolloutPending: true});
  });
  it("leaves unresolved and future offers for Decide", () => {
    expect(roadmapRolloutPresentation({creatorTrialOfferAt: offer}, now).rolloutPending).toBe(false);
    expect(roadmapRolloutPresentation({creatorTrialOfferAt: now, creatorTrialAcceptedAt: offer}, offer).rolloutPending).toBe(false);
  });
  it("a persisted receipt suppresses repeat visits across devices until a new offer", () => {
    const user = {creatorTrialOfferAt: offer, creatorTrialAcceptedAt: offer, roadmapRolloutSeenOfferAt: offer};
    expect(roadmapRolloutPresentation(user, now).rolloutPending).toBe(false);
    expect(roadmapRolloutPresentation({...user, creatorTrialOfferAt: new Date(now.getTime()+1)}, new Date(now.getTime()+2)).rolloutPending).toBe(true);
  });
  it("a missing offer never forces the page", () => expect(roadmapRolloutPresentation({creatorTrialCompletedAt:now},now).rolloutPending).toBe(false));
});
