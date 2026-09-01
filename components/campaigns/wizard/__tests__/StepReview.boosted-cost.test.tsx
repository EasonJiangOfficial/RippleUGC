// @vitest-environment jsdom
/**
 * REGRESSION — the LAST screen before a boosted UGC Deal is created showed no
 * price at all.
 *
 * Owner, 2026-08-26, verbatim: *"you need to mention the cost of editing in all
 * these surfaces involvign sendign clips to be edited into a vieo, I dont see a
 * credit cost for anythign right now in the ui"*, scoped to include *"posting
 * with boosted campaigns becuase of autowarmup and posting cost"*.
 *
 * Step 1 (FulfilmentChoice) priced boosted correctly; Step 7 rendered only the
 * boosted mark and the pending-boost note, so the moment the creator actually
 * confirms carried no number. Both now render the SAME
 * `BoostedDealCostSummary`, so the two can never disagree.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import { BOOSTED_CAMPAIGN_CREDITS_PER_MONTH } from "@/lib/plan/boosted-campaigns";
import { PREMIUM_POST_CREDITS } from "@/lib/plan/max-benefits";
import { PENDING_BOOST_NOTE } from "@/lib/creator/partner-call";

const mockUseCreditBalance = vi.fn();
vi.mock("@/components/credits/use-credit-balance", () => ({
  useCreditBalance: () => mockUseCreditBalance(),
}));

import { StepReview } from "@/components/campaigns/wizard/StepReview";
import type { WizardCampaign } from "@/components/onboarding/wizard-core";

const CAMPAIGN = {
  id: "c1",
  name: "Test deal",
  color: "#123456",
  defaultHashtags: null,
  dailyVideos: 1,
  paymentPerVideo: null,
} as unknown as WizardCampaign;

function renderReview(
  fulfilment: "NORMAL" | "BOOSTED",
  balance: unknown = { metered: true, plan: "PRO" },
) {
  mockUseCreditBalance.mockReturnValue({
    balance,
    loading: false,
    failed: false,
    reload: async () => {},
  });
  vi.spyOn(globalThis, "fetch").mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ usedIncluded: 0 }),
  } as Response);
  render(
    <StepReview
      campaign={CAMPAIGN}
      onFinish={() => {}}
      onBack={() => {}}
      finishing={false}
      fulfilment={fulfilment}
    />,
  );
}

describe("StepReview · a boosted UGC Deal is priced where it is confirmed", () => {
  it("shows the ONE charge that survives, read from the rate constants, next to the pending note", async () => {
    renderReview("BOOSTED");

    // The pending note STAYS: nothing has been charged at this point.
    expect(screen.getByText(PENDING_BOOST_NOTE)).toBeInTheDocument();

    const price = await screen.findByTestId("boosted-price");
    // Asserted against the CONSTANTS, never a literal — if the rate table
    // moves, this test moves with it instead of passing a drifted number.
    expect(price.textContent).toContain(String(PREMIUM_POST_CREDITS));
    expect(price.textContent).toContain(`$${PREMIUM_POST_CREDITS.toFixed(2)}`);

    // ⬅️ INVERTED 2026-08-31 — the title said "both charges" and this block
    // asserted `BOOSTED_CAMPAIGN_CREDITS_PER_MONTH` was ON the card. Owner,
    // verbatim: *"For Pro Yeah limited to three boosted campaigns. Once they
    // meet the three, then obviously make them upgrade to max, which is
    // unlimited boosted campaigns."* There is no extra boosted deal to buy
    // any more, so the monthly figure must not be quoted on the last screen
    // before the deal is created. Still read from the rate table, so a price
    // change cannot leave this guard checking a stale number.
    expect(price.textContent).not.toContain(
      `$${BOOSTED_CAMPAIGN_CREDITS_PER_MONTH.toFixed(2)}`,
    );
    expect(price.textContent).not.toMatch(
      new RegExp(`${BOOSTED_CAMPAIGN_CREDITS_PER_MONTH} credits`),
    );

    // What replaces it: the live inclusion. PRO is three since the ruling.
    expect((await screen.findByTestId("boosted-included-count")).textContent).toMatch(
      /left of\s*3\s*included/i,
    );
  });

  it("MAX reads 'Unlimited included' — the inclusion has no denominator to count against", async () => {
    // Owner, 2026-08-31: *"upgrade to max, which is unlimited boosted
    // campaigns"*. MAX's inclusion is `Infinity`, so "N left of Infinity" is
    // not a sentence — `formatIncludedCount`/`isUnlimitedIncluded` say it in
    // words instead. New assertion, added with the ruling.
    renderReview("BOOSTED", { metered: true, plan: "MAX" });

    expect((await screen.findByTestId("boosted-included-count")).textContent).toMatch(
      /unlimited included/i,
    );
  });

  it("says WHEN the monthly charge falls due, and does not claim money has moved", async () => {
    renderReview("BOOSTED");

    const timing = await screen.findByTestId("boosted-cost-timing");
    expect(timing.textContent).toMatch(/nothing is charged today/i);
    expect(timing.textContent).toMatch(/marks your call as done/i);
    expect(timing.textContent).toMatch(/renews every billing period/i);
  });

  it("a normal UGC Deal is priced at nothing, so no boosted figure appears", () => {
    renderReview("NORMAL");
    expect(screen.queryByTestId("boosted-price")).not.toBeInTheDocument();
  });

  // Q8 — a plan that cannot boost (and is not credit metered) is shown NO
  // figure at all, not a zero. Same guard FulfilmentChoice has always used
  // (`isExternalHandoffPlan`), moved with the block rather than re-derived.
  it("a non-boosting, unmetered plan sees no figure, not a zero", () => {
    renderReview("BOOSTED", { metered: false, plan: "LITE" });
    expect(screen.getByText(PENDING_BOOST_NOTE)).toBeInTheDocument();
    expect(screen.queryByTestId("boosted-price")).not.toBeInTheDocument();
    expect(screen.queryByTestId("boosted-cost-timing")).not.toBeInTheDocument();
  });
});
