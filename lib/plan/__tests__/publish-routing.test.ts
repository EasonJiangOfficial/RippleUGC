/**
 * `resolvePublishRouting` and `stampPremiumRail` (lib/plan/publish-routing.ts).
 *
 * SPEC CHANGE (owner, 2026-10-21, verbatim): "turn off boosted posting across
 * the board for everyone, swello is disconinuiign services". Every post is on
 * the API rail. The earlier suite pinned the boosted-rail gates; with the rail
 * gone, every input combination must resolve to AUTO_PUBLISH and every stamp
 * must be false. The tier table (eligibility) is unchanged and still pinned,
 * because the editing lock and partner-call reads still depend on it (S1).
 */
import { describe, it, expect } from "vitest";
import {
  isExternalHandoffPlan,
  PLAN_PUBLISH_ROUTING,
  resolvePublishRouting,
  stampPremiumRail,
} from "../publish-routing";

const base = {
  plan: "PRO" as const,
  premiumRail: true,
  premiumRailAvailable: true,
  campaignBoosted: true,
};

describe("resolvePublishRouting — boosted posting has ended", () => {
  it("routes the old all-gates-open boosted post to AUTO_PUBLISH", () => {
    expect(resolvePublishRouting(base)).toBe("AUTO_PUBLISH");
    expect(resolvePublishRouting({ ...base, plan: "MAX" })).toBe("AUTO_PUBLISH");
  });

  it.each([
    { premiumRail: undefined },
    { premiumRail: null },
    { premiumRail: false },
    { premiumRailAvailable: false },
    { campaignBoosted: false },
    { campaignBoosted: null },
    { plan: "LITE" as const },
    { plan: "FREE" as const },
    { plan: "ADMIN" as const },
  ])("AUTO_PUBLISH for %o", (patch) => {
    expect(resolvePublishRouting({ ...base, ...patch })).toBe("AUTO_PUBLISH");
  });
});

describe("stampPremiumRail — no writer may stamp the boosted rail", () => {
  it("is false even for a boosted deal that asked for it", () => {
    expect(stampPremiumRail(true, true)).toBe(false);
  });

  it.each([
    [true, undefined],
    [true, null],
    [true, false],
    [false, true],
    [false, undefined],
  ] as const)("stampPremiumRail(%s, %s) === false", (boosted, requested) => {
    expect(stampPremiumRail(boosted, requested)).toBe(false);
  });
});

describe("the tier table is unchanged (S1)", () => {
  it("keeps its values, so the readers that ask 'which tiers' keep their answer", () => {
    expect(PLAN_PUBLISH_ROUTING).toEqual({
      FREE: "AUTO_PUBLISH",
      LITE: "AUTO_PUBLISH",
      PRO: "EXTERNAL_HANDOFF",
      MAX: "EXTERNAL_HANDOFF",
      ADMIN: "AUTO_PUBLISH",
    });
    expect(isExternalHandoffPlan("PRO")).toBe(true);
    expect(isExternalHandoffPlan("LITE")).toBe(false);
  });
});
