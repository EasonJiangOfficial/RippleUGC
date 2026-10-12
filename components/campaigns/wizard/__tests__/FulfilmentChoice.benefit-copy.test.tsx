// @vitest-environment jsdom
/**
 * REGRESSION — "the screen where someone first chooses boosted states a PRICE
 * and not a VALUE, in words only we understand".
 *
 * Owner, verbatim: "make sure people understand that a boosted campaign allows
 * them to auto-post and auto-warm up when they try to upgrade to a boosted
 * campaign across all the different screens with that". A price with no benefit
 * beside it reads as a tax.
 *
 * Two separate faults on this screen:
 *   1. INTERNAL VOCABULARY. "our partner's phone farm" and "the partner rail"
 *      are our words, not the customer's — the ineligible branch told a creator
 *      their plan does not include a thing they have never heard of.
 *   2. AN UNVERIFIABLE CLAIM. "so the platform treats them the way it treats a
 *      real person posting" promises how Instagram and TikTok will behave. We
 *      do not control that, and this repo has already been bitten three times
 *      by copy promising what the code cannot honour.
 *
 * The strings live in lib/plan/boosted-campaigns.ts so every boosted surface
 * says the same thing; this test asserts THIS screen renders them rather than
 * re-drafting its own. That shared-source property is the point — two screens
 * describing the same product differently is the failure being prevented.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  BOOSTED_BENEFIT_HEADLINE,
  BOOSTED_BENEFIT_POINTS,
} from "@/lib/plan/boosted-campaigns";

const mockUseCreditBalance = vi.fn();
vi.mock("@/components/credits/use-credit-balance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/credits/use-credit-balance")>()),
  useCreditBalance: () => mockUseCreditBalance(),
}));

import { FulfilmentChoice } from "@/components/campaigns/wizard/FulfilmentChoice";

function renderAt(plan: string) {
  mockUseCreditBalance.mockReturnValue({
    balance: { plan, balanceCredits: 500 },
    loading: false,
  });
  return render(<FulfilmentChoice value={null} onChange={() => {}} />);
}

/**
 * The BOOSTED option's own copy.
 *
 * Scoped deliberately rather than asserting over the whole screen: the shared
 * `PLAN_RAILS_SUMMARY` header (lib/plan-features.ts) still says "phone-farm
 * rail", and it also renders on app/page.tsx and the pricing pages, which this
 * change does not own. That one string is reported separately so it gets fixed
 * ONCE for every surface instead of diverging per screen.
 */
function boostedCopy(container: HTMLElement): string {
  const label = container.querySelector('input[value="BOOSTED"]')?.closest("label");
  return (label?.textContent ?? "").toLowerCase();
}

describe("the boosted choice names what the customer gets, in their words", () => {
  it("renders the shared benefit headline and the capability points", () => {
    renderAt("PRO");

    expect(screen.getByText(BOOSTED_BENEFIT_HEADLINE)).toBeInTheDocument();
    for (const point of BOOSTED_BENEFIT_POINTS) {
      expect(screen.getByText(point)).toBeInTheDocument();
    }
  });

  it("uses no internal vocabulary in the boosted option's own copy", () => {
    const { container } = renderAt("PRO");
    const text = boostedCopy(container);

    for (const jargon of ["partner rail", "phone farm", "premium rail", "fulfilment"]) {
      expect(text).not.toContain(jargon);
    }
  });

  it("promises nothing about how the platforms will react", () => {
    const { container } = renderAt("PRO");
    const text = boostedCopy(container);

    // We do not control Instagram or TikTok. Saying we do is the class of
    // claim this repo keeps getting burned by.
    expect(text).not.toContain("treats them the way");
    expect(text).not.toContain("real person posting");
  });

  it("still explains the benefit to a creator whose plan cannot boost yet", () => {
    // The upgrade prompt is exactly where the value has to be legible — this is
    // the screen that asks them to pay more.
    renderAt("LITE");

    expect(screen.getByText(BOOSTED_BENEFIT_HEADLINE)).toBeInTheDocument();
    expect(screen.getByTestId("boosted-ineligible")).toBeInTheDocument();
  });
});
