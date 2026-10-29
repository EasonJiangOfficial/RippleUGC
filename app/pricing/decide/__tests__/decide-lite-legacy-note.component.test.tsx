// @vitest-environment jsdom
/**
 * A Lite subscriber from before 2026-10-23 keeps 3 UGC deals and 40 posts a
 * day on the old Lite price (owner, "1. A"). The Lite card on /pricing/decide
 * sells the NEW Lite (1 / 5), and choosing it moves them onto the new price
 * and limits, so the card says so to them, and only to them (review m4).
 */
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("next-auth/react", () => ({ signOut: vi.fn() }));

import PricingDecidePage from "@/app/pricing/decide/page";

function planFetch(payload: Record<string, unknown>) {
  return vi.fn(async () => ({
    ok: true,
    json: async () => ({
      needsDecision: false,
      hasLiveSubscription: true,
      plan: "LITE",
      trial: { trialEndsAt: null, isTrialing: false },
      ...payload,
    }),
  }));
}

afterEach(() => vi.unstubAllGlobals());

describe("the Lite card on /pricing/decide for a legacy Lite subscriber", () => {
  it("states their kept 3 / 40 and that choosing Lite moves them to the new limits", async () => {
    vi.stubGlobal("fetch", planFetch({ liteLegacyLimits: true }));
    render(<PricingDecidePage />);
    const note = await screen.findByTestId("decide-lite-legacy-note");
    expect(note).toHaveTextContent("Your current Lite plan keeps 3 UGC deals and 40 posts a day.");
    expect(note).toHaveTextContent("Choosing Lite here moves you to these new limits.");
  });

  it("says nothing to anybody else", async () => {
    vi.stubGlobal("fetch", planFetch({ liteLegacyLimits: false }));
    render(<PricingDecidePage />);
    await waitFor(() => expect(screen.getAllByText("What you get").length).toBe(3));
    expect(screen.queryByTestId("decide-lite-legacy-note")).toBeNull();
  });
});
