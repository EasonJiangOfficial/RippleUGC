// @vitest-environment jsdom
/**
 * Onboarding Step 3 (StepDailyLimit) — 'Auto Poster' copy-sweep pin.
 *
 * Owner directive (verbatim): "Changes to Add to Auto Poster instead of Post
 * Planner" — both the read-only (brand-set limit) and editable sub-copy used
 * to say "The post planner builds..."; both must now say "The Auto Poster
 * builds...".
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { StepDailyLimit } from "@/components/onboarding/StepDailyLimit";
import type { WizardCampaign } from "@/components/onboarding/wizard-core";

const campaign: WizardCampaign = {
  id: "camp_1",
  name: "Test Campaign",
  color: "#2563eb",
  brandId: "brand_1",
  defaultHashtags: null,
  dailyVideos: 3,
  paymentPerVideo: null,
  basePayMinViews: 0,
  viewBonuses: null,
  viewBonusMode: "ADD",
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

describe("StepDailyLimit — 'Auto Poster' copy sweep", () => {
  it("editable sub-copy says 'The Auto Poster builds...'", () => {
    render(
      <StepDailyLimit
        campaign={campaign}
        onSave={vi.fn().mockResolvedValue(null)}
        onNext={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    expect(
      screen.getByText(/The Auto Poster builds a slot for each one/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/post planner/i)).not.toBeInTheDocument();
  });

  it("read-only (brand-set) sub-copy says 'The Auto Poster builds...'", () => {
    render(
      <StepDailyLimit
        campaign={campaign}
        onSave={vi.fn().mockResolvedValue(null)}
        onNext={vi.fn()}
        onBack={vi.fn()}
        readOnly
      />,
    );
    expect(
      screen.getByText(/The Auto Poster builds this many slots per day/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/post planner/i)).not.toBeInTheDocument();
  });
});
