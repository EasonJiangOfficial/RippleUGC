import { describe, expect, it } from "vitest";
import { CREATOR_TRIAL_ROLLOUT_AT, newCreatorTrialOfferData } from "../creator-trial-offer-date";
describe("signup offer effective date", () => {
  it("waits until midnight Pacific for creators joining before rollout", () => {
    expect(newCreatorTrialOfferData(new Date("2026-09-07T06:59:59.999Z"))).toEqual({ creatorTrialOfferAt: CREATOR_TRIAL_ROLLOUT_AT });
  });
  it.each(["2026-09-07T07:00:00.000Z", "2026-09-10T10:15:00.000Z"])("offers immediately at/after rollout: %s", (iso) => {
    expect(newCreatorTrialOfferData(new Date(iso))).toEqual({ creatorTrialOfferAt: new Date(iso) });
  });
  it("does not set native trial, credits, accepted or completed state", () => {
    expect(Object.keys(newCreatorTrialOfferData())).toEqual(["creatorTrialOfferAt"]);
  });
});
