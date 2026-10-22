// @vitest-environment jsdom
/**
 * ═══ THE PRE-V2 LOYALTY DISCOUNT, ASSERTED FROM THE SCREEN ════════════════
 *
 * Owner, 2026-09-01: *"for the pre v2 loyalty yeah make sure 30% first month
 * shows up on the decision screen for them"*. So the requirement is not "the
 * coupon is attached at checkout" — it is that the person SEES it before they
 * choose, with the first month AND the price after both legible, and that
 * everybody else sees nothing at all.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { V2_LOYALTY_EYEBROW } from "@/app/trial-copy";

const mockReplace = vi.hoisted(() => vi.fn());
const searchParamsRef = vi.hoisted(() => ({ current: new URLSearchParams("") }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace, push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => searchParamsRef.current,
}));
vi.mock("next-auth/react", () => ({ signOut: vi.fn() }));

import PricingDecidePage from "@/app/pricing/decide/page";

function seedAnswers() {
  window.localStorage.setItem(
    "ripple.earnings.answers",
    JSON.stringify({
      // ⬅️ v2 (2026-09-03): the stored answer set carries BOTH halves of the
      // form now, and `readAnswers()` rejects a payload missing either -
      // that rejection IS the "has this visitor finished?" predicate this
      // page gates on, so a v1 fixture correctly means "run the form".
      v: 2,
      needs: { posted: 150, edited: 0, boosted: 0, deals: 2 },
      answers: {
        videosPerDay: 5,
        basePayPerVideo: 25,
        minutesPerLeg: { ideate: 10, film: 10, edit: 15, post: 10 },
      },
      answeredAt: new Date().toISOString(),
    }),
  );
}

/** GET /api/user/plan — `v2LoyaltyPercentOff` is the SERVER's answer. */
function stubPlan(v2LoyaltyPercentOff: number | null) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        needsDecision: true,
        hasLiveSubscription: false,
        v2LoyaltyPercentOff,
        trial: { trialEndsAt: "2026-08-01T00:00:00.000Z" },
      }),
    })),
  );
}

beforeEach(() => {
  mockReplace.mockReset();
  searchParamsRef.current = new URLSearchParams("");
  window.localStorage.clear();
  seedAnswers();
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("/pricing/decide shows the pre-V2 loyalty discount", () => {
  it("names the discount, why they have it, and that it is the first month", async () => {
    stubPlan(30);
    render(<PricingDecidePage />);

    // The page opens on YEARLY, where the coupon does not apply, so nothing
    // is claimed until the toggle is on Monthly.
    expect(await screen.findByRole("button", { name: "Keep Max" })).toBeTruthy();
    expect(screen.queryByText(V2_LOYALTY_EYEBROW)).toBeNull();

    // Flip to Monthly — the only interval the coupon is ever attached on.
    const toggle = screen.getByLabelText("Toggle yearly billing");
    toggle.click();

    expect(await screen.findByText(V2_LOYALTY_EYEBROW)).toBeTruthy();
    const body = screen.getByText(/Thanks for being with Ripple before V2/);
    expect(body.textContent).toContain("30% off");
    expect(body.textContent).toContain("first month");
  });

  /**
   * Both numbers, so month two is never a surprise. Max is $99/mo since the
   * 2026-10-21 restore of the pre-V2 prices (was $349), so 30% off is $69.30.
   */
  it("shows the discounted first month AND the normal price after it", async () => {
    stubPlan(30);
    render(<PricingDecidePage />);
    (await screen.findByLabelText("Toggle yearly billing")).click();

    expect(
      await screen.findByText("First month $69.30, then $99/mo"),
    ).toBeTruthy();
  });

  /**
   * ⛔ AN INELIGIBLE PERSON SEES NONE OF IT — no banner, no "0% off", no empty
   * box. `null` renders nothing at all.
   */
  it("shows an ineligible visitor nothing", async () => {
    stubPlan(null);
    render(<PricingDecidePage />);

    // Rendered-and-absent, not merely not-yet.
    expect(await screen.findByRole("button", { name: "Keep Max" })).toBeTruthy();
    screen.getByLabelText("Toggle yearly billing").click();

    expect(screen.queryByText(V2_LOYALTY_EYEBROW)).toBeNull();
    expect(screen.queryByText(/First month \$/)).toBeNull();
  });

  /** A payload with no such field is an ineligible visitor, not a crash. */
  it("treats a payload with no loyalty field as ineligible", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ needsDecision: true, hasLiveSubscription: false }),
      })),
    );
    render(<PricingDecidePage />);

    expect(await screen.findByRole("button", { name: "Choose Max" })).toBeTruthy();
    expect(screen.queryByText(V2_LOYALTY_EYEBROW)).toBeNull();
  });
});


describe("Creator Catalyst discount on the free-trial offer", () => {
  function stubTrialOffer(percent: number | null | undefined) {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({
      needsDecision: true, creatorTrialOfferAvailable: true,
      hasLiveSubscription: false, trial: { trialEndsAt: null },
      ...(percent === undefined ? {} : { v2LoyaltyPercentOff: percent }),
    }) })));
  }
  it("shows the server-eligible 10% first-month offer beside the free trial", async () => {
    stubTrialOffer(10);
    render(<PricingDecidePage />);
    expect(await screen.findByRole("button", { name: "Start my free trial" })).toBeTruthy();
    expect(screen.getByText(/Creator Catalyst.*10% off your first month after the trial/)).toBeTruthy();
    expect(screen.getByText("Applies to monthly plans.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Choose a paid plan instead" })).toBeTruthy();
  });
  it.each([null, undefined])("does not invent a discount when server eligibility is %s", async percent => {
    stubTrialOffer(percent);
    render(<PricingDecidePage />);
    expect(await screen.findByRole("button", { name: "Start my free trial" })).toBeTruthy();
    expect(screen.queryByText(/off your first month after the trial/)).toBeNull();
  });
});
