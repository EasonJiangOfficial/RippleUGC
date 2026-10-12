/**
 * Pure-helper coverage for the create-your-own campaign wizard core:
 * step-registry integrity, step clamping, and the review-screen summaries.
 * Node env (no docblock) — these are side-effect-free functions.
 */
import { describe, it, expect } from "vitest";
import {
  CREATE_WIZARD_STEPS,
  TOTAL_CREATE_STEPS,
  BASICS_STEP,
  CONNECT_ACCOUNTS_STEP,
  LAST_CLIENT_ONLY_STEP,
  clampCreateStep,
  splitCreatePayload,
  draftWizardCampaign,
  readPendingFields,
  resolveResumeStep,
  fmtViews,
  summarizeHashtags,
  summarizePay,
  dailyVideosLabel,
  createWizardStepLabel,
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
    boostedFacebookCrosspost: true,
    ...overrides,
  };
}

describe("create-wizard-core · step registry", () => {
  it("has exactly seven ordered steps, fulfilment first, ending in review", () => {
    // Owner, 2026-08-14: "the first step should be choosing whether it's
    // boosted or normal" — fulfilment now leads. INVERTED from the prior
    // six-step/no-fulfilment-step assertion, never deleted.
    expect(TOTAL_CREATE_STEPS).toBe(7);
    expect(CREATE_WIZARD_STEPS).toHaveLength(7);
    expect(CREATE_WIZARD_STEPS.map((s) => s.id)).toEqual([
      "fulfilment",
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

  it("keeps the reused-onboarding-leaf order: basics=2, hashtags=3, daily=4, pay=5, accounts=6", () => {
    // These 1-based indices MUST match the "Step N" kicker each reused
    // onboarding leaf renders via its `stepNumber` prop (the create/join
    // wizards pass one; onboarding itself doesn't, keeping its own numbering).
    expect(CREATE_WIZARD_STEPS[0].id).toBe("fulfilment");
    expect(CREATE_WIZARD_STEPS[1].id).toBe("basics");
    expect(CREATE_WIZARD_STEPS[2].id).toBe("hashtags");
    expect(CREATE_WIZARD_STEPS[3].id).toBe("daily-limit");
    expect(CREATE_WIZARD_STEPS[4].id).toBe("pay");
    expect(CREATE_WIZARD_STEPS[5].id).toBe("accounts");
  });

  it("BASICS_STEP and CONNECT_ACCOUNTS_STEP are derived, not hand-typed", () => {
    expect(BASICS_STEP).toBe(2);
    expect(CONNECT_ACCOUNTS_STEP).toBe(6);
  });

  it("boosted swaps the accounts-step label to the partner call, normal keeps Connect accounts", () => {
    expect(createWizardStepLabel(CONNECT_ACCOUNTS_STEP, "NORMAL")).toBe("Connect accounts");
    expect(createWizardStepLabel(CONNECT_ACCOUNTS_STEP, "BOOSTED")).toBe("Book your partner call");
    expect(createWizardStepLabel(CONNECT_ACCOUNTS_STEP, null)).toBe("Connect accounts");
  });
});

describe("create-wizard-core · clampCreateStep", () => {
  it("clamps below the range up to 1", () => {
    expect(clampCreateStep(0)).toBe(1);
    expect(clampCreateStep(-5)).toBe(1);
  });

  it("clamps above the range down to the total", () => {
    expect(clampCreateStep(8)).toBe(7);
    expect(clampCreateStep(999)).toBe(7);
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
  it("locates the connect step at 6 (1-based)", () => {
    expect(CONNECT_ACCOUNTS_STEP).toBe(6);
  });

  it("advances a connect-step draft to review once an account is connected", () => {
    // Mobile: connect redirected away and attached the account, but the draft
    // is still pinned at the connect step. Jump past it to review so it can
    // finish.
    expect(resolveResumeStep(CONNECT_ACCOUNTS_STEP, true)).toBe(TOTAL_CREATE_STEPS);
  });

  it("keeps a connect-step draft with NO connected account exactly at the connect step", () => {
    // A genuinely in-progress draft is never fast-forwarded.
    expect(resolveResumeStep(CONNECT_ACCOUNTS_STEP, false)).toBe(CONNECT_ACCOUNTS_STEP);
  });

  it("does not fast-forward an earlier step even once an account exists", () => {
    // Connecting mid-wizard must not skip the pay/hashtags steps still ahead.
    expect(resolveResumeStep(4, true)).toBe(4);
    expect(resolveResumeStep(5, true)).toBe(5);
  });

  it("leaves a review-step draft on review regardless of accounts", () => {
    expect(resolveResumeStep(TOTAL_CREATE_STEPS, true)).toBe(TOTAL_CREATE_STEPS);
    expect(resolveResumeStep(TOTAL_CREATE_STEPS, false)).toBe(TOTAL_CREATE_STEPS);
  });

  it("clamps an out-of-range step before deciding", () => {
    expect(resolveResumeStep(99, false)).toBe(TOTAL_CREATE_STEPS);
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

  it("lists @mentions alongside hashtags, in typed order", () => {
    expect(
      summarizeHashtags(campaign({ defaultHashtags: "#fyp @nike words #a" })),
    ).toEqual(["#fyp", "@nike", "#a"]);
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

// ─── The persistence boundary (owner, 2026-08-26) ───────────────────────────
// "if a ugc deal is in the middle of creation but doesnt finish it shouldnt
// show up it should be discarded". Nothing is written before the connect step,
// so these helpers are what carry the buffered answers into the one create.
describe("create-wizard persistence boundary", () => {
  it("stops one step before the connect step — the first step that needs a row", () => {
    expect(LAST_CLIENT_ONLY_STEP).toBe(CONNECT_ACCOUNTS_STEP - 1);
    expect(CREATE_WIZARD_STEPS[LAST_CLIENT_ONLY_STEP - 1].id).toBe("pay");
    expect(CREATE_WIZARD_STEPS[CONNECT_ACCOUNTS_STEP - 1].id).toBe("accounts");
  });

  it("splits buffered fields into POST's schema and the follow-up PATCH — nothing is dropped", () => {
    const { create, patch } = splitCreatePayload({
      name: "Study",
      color: "#2563eb",
      description: "d",
      defaultHashtags: "#a",
      dailyVideos: 3,
      paymentPerVideo: 12,
    });
    expect(create).toEqual({
      name: "Study",
      color: "#2563eb",
      description: "d",
      defaultHashtags: "#a",
    });
    expect(patch).toEqual({ dailyVideos: 3, paymentPerVideo: 12 });
    // Every buffered key lands in exactly one of the two bags.
    expect([...Object.keys(create), ...Object.keys(patch)].sort()).toEqual(
      [
        "color",
        "dailyVideos",
        "defaultHashtags",
        "description",
        "name",
        "paymentPerVideo",
      ].sort(),
    );
  });

  it("keeps a CLEARED (null) create-schema field out of the POST body but a nullable config field in the PATCH", () => {
    // POST /api/campaigns has no nullable fields; PATCH does.
    const { create, patch } = splitCreatePayload({
      name: "X",
      defaultHashtags: null,
      cpmRate: null,
    });
    expect(create).toEqual({ name: "X" });
    expect(patch).toEqual({ cpmRate: null });
  });

  it("builds an in-memory draft campaign with NO id — it is not a row and must never be mistaken for one", () => {
    const draft = draftWizardCampaign(
      { name: "Study", color: "#10b981" },
      { defaultHashtags: "#a #b", dailyVideos: 4 },
    );
    expect(draft.id).toBe("");
    expect(draft.brandId).toBeNull();
    expect(draft.name).toBe("Study");
    expect(draft.color).toBe("#10b981");
    expect(draft.defaultHashtags).toBe("#a #b");
    expect(draft.dailyVideos).toBe(4);
    // Unanswered facets fall back to the same defaults a fresh row would have.
    expect(draft.paymentPerVideo).toBeNull();
    expect(draft.cpmViewUnit).toBe(1000);
  });

  it("never lets a buffered value override the identity fields", () => {
    const draft = draftWizardCampaign(
      { name: "Real", color: "#111111" },
      { id: "spoofed", brandId: "brand-x", name: "Spoofed" },
    );
    expect(draft.id).toBe("");
    expect(draft.brandId).toBeNull();
    expect(draft.name).toBe("Real");
  });

  it("rejects a non-object buffered bag from storage rather than trusting it", () => {
    expect(readPendingFields(null)).toBeUndefined();
    expect(readPendingFields("nope")).toBeUndefined();
    expect(readPendingFields([1, 2])).toBeUndefined();
    expect(readPendingFields({})).toBeUndefined();
    expect(readPendingFields({ dailyVideos: 3 })).toEqual({ dailyVideos: 3 });
  });
});
