/**
 * The visual harness used to stub one always-true premium-rail gate
 * (`planEligible: true`, `railAvailable: true`, `requiredCredits: 1`).
 * That hid ineligible, rail-locked, and credit-short. These fixtures are
 * the ratchet: each world must be a real gate the product can return.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  evaluatePremiumRailOffer,
  PREMIUM_RAIL_CREDIT_COST,
} from "@/lib/plan/premium-rail";
import {
  HARNESS_PREMIUM_RAIL_GATES,
  boostPreviewFor,
  premiumRailGateWorldFromSlideoutState,
} from "@/e2e/visual/fixtures/boosted-differentiation";

describe("harness premium-rail gates are real worlds, not always-true", () => {
  it("prices from the rate table, never a literal 1", () => {
    for (const g of Object.values(HARNESS_PREMIUM_RAIL_GATES)) {
      expect(g.requiredCredits).toBe(PREMIUM_RAIL_CREDIT_COST);
    }
  });

  it("the four worlds disagree on the fields that change the render", () => {
    const keys = Object.values(HARNESS_PREMIUM_RAIL_GATES).map(
      (g) => `${g.plan}:${g.planEligible}:${g.railAvailable}:${g.balanceCredits}`,
    );
    expect(new Set(keys).size).toBe(4);
  });

  it("eligible is offered and unblocked on a boosted campaign", () => {
    const offer = evaluatePremiumRailOffer(
      HARNESS_PREMIUM_RAIL_GATES.eligible,
      2,
      true,
    );
    expect(offer.offered).toBe(true);
    if (offer.offered) expect(offer.blocked).toBeNull();
  });

  it("ineligible hides (PLAN_INELIGIBLE)", () => {
    expect(
      evaluatePremiumRailOffer(HARNESS_PREMIUM_RAIL_GATES.ineligible, 2, true),
    ).toEqual({ offered: false, reason: "PLAN_INELIGIBLE" });
  });

  it("rail locked hides (RAIL_UNAVAILABLE)", () => {
    expect(
      evaluatePremiumRailOffer(HARNESS_PREMIUM_RAIL_GATES.railLocked, 2, true),
    ).toEqual({ offered: false, reason: "RAIL_UNAVAILABLE" });
  });

  it("credit short offers but blocks INSUFFICIENT_CREDITS", () => {
    const offer = evaluatePremiumRailOffer(
      HARNESS_PREMIUM_RAIL_GATES.creditShort,
      2,
      true,
    );
    expect(offer.offered).toBe(true);
    if (offer.offered) {
      expect(offer.blocked?.reason).toBe("INSUFFICIENT_CREDITS");
      expect(offer.shortfallCredits).toBeGreaterThan(0);
    }
  });
});

describe("slideout ?state= maps onto those worlds", () => {
  it.each([
    ["create-boosted", "eligible"],
    ["create-normal", "eligible"],
    ["existing-boosted", "eligible"],
    ["create-boosted-ineligible", "ineligible"],
    ["create-boosted-rail-locked", "railLocked"],
    ["create-boosted-credit-short", "creditShort"],
  ] as const)("%s → %s", (state, world) => {
    expect(premiumRailGateWorldFromSlideoutState(state)).toBe(world);
  });
});

describe("boost panel previews are not always available+eligible", () => {
  it("off and on stay available and eligible", () => {
    expect(boostPreviewFor("off")).toMatchObject({
      available: true,
      eligible: true,
      boosted: false,
    });
    expect(boostPreviewFor("on")).toMatchObject({
      available: true,
      eligible: true,
      boosted: true,
    });
  });

  it("ineligible, unavailable, and credit-short are distinct refusals", () => {
    expect(boostPreviewFor("ineligible").eligible).toBe(false);
    expect(boostPreviewFor("unavailable").available).toBe(false);
    expect(boostPreviewFor("creditShort").shortfallCredits).toBeGreaterThan(0);
  });
});

describe("harness components do not hardcode the always-true gate", () => {
  const files = [
    "e2e/visual/harness-components/BoostedDifferentiation.tsx",
    "e2e/visual/harness-components/BoostedSlideoutStates.tsx",
    "e2e/visual/harness-components/DriveRailChoice.tsx",
  ];

  it.each(files)("%s imports the fixture gates and has no requiredCredits: 1", (rel) => {
    const src = readFileSync(path.join(process.cwd(), rel), "utf8");
    expect(src).toMatch(/HARNESS_PREMIUM_RAIL_GATES/);
    expect(src).not.toMatch(/requiredCredits:\s*1\b/);
    expect(src).not.toMatch(/planEligible:\s*true/);
    expect(src).not.toMatch(/railAvailable:\s*true/);
  });
});

describe("Drive rail creditShort is a real greyed control, not a swallowed miss", () => {
  const driveRailSrc = () =>
    readFileSync(
      path.join(process.cwd(), "e2e/visual/harness-components/DriveRailChoice.tsx"),
      "utf8",
    );
  const captureSrc = () =>
    readFileSync(path.join(process.cwd(), "e2e/visual/capture.ts"), "utf8");

  it("creditShort is a NORMAL campaign so Drive mounts the rail", () => {
    const src = driveRailSrc();
    // Old bug: only `normal` was NORMAL. creditShort was BOOSTED, and Drive
    // hides the rail on a boosted campaign (DriveAutoPostSettings ~1622).
    expect(src).not.toMatch(
      /fulfilment:\s*world === ["']normal["'] \? ["']NORMAL["'] : ["']BOOSTED["']/,
    );
    expect(src).toMatch(
      /world === "normal" \|\| world === "creditShort" \? "NORMAL" : "BOOSTED"/,
    );
  });

  it("the Drive panel stub unlocks software features so Post-to can render", () => {
    expect(driveRailSrc()).toMatch(/softwareFeaturesAvailable:\s*true/);
  });

  it("capture fails if the expected Drive rail control is missing", () => {
    const src = captureSrc();
    const start = src.indexOf("drive-rail-choice");
    const end = src.indexOf("Admin per-user costs");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const driveBlock = src.slice(start, end);
    expect(driveBlock).not.toMatch(/\.catch\(\(\)\s*=>\s*\{\s*\}\)/);
    expect(driveBlock).toMatch(/throw new Error/);
  });
});
