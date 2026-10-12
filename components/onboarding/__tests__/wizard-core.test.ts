// @vitest-environment jsdom
/**
 * Unit tests for the first-campaign onboarding wizard's pure core:
 * step clamping, campaign parsing/resume selection, hashtag counting,
 * the pay-editor value mapping, and the localStorage resume marker.
 */
import { describe, it, expect, beforeEach } from "vitest";
import {
  clampStep,
  TOTAL_WIZARD_STEPS,
  parseWizardCampaign,
  firstStepAfterCampaignPick,
  isBrandCampaign,
  pickResumeCampaign,
  countHashtags,
  wizardCampaignToPayValues,
  readStoredStep,
  storeStep,
  clearStoredStep,
  initialStepFor,
  MIN_DAILY_VIDEOS,
  MAX_DAILY_VIDEOS,
  type WizardCampaign,
} from "@/components/onboarding/wizard-core";

const CAMPAIGN: WizardCampaign = {
  id: "c1",
  name: "Study Content",
  color: "#2563eb",
  brandId: null,
  defaultHashtags: null,
  dailyVideos: 1,
  paymentPerVideo: null,
  basePayMinViews: 0,
  viewBonuses: null,
  viewBonusMode: "REPLACE",
  cpmRate: null,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmTiers: null,
  cpmMinViews: null,
  cpmMode: "ADD",
  tierEvaluationMode: "PER_VIDEO",
  viewAggregationMode: "HIGHEST",
  viewFreezeDays: null,
  retainerEnabled: false,
  retainerAmount: null,
  flatRateEnabled: false,
  flatRateAmount: null,
  requiredPlatforms: [],
  boostedFacebookCrosspost: true,
};

beforeEach(() => {
  window.localStorage.clear();
});

describe("clampStep", () => {
  it("clamps into the 1..TOTAL range", () => {
    expect(clampStep(0)).toBe(1);
    expect(clampStep(3)).toBe(3);
    expect(clampStep(99)).toBe(TOTAL_WIZARD_STEPS);
    expect(clampStep(Number.NaN)).toBe(1);
  });
});

describe("parseWizardCampaign", () => {
  it("parses a realistic API payload", () => {
    const parsed = parseWizardCampaign({
      id: "abc",
      name: "My Campaign",
      color: "#10b981",
      brandId: null,
      defaultHashtags: "#fyp #study",
      dailyVideos: 3,
      paymentPerVideo: 25,
      basePayMinViews: 1000,
      viewBonuses: [{ views: 10_000, bonus: 50 }],
      viewBonusMode: "ADD",
      cpmRate: 2.5,
      cpmViewUnit: 1000,
      cpmCapViews: 500_000,
      cpmMinViews: 1000,
      extraField: "ignored",
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.id).toBe("abc");
    expect(parsed?.defaultHashtags).toBe("#fyp #study");
    expect(parsed?.dailyVideos).toBe(3);
    expect(parsed?.paymentPerVideo).toBe(25);
    expect(parsed?.basePayMinViews).toBe(1000);
    expect(parsed?.viewBonuses).toEqual([{ views: 10_000, bonus: 50 }]);
    expect(parsed?.viewBonusMode).toBe("ADD");
    expect(parsed?.cpmRate).toBe(2.5);
    expect(parsed?.cpmViewUnit).toBe(1000);
    expect(parsed?.cpmCapViews).toBe(500_000);
    expect(parsed?.cpmMinViews).toBe(1000);
  });

  it("keeps boostedFacebookCrosspost and defaults it to true when missing", () => {
    expect(parseWizardCampaign({ id: "a", name: "b" })?.boostedFacebookCrosspost).toBe(true);
    expect(
      parseWizardCampaign({ id: "a", name: "b", boostedFacebookCrosspost: false })
        ?.boostedFacebookCrosspost,
    ).toBe(false);
    expect(
      parseWizardCampaign({ id: "a", name: "b", boostedFacebookCrosspost: true })
        ?.boostedFacebookCrosspost,
    ).toBe(true);
  });

  it("defaults malformed/missing optional fields and rejects junk", () => {
    expect(parseWizardCampaign(null)).toBeNull();
    expect(parseWizardCampaign("nope")).toBeNull();
    expect(parseWizardCampaign({ id: 1, name: "x" })).toBeNull();
    const sparse = parseWizardCampaign({ id: "a", name: "b" });
    expect(sparse?.dailyVideos).toBe(1);
    expect(sparse?.paymentPerVideo).toBeNull();
    expect(sparse?.brandId).toBeNull();
    expect(sparse?.viewBonuses).toBeNull();
    expect(sparse?.basePayMinViews).toBe(0);
    expect(sparse?.viewBonusMode).toBe("REPLACE");
    expect(sparse?.cpmRate).toBeNull();
    expect(sparse?.cpmViewUnit).toBe(1000);
    expect(sparse?.cpmCapViews).toBeNull();
    expect(sparse?.cpmMinViews).toBeNull();
  });

  it("accepts a Decimal-serialized cpmRate string (GET /api/campaigns list shape)", () => {
    const parsed = parseWizardCampaign({ id: "a", name: "b", cpmRate: "2.5" });
    expect(parsed?.cpmRate).toBe(2.5);
  });

  it("rejects junk pay fields instead of propagating them", () => {
    const parsed = parseWizardCampaign({
      id: "a",
      name: "b",
      basePayMinViews: -50,
      viewBonusMode: "SOMETHING_ELSE",
      cpmRate: "abc",
      cpmViewUnit: 0,
      cpmCapViews: "junk",
    });
    expect(parsed?.basePayMinViews).toBe(0);
    expect(parsed?.viewBonusMode).toBe("REPLACE");
    expect(parsed?.cpmRate).toBeNull();
    expect(parsed?.cpmViewUnit).toBe(1000);
    expect(parsed?.cpmCapViews).toBeNull();
  });

  it("drops malformed bonus tiers", () => {
    const parsed = parseWizardCampaign({
      id: "a",
      name: "b",
      viewBonuses: [{ views: 10_000, bonus: 5 }, { views: "bad" }, null],
    });
    expect(parsed?.viewBonuses).toEqual([{ views: 10_000, bonus: 5 }]);
  });
});

describe("pickResumeCampaign", () => {
  it("prefers the first OWN campaign, then falls back to brand-joined replicas", () => {
    const brand = { ...CAMPAIGN, id: "b1", brandId: "brand-x" };
    const own = { ...CAMPAIGN, id: "o1" };
    expect(pickResumeCampaign([brand, own])?.id).toBe("o1");
    expect(pickResumeCampaign([brand])?.id).toBe("b1");
    expect(pickResumeCampaign([])).toBeNull();
  });
});

describe("brand campaign onboarding steps", () => {
  it("detects brand replicas and skips to accounts", () => {
    const brand = { ...CAMPAIGN, brandId: "brand-x" };
    expect(isBrandCampaign(brand)).toBe(true);
    expect(isBrandCampaign(CAMPAIGN)).toBe(false);
    expect(firstStepAfterCampaignPick(CAMPAIGN)).toBe(2);
    expect(firstStepAfterCampaignPick(brand)).toBe(5);
  });

  it("initialStepFor resumes brand campaigns at step 5 minimum", () => {
    const brand = { ...CAMPAIGN, id: "b1", brandId: "brand-x" };
    expect(initialStepFor(brand)).toBe(5);
    storeStep(brand.id, 6);
    expect(initialStepFor(brand)).toBe(6);
    storeStep(brand.id, 3);
    expect(initialStepFor(brand)).toBe(5);
  });
});

describe("countHashtags", () => {
  it("counts #tokens like the API refine", () => {
    expect(countHashtags("")).toBe(0);
    expect(countHashtags("#a #b #c")).toBe(3);
    expect(countHashtags("no tags here")).toBe(0);
    expect(countHashtags("#a #b #c #d #e #f")).toBe(6);
  });
});

describe("wizardCampaignToPayValues", () => {
  it("keeps the wizard's ADD semantics for a fresh campaign with no tiers", () => {
    // A fresh campaign carries the DB default viewBonusMode REPLACE, but the
    // wizard's pay copy promises "bonuses on top of base" — the mapping must
    // pin ADD so onboarding saves don't silently change what the campaign pays.
    const values = wizardCampaignToPayValues(CAMPAIGN);
    expect(values.viewBonusMode).toBe("ADD");
    expect(values.viewBonuses).toEqual([]);
    expect(values.paymentPerVideo).toBeNull();
    expect(values.basePayMinViews).toBe(0);
    expect(values.cpmRate).toBeNull();
    expect(values.cpmViewUnit).toBe(1000);
  });

  it("preserves the persisted mode when the campaign resumes with saved tiers", () => {
    const resumed: WizardCampaign = {
      ...CAMPAIGN,
      viewBonuses: [{ views: 10_000, bonus: 50 }],
      viewBonusMode: "REPLACE",
    };
    const values = wizardCampaignToPayValues(resumed);
    expect(values.viewBonusMode).toBe("REPLACE");
    expect(values.viewBonuses).toEqual([{ views: 10_000, bonus: 50 }]);
  });

  it("copies tiers instead of aliasing the campaign's readonly array", () => {
    const resumed: WizardCampaign = {
      ...CAMPAIGN,
      viewBonuses: [{ views: 10_000, bonus: 50 }],
    };
    const values = wizardCampaignToPayValues(resumed);
    values.viewBonuses[0].bonus = 999;
    expect(resumed.viewBonuses?.[0].bonus).toBe(50);
  });

  it("passes the CPM lane through for a resumed CPM campaign", () => {
    const resumed: WizardCampaign = {
      ...CAMPAIGN,
      cpmRate: 2.5,
      cpmViewUnit: 1000,
      cpmCapViews: 500_000,
      cpmMinViews: 1000,
      basePayMinViews: 100,
    };
    const values = wizardCampaignToPayValues(resumed);
    expect(values.cpmRate).toBe(2.5);
    expect(values.cpmCapViews).toBe(500_000);
    expect(values.cpmMinViews).toBe(1000);
    expect(values.basePayMinViews).toBe(100);
  });
});

describe("resume progress", () => {
  it("round-trips a stored step for the same campaign only", () => {
    storeStep("c1", 4);
    expect(readStoredStep("c1")).toBe(4);
    expect(readStoredStep("other")).toBeNull();
    clearStoredStep();
    expect(readStoredStep("c1")).toBeNull();
  });

  it("ignores corrupt storage", () => {
    window.localStorage.setItem("ripple-onboarding-progress", "{not json");
    expect(readStoredStep("c1")).toBeNull();
  });

  it("initialStepFor: no campaign → 1; campaign → ≥2; stored marker wins", () => {
    expect(initialStepFor(null)).toBe(1);
    expect(initialStepFor(CAMPAIGN)).toBe(2);
    storeStep(CAMPAIGN.id, 5);
    expect(initialStepFor(CAMPAIGN)).toBe(5);
    // A stale marker for a DIFFERENT campaign never leaks in.
    storeStep("other", 6);
    expect(initialStepFor(CAMPAIGN)).toBe(2);
  });

  it("clamps a stored out-of-range step", () => {
    storeStep(CAMPAIGN.id, 99);
    expect(readStoredStep(CAMPAIGN.id)).toBe(TOTAL_WIZARD_STEPS);
  });
});

describe("daily-videos cap (Step 3 — shared by the join, create, and onboarding wizards)", () => {
  it("is unified at [1, 30] — matches the server-side zod cap (join finish-commit route + PATCH /api/campaigns/[id]), not the old client-only 10", () => {
    expect(MIN_DAILY_VIDEOS).toBe(1);
    expect(MAX_DAILY_VIDEOS).toBe(30);
  });
});
