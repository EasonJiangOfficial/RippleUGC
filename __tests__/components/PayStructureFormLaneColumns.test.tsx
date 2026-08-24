// @vitest-environment jsdom
/**
 * PayStructureForm — the opt-in two-column lane layout.
 *
 * The UGC deal page turns this on while editing, where the form has the card's
 * full width; a 775px single stack beside a ~230px earnings summary was the
 * dead space the owner reported. Everywhere else (create wizard, onboarding,
 * the JOIN replica) the form still renders in a narrow column and MUST be
 * unchanged, so the default is asserted here as well as the opt-in.
 *
 * Deliberately a grid of two fixed groups and NOT `columns-2`: a CSS
 * multi-column flow fragments the boxes it balances, and every money input in
 * this form hangs its "$" off an `absolute` span inside a `relative` wrapper.
 * Measured on 2026-08-24, that stranded the last bonus tier's "$" alone at the
 * top of column two.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import {
  PayStructureForm,
  type PayStructureValues,
} from "@/components/campaigns/PayStructureForm";

const VALUES: PayStructureValues = {
  paymentPerVideo: 25,
  basePayMinViews: 1000,
  viewBonuses: [],
  viewBonusMode: "REPLACE",
  cpmRate: null,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmMinViews: null,
  cpmTiers: null,
  cpmMode: "ADD",
  tierEvaluationMode: "PER_VIDEO",
  viewAggregationMode: "HIGHEST",
  viewFreezeDays: 14,
  retainerEnabled: false,
  retainerAmount: null,
  flatRateEnabled: false,
  flatRateAmount: null,
};

function renderForm(laneColumns?: boolean) {
  const { container } = render(
    <PayStructureForm
      initial={VALUES}
      saving={false}
      onSubmit={() => {}}
      laneColumns={laneColumns}
    />,
  );
  return container.querySelector("fieldset") as HTMLFieldSetElement;
}

describe("PayStructureForm — laneColumns", () => {
  it("stacks the lanes by default, so every narrow-column caller is unchanged", () => {
    const fieldset = renderForm();
    expect(fieldset.className).toContain("space-y-2.5");
    expect(fieldset.className).not.toContain("grid");
    expect(fieldset.className).not.toContain("columns-2");
  });

  it("sits the two lane groups side by side when asked", () => {
    const fieldset = renderForm(true);
    expect(fieldset.className).toContain("md:grid");
    expect(fieldset.className).toContain("md:grid-cols-2");
    // items-start, because heights are never equalised.
    expect(fieldset.className).toContain("md:items-start");
  });

  it("never uses a CSS multi-column flow — it fragments the money inputs", () => {
    expect(renderForm(true).className).not.toContain("columns-2");
  });

  it("splits into exactly two groups either way, so the split point cannot drift", () => {
    for (const laneColumns of [undefined, true]) {
      const fieldset = renderForm(laneColumns);
      const groups = [...fieldset.children].filter((c) =>
        c.className.includes("space-y-2.5"),
      );
      expect(groups).toHaveLength(2);
    }
  });
});
