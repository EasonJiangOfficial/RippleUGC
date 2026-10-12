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
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { BOOSTED_CAMPAIGN_CREDITS_PER_MONTH } from "@/lib/plan/boosted-campaigns";
import { PREMIUM_POST_CREDITS } from "@/lib/plan/max-benefits";
import { PENDING_BOOST_NOTE } from "@/lib/creator/partner-call";

const mockUseCreditBalance = vi.fn();
vi.mock("@/components/credits/use-credit-balance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/credits/use-credit-balance")>()),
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
    json: async () => ({ entitledCount: (balance as { plan: string }).plan === "MAX" ? 3 : 1, remainingIncluded: 0, usedIncluded: 1, available: true, eligible: true, boosted: false, blockedReason: null, chargeCredits: 30, recurringCredits: 30 }),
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
  it("shows BOTH charges, read from the rate constants, next to the pending note", async () => {
    renderReview("BOOSTED");

    // The pending note STAYS: nothing has been charged at this point.
    expect(screen.queryByText(PENDING_BOOST_NOTE)).not.toBeInTheDocument();

    const price = await screen.findByTestId("boosted-price");
    // Asserted against the CONSTANTS, never a literal — if the rate table
    // moves, this test moves with it instead of passing a drifted number.
    expect(price.textContent).toContain(String(PREMIUM_POST_CREDITS));
    // Owner, 2026-09-04: "Don't mention dollars on this." Credits only, no $.
    expect(price.textContent).not.toContain("$");

    // ⛳ THE MONTHLY EXTRA IS BACK ON THE CARD, AND BOUNDED. Owner,
    // 2026-08-31: *"no for pro it's 1 boosted campaign included, with a
    // ceiling of 3"*. Pro's 2nd and 3rd deals ARE for sale at
    // `BOOSTED_CAMPAIGN_CREDITS_PER_MONTH`, so the chip must quote it — a
    // revision that deleted this chip also deleted the sale and made Pro
    // loss-making. Read from the rate table, never a literal.
    expect(price.textContent).toMatch(
      new RegExp(`${BOOSTED_CAMPAIGN_CREDITS_PER_MONTH} credits`),
    );

    // ...beside the live INCLUSION, which is a different number: PRO is 1.
    expect((await screen.findByTestId("boosted-included-count")).textContent).toMatch(
      /left of\s*1\s*included/i,
    );
  });

  it("MAX counts against THREE included, and prices the rest with NO cap", async () => {
    // ⬅️ INVERTED 2026-08-31. This asserted "Unlimited included", from a
    // revision that made MAX's INCLUSION `Infinity` as well as its ceiling.
    // The owner's actual model is *"3 boosted ugc deals are included in the
    // subscription, and the user can spend credits to do new ones for
    // unlimited amount after that theres no cap of how many they can pay
    // for"* — so the inclusion HAS a denominator and the ceiling does not.
    renderReview("BOOSTED", { metered: true, plan: "MAX" });

    expect((await screen.findByTestId("boosted-included-count")).textContent).toMatch(
      /left of\s*3\s*included/i,
    );
    // ⛳ AND THE PAID BAND IS OFFERED, WITHOUT PRINTING "Infinity" AS ITS
    // BOUND. MAX's ceiling is unbounded, so the chip says it in words.
    const chip = (await screen.findByTestId("boosted-price")).textContent ?? "";
    expect(chip).toMatch(/no cap/i);
    expect(chip).not.toContain("Infinity");
  });

  it("says WHEN the monthly charge falls due, and does not claim money has moved", async () => {
    renderReview("BOOSTED");

    const timing = await screen.findByTestId("boosted-cost-timing");
    expect(timing.textContent).toMatch(/30 credits are charged when you finish setup/i);
    expect(timing.textContent).not.toMatch(/marks your call as done/i);
    expect(timing.textContent).toMatch(/30 credits each billing period/i);
    expect(screen.getByRole("button", { name: "Finish setup: 30 credits" })).toBeEnabled();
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
    expect(screen.queryByText(PENDING_BOOST_NOTE)).not.toBeInTheDocument();
    expect(screen.queryByTestId("boosted-price")).not.toBeInTheDocument();
    expect(screen.queryByTestId("boosted-cost-timing")).not.toBeInTheDocument();
  });
});

it("does not let loading or failed quotes trigger a purchase", async () => {
  mockUseCreditBalance.mockReturnValue({ balance: { plan: "PRO", metered: true }, loading: false });
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  const finish = vi.fn();
  render(<StepReview campaign={CAMPAIGN} onFinish={finish} onBack={() => {}} finishing={false} fulfilment="BOOSTED" />);
  const button = screen.getByRole("button", { name: /checking boost price/i });
  fireEvent.click(button);
  expect(finish).not.toHaveBeenCalled();
  await screen.findByText(/couldn't check the boost price/i);
  expect(button).toBeDisabled();
  expect(screen.getByRole("button", { name: /retry price check/i })).toBeEnabled();
});
it("passes the included zero quote only on finish", async () => {
  mockUseCreditBalance.mockReturnValue({ balance: { plan: "PRO", metered: true }, loading: false });
  vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, json: async () => ({ available: true, eligible: true, chargeCredits: 0, recurringCredits: 0, blockedReason: null, usedIncluded: 0 }) } as Response);
  const finish = vi.fn();
  render(<StepReview campaign={CAMPAIGN} onFinish={finish} onBack={() => {}} finishing={false} fulfilment="BOOSTED" />);
  expect(finish).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("button", { name: "Finish setup: included" }));
  expect(finish).toHaveBeenCalledWith(0);
});

describe("StepReview · a FULL admin's boosted deal is included, not priced", () => {
  const ADMIN_QUOTE = { available: true, eligible: true, boosted: false, blockedReason: null, chargeCredits: 30, recurringCredits: 30, shortfallCredits: 0, entitledCount: 3, remainingIncluded: 0, usedIncluded: 3 };

  it("an admin reads 'Included for admins', with no charge or renewal sentence, and still finishes at the real price", async () => {
    mockUseCreditBalance.mockReturnValue({ balance: { metered: false, unlimited: true, plan: "MAX" }, loading: false });
    vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, json: async () => ({ ...ADMIN_QUOTE, unlimited: true }) } as Response);
    const finish = vi.fn();
    render(<StepReview campaign={CAMPAIGN} onFinish={finish} onBack={() => {}} finishing={false} fulfilment="BOOSTED" />);

    const button = await screen.findByRole("button", { name: "Finish setup: included" });
    const price = await screen.findByTestId("boosted-price");
    expect(price.textContent).toBe("Included for admins");
    expect(document.body.textContent).not.toMatch(/credits are charged|each billing period|credits a month|per platform, per post/i);
    expect(screen.queryByTestId("boosted-cost-timing")).not.toBeInTheDocument();
    fireEvent.click(button);
    // The POST's accepted maximum stays the server price; the debit waives it.
    expect(finish).toHaveBeenCalledWith(30);
  });

  it("a creator given the same quote WITHOUT the flag still reads the price", async () => {
    mockUseCreditBalance.mockReturnValue({ balance: { metered: true, plan: "MAX" }, loading: false });
    vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, json: async () => ADMIN_QUOTE } as Response);
    render(<StepReview campaign={CAMPAIGN} onFinish={() => {}} onBack={() => {}} finishing={false} fulfilment="BOOSTED" />);

    expect(await screen.findByRole("button", { name: "Finish setup: 30 credits" })).toBeEnabled();
    expect((await screen.findByTestId("boosted-cost-timing")).textContent).toMatch(/30 credits are charged when you finish setup/i);
    expect(screen.queryByText("Included for admins")).not.toBeInTheDocument();
  });
});
