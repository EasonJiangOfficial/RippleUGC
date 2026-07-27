// @vitest-environment jsdom
/**
 * PayStructureForm — CPM lane seeding + clearing on TIERS-ONLY configs
 * (#955 adversarial verifier).
 *
 * The lie this pins against: `hasCpmValues` used to look ONLY at cpmRate, so
 * a campaign whose CPM lane is a tier schedule (cpmRate null, cpmTiers set)
 * seeded the editor with "CPM off" — while the engine (hasActiveCpm /
 * resolveRowRate) treats non-empty tiers as an ACTIVE CPM lane and kept
 * paying it. Worse, toggling CPM off submitted only `cpmRate: null` and left
 * the tiers behind — "off" that still paid.
 *
 *  1. tiers-only config seeds the CPM lane ON (aria-pressed on the toggle);
 *  2. toggling the lane OFF submits cpmRate null AND cpmTiers [] (the whole
 *     lane clears);
 *  3. regression pin: a flat-rate config still seeds ON, exactly as before.
 */
import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

import {
  PayStructureForm,
  hasCpmValues,
  type PayStructureValues,
} from "@/components/campaigns/PayStructureForm";

const TIERS_ONLY: PayStructureValues = {
  paymentPerVideo: 10,
  basePayMinViews: 0,
  viewBonuses: [],
  viewBonusMode: "REPLACE",
  cpmRate: null, // no flat rate…
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmTiers: [{ views: 500_000, ratePerUnit: 1.5 }], // …but a live tier lane
  cpmMinViews: null,
  cpmMode: "ADD",
  tierEvaluationMode: "PER_VIDEO",
  viewAggregationMode: "HIGHEST",
  viewFreezeDays: null,
  retainerEnabled: false,
  retainerAmount: null,
  flatRateEnabled: false,
  flatRateAmount: null,
};

function cpmToggle(): HTMLElement {
  return screen.getByRole("button", { name: "CPM" });
}

describe("hasCpmValues — tier schedules activate the lane", () => {
  it("true for tiers-only, flat-rate-only, and both; false when neither", () => {
    expect(hasCpmValues({ cpmRate: null, cpmTiers: TIERS_ONLY.cpmTiers })).toBe(true);
    expect(hasCpmValues({ cpmRate: 2.5, cpmTiers: null })).toBe(true);
    expect(hasCpmValues({ cpmRate: 2.5, cpmTiers: TIERS_ONLY.cpmTiers })).toBe(true);
    expect(hasCpmValues({ cpmRate: null, cpmTiers: null })).toBe(false);
    expect(hasCpmValues({ cpmRate: null, cpmTiers: [] })).toBe(false);
    expect(hasCpmValues({ cpmRate: 0, cpmTiers: [] })).toBe(false);
  });
});

describe("PayStructureForm — tiers-only CPM config", () => {
  it("seeds the CPM lane ON (the editor no longer lies about an active lane)", () => {
    render(
      <PayStructureForm
        initial={TIERS_ONLY}
        saving={false}
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(cpmToggle().getAttribute("aria-pressed")).toBe("true");
  });

  it("toggling CPM OFF clears the WHOLE lane on submit: cpmRate null AND cpmTiers []", () => {
    const onSubmit = vi.fn();
    render(
      <PayStructureForm
        initial={TIERS_ONLY}
        saving={false}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(cpmToggle()); // ON (seeded from tiers) → OFF
    // The bonus lane may now be the only one on; submit via the Save button.
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const body = onSubmit.mock.calls[0][0] as Record<string, unknown>;
    expect(body.cpmRate).toBeNull();
    expect(body.cpmTiers).toEqual([]);
  });

  it("regression pin: a flat-rate config still seeds the lane ON", () => {
    render(
      <PayStructureForm
        initial={{ ...TIERS_ONLY, cpmRate: 2.5, cpmTiers: null }}
        saving={false}
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(cpmToggle().getAttribute("aria-pressed")).toBe("true");
  });
});
