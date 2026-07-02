// @vitest-environment jsdom
/**
 * Unit tests for the first-campaign onboarding wizard's pure core:
 * step clamping, campaign parsing/resume selection, hashtag counting,
 * pay-tier seeding/serialization, and the localStorage resume marker.
 */
import { describe, it, expect, beforeEach } from "vitest";
import {
  clampStep,
  TOTAL_WIZARD_STEPS,
  parseWizardCampaign,
  pickResumeCampaign,
  countHashtags,
  DEFAULT_BONUS_VIEWS,
  seedTierRows,
  withRowBonus,
  tierRowsToPayload,
  parseBasePay,
  viewsLabel,
  readStoredStep,
  storeStep,
  clearStoredStep,
  initialStepFor,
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
  viewBonuses: null,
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
      viewBonuses: [{ views: 10_000, bonus: 50 }],
      extraField: "ignored",
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.id).toBe("abc");
    expect(parsed?.defaultHashtags).toBe("#fyp #study");
    expect(parsed?.dailyVideos).toBe(3);
    expect(parsed?.paymentPerVideo).toBe(25);
    expect(parsed?.viewBonuses).toEqual([{ views: 10_000, bonus: 50 }]);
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
  it("prefers the first OWN campaign and skips brand-sponsored ones", () => {
    const brand = { ...CAMPAIGN, id: "b1", brandId: "brand-x" };
    const own = { ...CAMPAIGN, id: "o1" };
    expect(pickResumeCampaign([brand, own])?.id).toBe("o1");
    expect(pickResumeCampaign([brand])).toBeNull();
    expect(pickResumeCampaign([])).toBeNull();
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

describe("pay tiers", () => {
  it("seeds the 5 default thresholds blank", () => {
    const rows = seedTierRows(null);
    expect(rows.map((r) => r.views)).toEqual([...DEFAULT_BONUS_VIEWS]);
    expect(rows.every((r) => r.bonus === "")).toBe(true);
  });

  it("pre-fills saved bonuses and appends non-default thresholds sorted", () => {
    const rows = seedTierRows([
      { views: 50_000, bonus: 75 },
      { views: 25_000, bonus: 10 },
    ]);
    expect(rows.map((r) => r.views)).toEqual([
      10_000, 25_000, 50_000, 100_000, 500_000, 1_000_000,
    ]);
    expect(rows.find((r) => r.views === 50_000)?.bonus).toBe("75");
    expect(rows.find((r) => r.views === 25_000)?.bonus).toBe("10");
    expect(rows.find((r) => r.views === 10_000)?.bonus).toBe("");
  });

  it("withRowBonus replaces immutably", () => {
    const rows = seedTierRows(null);
    const next = withRowBonus(rows, 10_000, "50");
    expect(next.find((r) => r.views === 10_000)?.bonus).toBe("50");
    expect(rows.find((r) => r.views === 10_000)?.bonus).toBe("");
    expect(next).not.toBe(rows);
  });

  it("tierRowsToPayload saves only non-empty positive tiers", () => {
    const rows = [
      { views: 10_000, bonus: "" },
      { views: 50_000, bonus: "75" },
      { views: 100_000, bonus: "0" },
      { views: 500_000, bonus: "abc" },
      { views: 1_000_000, bonus: "250.5" },
    ];
    expect(tierRowsToPayload(rows)).toEqual([
      { views: 50_000, bonus: 75 },
      { views: 1_000_000, bonus: 250.5 },
    ]);
  });
});

describe("parseBasePay", () => {
  it("parses blanks to null and rejects negatives/junk", () => {
    expect(parseBasePay("")).toBeNull();
    expect(parseBasePay("  ")).toBeNull();
    expect(parseBasePay("25")).toBe(25);
    expect(parseBasePay("25.50")).toBe(25.5);
    expect(parseBasePay("-3")).toBeNull();
    expect(parseBasePay("abc")).toBeNull();
  });
});

describe("viewsLabel", () => {
  it("renders compact thresholds", () => {
    expect(viewsLabel(10_000)).toBe("10K");
    expect(viewsLabel(50_000)).toBe("50K");
    expect(viewsLabel(100_000)).toBe("100K");
    expect(viewsLabel(500_000)).toBe("500K");
    expect(viewsLabel(1_000_000)).toBe("1M");
    expect(viewsLabel(500)).toBe("500");
    expect(viewsLabel(1_500_000)).toBe("1.5M");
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
