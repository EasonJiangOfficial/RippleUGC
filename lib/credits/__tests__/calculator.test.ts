// Rewritten 2026-10-21: the owner made credits editing-only ("disable the
// credits system except for editing"), so the posting / boosted / brand-quote
// cases this file used to pin are no longer the spec.
import { describe, expect, it } from "vitest";
import { calculateCreditUsage, planEditingEconomics } from "../calculator";
import { priceCredits } from "../rates";

describe("calculateCreditUsage (editing only)", () => {
  it("prices edits only, at the EDIT rate", () => {
    expect(calculateCreditUsage({ editedVideos: 10 })).toMatchObject({ ok: true, editedVideos: 10, editingCredits: priceCredits("EDIT", 10), totalCredits: 40 });
    expect(calculateCreditUsage({ editedVideos: "0" })).toMatchObject({ ok: true, totalCredits: 0 });
  });
  it("carries no posting or boosted figure", () => {
    const result = calculateCreditUsage({ editedVideos: 3 });
    expect(result).not.toHaveProperty("postingCredits");
    expect(result).not.toHaveProperty("dealCredits");
  });
  it.each(["", "-1", "1.5", "1e3", "abc"])("refuses %j", (editedVideos) => {
    expect(calculateCreditUsage({ editedVideos })).toMatchObject({ ok: false, errors: { editedVideos: expect.any(String) } });
  });
});

describe("planEditingEconomics", () => {
  it("Pro: 56 credits = 14 edits, $49 editor pay on $69, 29% margin", () => {
    const row = planEditingEconomics({ monthlyListPrice: 69, includedCredits: 56, editCents: 350 });
    expect(row).toMatchObject({ edits: 14, directCostCents: 4900, contributionCents: 2000 });
    expect(Math.round(row.marginPercent!)).toBe(29);
  });
  it("Max: 80 credits = 20 edits, $70 editor pay on $99, 29% margin", () => {
    const row = planEditingEconomics({ monthlyListPrice: 99, includedCredits: 80, editCents: 350 });
    expect(row).toMatchObject({ edits: 20, directCostCents: 7000, contributionCents: 2900 });
    expect(Math.round(row.marginPercent!)).toBe(29);
  });
  it("has no margin at a $0 price", () => {
    expect(planEditingEconomics({ monthlyListPrice: 0, includedCredits: 0, editCents: 350 }).marginPercent).toBeNull();
  });
});
