/**
 * `resolvePublishRouting` (lib/plan/publish-routing.ts) — the ONE predicate
 * both the destination (`lib/scheduling/destination.ts`) and the charge
 * (`lib/scheduling/hooks.ts`) consult. No dedicated unit-level suite existed
 * for it before — every other test reaches it indirectly through those two
 * seams. This file pins the pure function in isolation, in particular the
 * THIRD downgrade condition added 2026-08-12: `campaignBoosted`.
 *
 * Owner, verbatim: "premium posts are boosted posts from boosted campaigns
 * enabled, if it's a normal campaign it shouldnt allow the premium boosted
 * posting only the api posting."
 */
import { describe, it, expect } from "vitest";
import { resolvePublishRouting } from "../publish-routing";

const base = {
  plan: "PRO" as const,
  premiumRail: true,
  premiumRailAvailable: true,
  campaignBoosted: true,
};

describe("resolvePublishRouting — baseline (all three gates open)", () => {
  it("routes to EXTERNAL_HANDOFF when eligible, opted-in, deliverable, AND boosted", () => {
    expect(resolvePublishRouting(base)).toBe("EXTERNAL_HANDOFF");
  });

  it("MAX is eligible too", () => {
    expect(resolvePublishRouting({ ...base, plan: "MAX" })).toBe("EXTERNAL_HANDOFF");
  });
});

describe("resolvePublishRouting — the pre-existing two gates, unaffected", () => {
  it("the per-post stamp is IGNORED — campaignBoosted is the rail", () => {
    expect(resolvePublishRouting({ ...base, premiumRail: false })).toBe("EXTERNAL_HANDOFF");
    expect(resolvePublishRouting({ ...base, premiumRail: undefined })).toBe("EXTERNAL_HANDOFF");
    expect(resolvePublishRouting({ ...base, premiumRail: null })).toBe("EXTERNAL_HANDOFF");
  });

  it("Sheet unavailable ⇒ AUTO_PUBLISH, even boosted and eligible", () => {
    expect(resolvePublishRouting({ ...base, premiumRailAvailable: false })).toBe(
      "AUTO_PUBLISH",
    );
  });

  it.each(["LITE", "FREE", "ADMIN"] as const)(
    "%s is plan-ineligible ⇒ AUTO_PUBLISH, even boosted",
    (plan) => {
      expect(resolvePublishRouting({ ...base, plan })).toBe("AUTO_PUBLISH");
    },
  );
});

describe("⛳ resolvePublishRouting — THE CAMPAIGN GATE (owner, 2026-08-12)", () => {
  it("campaignBoosted: false ⇒ AUTO_PUBLISH, even eligible/opted-in/deliverable", () => {
    expect(resolvePublishRouting({ ...base, campaignBoosted: false })).toBe(
      "AUTO_PUBLISH",
    );
  });

  it("campaignBoosted omitted ⇒ AUTO_PUBLISH — absence is NOT boosted, the fail-safe direction", () => {
    const { campaignBoosted: _drop, ...withoutCampaignBoosted } = base;
    expect(resolvePublishRouting(withoutCampaignBoosted)).toBe("AUTO_PUBLISH");
  });

  it("campaignBoosted: null ⇒ AUTO_PUBLISH — same as false, same as absent", () => {
    expect(resolvePublishRouting({ ...base, campaignBoosted: null })).toBe(
      "AUTO_PUBLISH",
    );
  });

  it("is independent of, and does not substitute for, the other two gates", () => {
    // Boosted but ineligible tier — still AUTO_PUBLISH.
    expect(
      resolvePublishRouting({ ...base, plan: "LITE", campaignBoosted: true }),
    ).toBe("AUTO_PUBLISH");
    // Boosted but Sheet unavailable — still AUTO_PUBLISH.
    expect(
      resolvePublishRouting({
        ...base,
        premiumRailAvailable: false,
        campaignBoosted: true,
      }),
    ).toBe("AUTO_PUBLISH");
    // Eligible + deliverable but NOT boosted — still AUTO_PUBLISH. This is the
    // NEW case: before 2026-08-12 this combination alone was sufficient for
    // EXTERNAL_HANDOFF.
    expect(resolvePublishRouting({ ...base, campaignBoosted: false })).toBe(
      "AUTO_PUBLISH",
    );
  });

  it("campaign + deliverability + plan must hold — the post stamp does not", () => {
    expect(resolvePublishRouting(base)).toBe("EXTERNAL_HANDOFF");
    expect(resolvePublishRouting({ ...base, premiumRail: false })).toBe("EXTERNAL_HANDOFF");
    expect(resolvePublishRouting({ ...base, premiumRailAvailable: false })).toBe(
      "AUTO_PUBLISH",
    );
    expect(resolvePublishRouting({ ...base, campaignBoosted: false })).toBe(
      "AUTO_PUBLISH",
    );
    expect(resolvePublishRouting({ ...base, plan: "LITE" })).toBe("AUTO_PUBLISH");
  });
});
