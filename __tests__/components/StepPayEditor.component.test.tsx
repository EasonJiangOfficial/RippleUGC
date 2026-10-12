// @vitest-environment jsdom
/**
 * Onboarding Step 4 (StepPay) — the shared campaign pay editor
 * (components/campaigns/PayStructureForm, the same form the Finances page's
 * CampaignPayEditor renders) wired to the wizard's onSave.
 *
 * Adversarial coverage — this step edits creator PAY:
 *  - renders the full editor (base pay, min views for base pay, bonus/CPM
 *    toggle, seeded tier rows);
 *  - saves the exact PATCH /api/campaigns/[id] body (ADD mode for a fresh
 *    campaign, tiers filtered, cpmRate cleared) and advances;
 *  - REJECTS negative and absurd (> $1M / > 1e9 views) values client-side:
 *    onSave is never called with garbage, Continue is disabled, and a
 *    role="alert" message explains why;
 *  - all-blank tiers save as [] (empty tiers handled) and still advance;
 *  - toggling bonuses OFF clears viewBonuses in a CPM-only body; BOTH lanes
 *    on saves bonuses AND CPM in one body (owner 2026-07-22 mix and match);
 *  - an onSave error message surfaces and the wizard does NOT advance;
 *  - a resumed CPM campaign opens with the CPM lane on and values prefilled.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

// framer-motion: render plain elements so animations don't gate visibility.
vi.mock("framer-motion", async () => {
  const ReactMod = await import("react");
  return {
    motion: new Proxy(
      {},
      {
        get:
          () =>
          ({ children }: Record<string, unknown>) =>
            ReactMod.createElement("div", {}, children as React.ReactNode),
      },
    ),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  };
});

import { StepPay } from "@/components/onboarding/StepPay";
import type { WizardCampaign } from "@/components/onboarding/wizard-core";

const FRESH_CAMPAIGN: WizardCampaign = {
  id: "camp_1",
  name: "Test Campaign",
  color: "#2563eb",
  brandId: null,
  defaultHashtags: null,
  dailyVideos: 1,
  paymentPerVideo: null,
  basePayMinViews: 0,
  viewBonuses: null,
  viewBonusMode: "REPLACE", // DB default — the step must still save ADD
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

function setup(campaign: WizardCampaign = FRESH_CAMPAIGN, saveResult: string | null = null) {
  const onSave = vi.fn().mockResolvedValue(saveResult);
  const onNext = vi.fn();
  const onBack = vi.fn();
  render(<StepPay campaign={campaign} onSave={onSave} onNext={onNext} onBack={onBack} />);
  return { onSave, onNext, onBack };
}

const basePayInput = () => screen.getByLabelText("Base pay per video");
const minViewsInput = () => screen.getByLabelText("Minimum views for base pay");
const continueButton = () => screen.getByRole("button", { name: /Continue/i });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("StepPay — renders the shared pay editor", () => {
  it("shows base pay, min views, the bonus/CPM toggle and the 5 seeded tier rows", () => {
    setup();
    expect(basePayInput()).toBeInTheDocument();
    expect(minViewsInput()).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "View bonuses" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "CPM" })).toBeInTheDocument();
    // lib/pay-tier-seeds pre-seeds 10K/50K/100K/500K/1M rows with blank pay.
    const tierViews = screen.getAllByLabelText("Bonus tier views");
    expect(tierViews.map((i) => (i as HTMLInputElement).value)).toEqual([
      "10000",
      "50000",
      "100000",
      "500000",
      "1000000",
    ]);
    expect(screen.getAllByLabelText("Bonus tier amount")).toHaveLength(5);
  });

  it("opens in the CPM lane with values prefilled when resuming a CPM campaign", () => {
    setup({
      ...FRESH_CAMPAIGN,
      paymentPerVideo: 10,
      basePayMinViews: 500,
      cpmRate: 2.5,
      cpmViewUnit: 1000,
      cpmCapViews: 500_000,
    });
    expect(screen.getByRole("button", { name: "CPM" })).toHaveAttribute("aria-pressed", "true");
    expect((screen.getByLabelText("CPM rate") as HTMLInputElement).value).toBe("2.5");
    expect((screen.getByLabelText("CPM cap views") as HTMLInputElement).value).toBe("500000");
    expect((basePayInput() as HTMLInputElement).value).toBe("10");
    expect((minViewsInput() as HTMLInputElement).value).toBe("500");
  });
});

describe("StepPay — saving", () => {
  it("saves base pay + min views + filled tiers with ADD mode and advances", async () => {
    const { onSave, onNext } = setup();
    fireEvent.change(basePayInput(), { target: { value: "25" } });
    fireEvent.change(minViewsInput(), { target: { value: "1000" } });
    fireEvent.change(screen.getAllByLabelText("Bonus tier amount")[0], {
      target: { value: "50" },
    });
    fireEvent.click(continueButton());
    await waitFor(() => expect(onNext).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({
      paymentPerVideo: 25,
      basePayMinViews: 1000,
      // CPM lane off clears the WHOLE lane: flat rate AND tier schedule
      // (non-empty tiers alone keep the engine's CPM lane active).
      cpmRate: null,
      cpmTiers: [],
      // The lane-off clear now covers the cap/min gates and the advanced pair
      // too — the shared form is the only editor for all of them (B1).
      cpmCapViews: null,
      cpmMinViews: null,
      cpmMode: "ADD",
      tierEvaluationMode: "PER_VIDEO",
      viewBonuses: [{ views: 10_000, bonus: 50 }],
      viewBonusMode: "ADD",
      viewAggregationMode: "HIGHEST",
      // Prefilled by the form (owner 2026-07-26) — the wizard now persists an
      // EXPLICIT 14 rather than null/inherit, matching what lib/brand-campaign.ts
      // already stamps on new brand campaigns.
      viewFreezeDays: 14,
      retainerEnabled: false,
      retainerAmount: null,
      flatRateEnabled: false,
      flatRateAmount: null,
    });
  });

  it("handles all-blank tiers: saves viewBonuses [] and still advances", async () => {
    const { onSave, onNext } = setup();
    fireEvent.click(continueButton());
    await waitFor(() => expect(onNext).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({
      paymentPerVideo: null,
      basePayMinViews: 0,
      cpmRate: null,
      cpmTiers: [],
      cpmCapViews: null,
      cpmMinViews: null,
      cpmMode: "ADD",
      tierEvaluationMode: "PER_VIDEO",
      viewBonuses: [],
      viewBonusMode: "ADD",
      viewAggregationMode: "HIGHEST",
      // Prefilled by the form (owner 2026-07-26) — the wizard now persists an
      // EXPLICIT 14 rather than null/inherit, matching what lib/brand-campaign.ts
      // already stamps on new brand campaigns.
      viewFreezeDays: 14,
      retainerEnabled: false,
      retainerAmount: null,
      flatRateEnabled: false,
      flatRateAmount: null,
    });
  });

  it("CPM only (bonuses toggled OFF): clears viewBonuses in the same body", async () => {
    const { onSave, onNext } = setup();
    fireEvent.click(screen.getByRole("button", { name: "CPM" }));
    // The bonus lane starts ON for a fresh campaign — toggle it OFF for a
    // CPM-only structure; the body must clear the bonus lane.
    fireEvent.click(screen.getByRole("button", { name: "View bonuses" }));
    fireEvent.change(screen.getByLabelText("CPM rate"), { target: { value: "2.5" } });
    fireEvent.click(continueButton());
    await waitFor(() => expect(onNext).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({
      paymentPerVideo: null,
      basePayMinViews: 0,
      viewBonuses: [],
      cpmRate: 2.5,
      cpmViewUnit: 1000,
      cpmCapViews: null,
      cpmMinViews: null,
      // cpmTiers + the advanced pair ride in every CPM-on body now: the shared
      // form's "Advanced CPM" disclosure is their only editor (B1), so it is
      // authoritative for them rather than letting the caller merge them in.
      cpmTiers: [],
      cpmMode: "ADD",
      tierEvaluationMode: "PER_VIDEO",
      viewAggregationMode: "HIGHEST",
      // Prefilled by the form (owner 2026-07-26) — the wizard now persists an
      // EXPLICIT 14 rather than null/inherit, matching what lib/brand-campaign.ts
      // already stamps on new brand campaigns.
      viewFreezeDays: 14,
      retainerEnabled: false,
      retainerAmount: null,
      flatRateEnabled: false,
      flatRateAmount: null,
    });
  });

  it("BOTH lanes on: one body carries view bonuses AND CPM (mix and match)", async () => {
    const { onSave, onNext } = setup();
    fireEvent.change(screen.getAllByLabelText("Bonus tier amount")[0], {
      target: { value: "50" },
    });
    fireEvent.click(screen.getByRole("button", { name: "CPM" }));
    fireEvent.change(screen.getByLabelText("CPM rate"), { target: { value: "2.5" } });
    fireEvent.click(continueButton());
    await waitFor(() => expect(onNext).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({
      paymentPerVideo: null,
      basePayMinViews: 0,
      viewBonuses: [{ views: 10_000, bonus: 50 }],
      viewBonusMode: "ADD",
      cpmRate: 2.5,
      cpmViewUnit: 1000,
      cpmCapViews: null,
      cpmMinViews: null,
      // cpmTiers + the advanced pair ride in every CPM-on body now: the shared
      // form's "Advanced CPM" disclosure is their only editor (B1), so it is
      // authoritative for them rather than letting the caller merge them in.
      cpmTiers: [],
      cpmMode: "ADD",
      tierEvaluationMode: "PER_VIDEO",
      viewAggregationMode: "HIGHEST",
      // Prefilled by the form (owner 2026-07-26) — the wizard now persists an
      // EXPLICIT 14 rather than null/inherit, matching what lib/brand-campaign.ts
      // already stamps on new brand campaigns.
      viewFreezeDays: 14,
      retainerEnabled: false,
      retainerAmount: null,
      flatRateEnabled: false,
      flatRateAmount: null,
    });
  });

  it("surfaces an onSave error and does NOT advance", async () => {
    const { onSave, onNext } = setup(FRESH_CAMPAIGN, "A campaign save failed");
    fireEvent.change(basePayInput(), { target: { value: "25" } });
    fireEvent.click(continueButton());
    await waitFor(() =>
      expect(screen.getByText("A campaign save failed")).toBeInTheDocument(),
    );
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onNext).not.toHaveBeenCalled();
  });
});

describe("StepPay — rejects garbage money values client-side", () => {
  it("negative base pay: alert shown, Continue disabled, onSave never called", async () => {
    const { onSave, onNext } = setup();
    fireEvent.change(basePayInput(), { target: { value: "-5" } });
    expect(
      screen.getByText(/Base pay must be a non-negative number/i),
    ).toBeInTheDocument();
    expect(continueButton()).toBeDisabled();
    fireEvent.click(continueButton());
    await Promise.resolve();
    expect(onSave).not.toHaveBeenCalled();
    expect(onNext).not.toHaveBeenCalled();
  });

  it("absurd base pay (1e300, over the $1M cap): blocked", () => {
    const { onSave } = setup();
    fireEvent.change(basePayInput(), { target: { value: "1e300" } });
    expect(screen.getByText(/Base pay can't exceed/i)).toBeInTheDocument();
    expect(continueButton()).toBeDisabled();
    fireEvent.click(continueButton());
    expect(onSave).not.toHaveBeenCalled();
  });

  it("negative min views: blocked", () => {
    const { onSave } = setup();
    fireEvent.change(minViewsInput(), { target: { value: "-100" } });
    expect(
      screen.getByText(/Minimum views for base pay must be a non-negative number/i),
    ).toBeInTheDocument();
    expect(continueButton()).toBeDisabled();
    fireEvent.click(continueButton());
    expect(onSave).not.toHaveBeenCalled();
  });

  it("negative tier bonus: blocked", () => {
    const { onSave } = setup();
    fireEvent.change(screen.getAllByLabelText("Bonus tier amount")[0], {
      target: { value: "-50" },
    });
    expect(
      screen.getByText(/View bonus tiers must use non-negative numbers/i),
    ).toBeInTheDocument();
    expect(continueButton()).toBeDisabled();
    fireEvent.click(continueButton());
    expect(onSave).not.toHaveBeenCalled();
  });

  it("negative CPM rate: blocked in the CPM lane", () => {
    const { onSave } = setup();
    fireEvent.click(screen.getByRole("button", { name: "CPM" }));
    fireEvent.change(screen.getByLabelText("CPM rate"), { target: { value: "-1" } });
    expect(
      screen.getByText(/CPM rate must be a non-negative number/i),
    ).toBeInTheDocument();
    expect(continueButton()).toBeDisabled();
    fireEvent.click(continueButton());
    expect(onSave).not.toHaveBeenCalled();
  });

  it("garbage typed into a lane toggled OFF never blocks the save", () => {
    setup();
    // Poison the CPM lane, then toggle it OFF — the CPM garbage is cleared on
    // submit, so it must not gate the save.
    fireEvent.click(screen.getByRole("button", { name: "CPM" }));
    fireEvent.change(screen.getByLabelText("CPM rate"), { target: { value: "-1" } });
    fireEvent.click(screen.getByRole("button", { name: "CPM" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(continueButton()).not.toBeDisabled();
  });
});
