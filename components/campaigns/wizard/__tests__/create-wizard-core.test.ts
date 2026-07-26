/**
 * Pure-helper coverage for the create-your-own campaign wizard core:
 * step-registry integrity, step clamping, and the review-screen summaries.
 * Node env (no docblock) — these are side-effect-free functions.
 */
import { describe, it, expect } from "vitest";
import {
  CREATE_WIZARD_STEPS,
  TOTAL_CREATE_STEPS,
  CONNECT_ACCOUNTS_STEP,
  clampCreateStep,
  resolveResumeStep,
  fmtViews,
  summarizeHashtags,
  summarizePay,
  dailyVideosLabel,
} from "@/components/campaigns/wizard/create-wizard-core";
import type { WizardCampaign } from "@/components/onboarding/wizard-core";

function campaign(overrides: Partial<WizardCampaign> = {}): WizardCampaign {
  return {
    id: "c1",
    name: "My Campaign",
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
    ...overrides,
  };
}

describe("create-wizard-core · step registry", () => {
  it("has exactly six ordered steps ending in review", () => {
    expect(TOTAL_CREATE_STEPS).toBe(6);
    expect(CREATE_WIZARD_STEPS).toHaveLength(6);
    expect(CREATE_WIZARD_STEPS.map((s) => s.id)).toEqual([
      "basics",
      "hashtags",
      "daily-limit",
      "pay",
      "accounts",
      "review",
    ]);
  });

  it("step ids are unique (no accidental duplicate)", () => {
    const ids = CREATE_WIZARD_STEPS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("keeps the reused-onboarding-leaf order: hashtags=2, daily=3, pay=4, accounts=5", () => {
    // These 1-based indices MUST match the hardcoded "Step N" kickers in the
    // reused onboarding leaves; a reorder here would desync the on-screen
    // numbering.
    expect(CREATE_WIZARD_STEPS[1].id).toBe("hashtags");
    expect(CREATE_WIZARD_STEPS[2].id).toBe("daily-limit");
    expect(CREATE_WIZARD_STEPS[3].id).toBe("pay");
    expect(CREATE_WIZARD_STEPS[4].id).toBe("accounts");
  });
});

describe("create-wizard-core · clampCreateStep", () => {
  it("clamps below the range up to 1", () => {
    expect(clampCreateStep(0)).toBe(1);
    expect(clampCreateStep(-5)).toBe(1);
  });

  it("clamps above the range down to the total", () => {
    expect(clampCreateStep(7)).toBe(6);
    expect(clampCreateStep(999)).toBe(6);
  });

  it("rounds fractional steps", () => {
    expect(clampCreateStep(3.4)).toBe(3);
    expect(clampCreateStep(3.6)).toBe(4);
  });

  it("treats non-finite input as step 1", () => {
    expect(clampCreateStep(Number.NaN)).toBe(1);
    expect(clampCreateStep(Number.POSITIVE_INFINITY)).toBe(1);
    expect(clampCreateStep(Number.NEGATIVE_INFINITY)).toBe(1);
  });
});

describe("create-wizard-core · resolveResumeStep (mobile draft-loop fix)", () => {
  it("locates the connect step at 5 (1-based)", () => {
    expect(CONNECT_ACCOUNTS_STEP).toBe(5);
  });

  it("advances a connect-step draft to review once an account is connected", () => {
    // Mobile: connect redirected away and attached the account, but the draft
    // is still pinned at step 5 → jump past it to review (6) so it can finish.
    expect(resolveResumeStep(5, true)).toBe(TOTAL_CREATE_STEPS);
  });

  it("keeps a connect-step draft with NO connected account exactly at step 5", () => {
    // A genuinely in-progress draft is never skipped forward.
    expect(resolveResumeStep(5, false)).toBe(5);
  });

  it("does not fast-forward an earlier step even once an account exists", () => {
    // Connecting mid-wizard must not skip the pay/hashtags steps still ahead.
    expect(resolveResumeStep(3, true)).toBe(3);
    expect(resolveResumeStep(4, true)).toBe(4);
  });

  it("leaves a review-step draft on review regardless of accounts", () => {
    expect(resolveResumeStep(6, true)).toBe(6);
    expect(resolveResumeStep(6, false)).toBe(6);
  });

  it("clamps an out-of-range step before deciding", () => {
    expect(resolveResumeStep(99, false)).toBe(6);
    expect(resolveResumeStep(0, true)).toBe(1);
  });
});

describe("create-wizard-core · fmtViews", () => {
  it("abbreviates thousands and millions, trimming trailing .0", () => {
    expect(fmtViews(500)).toBe("500");
    expect(fmtViews(1_000)).toBe("1K");
    expect(fmtViews(1_500)).toBe("1.5K");
    expect(fmtViews(1_000_000)).toBe("1M");
    expect(fmtViews(2_300_000)).toBe("2.3M");
  });
});

describe("create-wizard-core · summarizeHashtags", () => {
  it("returns [] for null or empty hashtags", () => {
    expect(summarizeHashtags(campaign({ defaultHashtags: null }))).toEqual([]);
    expect(summarizeHashtags(campaign({ defaultHashtags: "" }))).toEqual([]);
    expect(summarizeHashtags(campaign({ defaultHashtags: "no tags here" }))).toEqual(
      [],
    );
  });

  it("extracts each #token", () => {
    expect(
      summarizeHashtags(campaign({ defaultHashtags: "#fyp #studytok #a" })),
    ).toEqual(["#fyp", "#studytok", "#a"]);
  });
});

describe("create-wizard-core · summarizePay", () => {
  it("prefers CPM over base pay and appends a cap when present", () => {
    expect(
      summarizePay(
        campaign({
          cpmRate: 2,
          cpmViewUnit: 1000,
          cpmCapViews: 100_000,
          paymentPerVideo: 50, // ignored — CPM wins
        }),
      ),
    ).toBe("$2 per 1K views · cap 100K");
  });

  it("CPM with no cap omits the cap segment", () => {
    expect(
      summarizePay(campaign({ cpmRate: 3, cpmViewUnit: 1000, cpmCapViews: null })),
    ).toBe("$3 per 1K views");
  });

  it("base pay shows a min-views gate only when > 0", () => {
    expect(
      summarizePay(campaign({ paymentPerVideo: 10, basePayMinViews: 5000 })),
    ).toBe("$10/video · min 5K views");
    expect(
      summarizePay(campaign({ paymentPerVideo: 10, basePayMinViews: 0 })),
    ).toBe("$10/video");
  });

  it("falls back to a no-pay label when neither CPM nor base pay is set", () => {
    expect(summarizePay(campaign())).toBe("No pay set yet");
  });
});

describe("create-wizard-core · dailyVideosLabel", () => {
  it("singularises 1 video", () => {
    expect(dailyVideosLabel(campaign({ dailyVideos: 1 }))).toBe("1 video / day");
  });

  it("pluralises otherwise", () => {
    expect(dailyVideosLabel(campaign({ dailyVideos: 4 }))).toBe("4 videos / day");
  });
});
