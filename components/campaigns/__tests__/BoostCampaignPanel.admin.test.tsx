// @vitest-environment jsdom
/**
 * BoostCampaignPanel — admin vs creator (2026-10-12).
 *
 * An admin is never charged, so a quote that prints a price, a renewal line or
 * a "N credits short" prompt is wrong for them even if the server's preview
 * says so. Their POST still carries the server's own `maxChargeCredits`, so
 * the display change can never become a price change.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";

import {
  BoostCampaignPanel,
  type BoostPreviewWire,
} from "@/components/campaigns/BoostCampaignPanel";

vi.mock("framer-motion", () => {
  const React = require("react");
  const passthrough = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, whileTap, ...rest } = props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

/** A paid, short boost: the worst case for an admin to be shown a price. */
const PAID_SHORT: BoostPreviewWire = {
  available: true,
  eligible: true,
  campaignId: "c1",
  boosted: false,
  boostedAt: null,
  activeCount: 3,
  entitledCount: 1,
  remainingIncluded: 0,
  ceilingCount: 3,
  chargeCredits: 30,
  recurringCredits: 30,
  cycleKey: "2026-10-12",
  nextChargeAt: "2026-11-12T00:00:00.000Z",
  balanceCredits: 5,
  shortfallCredits: 25,
  blockedReason: null,
};

const fetchMock = vi.fn();

/** Route by URL: the panel reads the preview AND the credit balance. */
function mount(balance: unknown) {
  fetchMock.mockImplementation(async (url: string) => {
    if (url.startsWith("/api/credits/balance")) return { ok: true, json: async () => balance };
    return { ok: true, json: async () => PAID_SHORT };
  });
  render(<BoostCampaignPanel campaignId="c1" />);
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("boost offer", () => {
  it("admin: Included for admins — no price, no renewal, no shortfall, button enabled", async () => {
    mount({ metered: false, unlimited: true, plan: "ADMIN" });
    const open = await screen.findByTestId("boost-offer-open");
    await vi.waitFor(() => expect(open.textContent).toMatch(/included for admins/i));
    expect(screen.queryByText(/renews at/i)).toBeNull();

    fireEvent.click(open);
    expect(screen.getByTestId("boost-quote").textContent).toContain("Included for admins");
    expect(screen.queryByTestId("boost-shortfall")).toBeNull();
    expect(screen.queryByText(/credits short/i)).toBeNull();
  });

  it("creator: the same preview still prints the price and the shortfall", async () => {
    mount({
      metered: true,
      plan: "PRO",
      balanceCredits: 5,
      monthlyAllotmentCredits: 90,
      postCostCredits: 0.5,
      editCostCredits: 4,
      accountStatus: "ACTIVE",
      currentCycleKey: "2026-10",
      lowBalance: true,
    });
    const open = await screen.findByTestId("boost-offer-open");
    expect(open.textContent).toContain("30 credits");
    expect(screen.getByText(/renews at 30 credits/i)).toBeTruthy();

    fireEvent.click(open);
    expect(screen.getByTestId("boost-shortfall").textContent).toContain("25");
  });
});
