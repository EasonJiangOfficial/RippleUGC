// @vitest-environment jsdom
/**
 * BoostCampaignPanel — the ONLY control in the product that turns boosting on.
 *
 * ═══ WHY THESE ASSERTIONS AND NOT "IT RENDERS" ═════════════════════════════
 * A boosted campaign is the only RECURRING charge in the product. The four
 * facts below are each a support ticket if the creator discovers them AFTER
 * pressing the button, so each one is pinned rather than trusted to copy:
 *
 *   1. THE PANEL SAYS WHETHER THIS ONE IS FREE, and how much inclusion is left.
 *   2. A PAID BOOST IS TWO-STEP. One stray tap must not be a 50-credit charge,
 *      so the first press only reveals the confirmation — asserted by the
 *      ABSENCE of a POST, not merely by the presence of copy.
 *   3. THE CONFIRM STEP SAYS IT RECURS. "50 now and 50 every month" is the
 *      fact most likely to be missed.
 *   4. TURNING IT OFF SAYS THE MONTH IS NOT REFUNDED, where it is actionable.
 *
 * Plus the two silences: an INELIGIBLE plan is told why rather than shown a
 * dead button, and a campaign where boosting cannot work (the unapplied
 * migration; a joined replica) renders NOTHING — an affordance that cannot work
 * is worse than no affordance.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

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

function preview(over: Partial<BoostPreviewWire> = {}): BoostPreviewWire {
  return {
    available: true,
    eligible: true,
    campaignId: "c1",
    boosted: false,
    boostedAt: null,
    activeCount: 0,
    entitledCount: 1,
    remainingIncluded: 1,
    chargeCredits: 0,
    recurringCredits: 0,
    cycleKey: "2026-07-15",
    nextChargeAt: "2026-08-15T00:00:00.000Z",
    balanceCredits: 100,
    shortfallCredits: 0,
    blockedReason: null,
    ...over,
  };
}

const fetchMock = vi.fn();

function mountWith(p: BoostPreviewWire) {
  fetchMock.mockImplementation(async (_url: string, init?: { method?: string }) => {
    if (!init?.method || init.method === "GET") {
      return { ok: true, json: async () => p };
    }
    return { ok: true, json: async () => ({ ok: true }) };
  });
  return render(<BoostCampaignPanel campaignId="c1" />);
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("what the creator is told before they confirm", () => {
  it("says the boost is INCLUDED while the plan has room, and how much is left", async () => {
    mountWith(preview({ chargeCredits: 0, remainingIncluded: 1, entitledCount: 1 }));

    const quote = await screen.findByTestId("boost-quote");
    expect(quote.textContent).toMatch(/included/i);
    expect(screen.getByRole("button", { name: /included/i })).toBeTruthy();
  });

  it("⛔ says the PRICE and that it RECURS once the inclusion is used", async () => {
    mountWith(
      preview({
        activeCount: 1,
        chargeCredits: 50,
        recurringCredits: 50,
        remainingIncluded: 0,
      }),
    );

    const quote = await screen.findByTestId("boost-quote");
    expect(quote.textContent).toContain("50");
    expect(quote.textContent).toMatch(/every month/i);
    // ...and WHEN the next one falls due, from the server's date, not a guess.
    expect(quote.textContent).toMatch(/Aug 15, 2026/);
  });

  it("shows how much of the inclusion is used", async () => {
    mountWith(preview({ activeCount: 3, entitledCount: 3, chargeCredits: 50 }));

    await screen.findByTestId("boost-quote");
    expect(screen.getByText("Included used")).toBeTruthy();
    expect(screen.getByText("3 of 3")).toBeTruthy();
  });
});

describe("⛔ A PAID BOOST IS TWO-STEP — one stray tap is not 50 credits", () => {
  it("the first press only reveals the confirmation; it does NOT charge", async () => {
    mountWith(preview({ activeCount: 1, chargeCredits: 50, recurringCredits: 50 }));

    fireEvent.click(await screen.findByRole("button", { name: /Boost this campaign/i }));

    const confirm = await screen.findByTestId("boost-confirm-copy");
    expect(confirm.textContent).toMatch(/every month until you turn/i);
    // Asserted by the ABSENCE of a write, not by the presence of copy.
    expect(fetchMock.mock.calls.filter((c) => c[1]?.method === "POST")).toHaveLength(0);
  });

  it("the confirmation says the month is not refunded if they turn it off later", async () => {
    mountWith(preview({ activeCount: 1, chargeCredits: 50, recurringCredits: 50 }));

    fireEvent.click(await screen.findByRole("button", { name: /Boost this campaign/i }));

    const confirm = await screen.findByTestId("boost-confirm-copy");
    expect(confirm.textContent).toMatch(/does not refund/i);
  });

  it("confirming POSTs", async () => {
    mountWith(preview({ activeCount: 1, chargeCredits: 50, recurringCredits: 50 }));

    fireEvent.click(await screen.findByRole("button", { name: /Boost this campaign/i }));
    fireEvent.click(await screen.findByRole("button", { name: /Charge 50 credits/i }));

    await waitFor(() =>
      expect(fetchMock.mock.calls.filter((c) => c[1]?.method === "POST")).toHaveLength(1),
    );
  });

  it("a FREE boost is one-step — the friction is attached to the CHARGE, not the feature", async () => {
    mountWith(preview({ chargeCredits: 0, remainingIncluded: 1 }));

    fireEvent.click(await screen.findByRole("button", { name: /Boost this campaign/i }));

    await waitFor(() =>
      expect(fetchMock.mock.calls.filter((c) => c[1]?.method === "POST")).toHaveLength(1),
    );
  });
});

describe("turning boosting OFF", () => {
  // 2026-08-14: the copy this asserts on was rewritten. It used to say the
  // campaign "keeps running on the partner rail until it ends" — which read
  // as though the WHOLE campaign stayed boosted for the rest of the period.
  // The driver (`unboostCampaign`, lib/plan/boosted-campaign-billing.ts)
  // actually flips `fulfilment` to NORMAL immediately: only posts ALREADY
  // handed off to the partner are unaffected, new/pending posts re-resolve
  // to the free API rail right away. See that module's "WHAT HAPPENS TO
  // PREMIUM POSTS ALREADY SCHEDULED" section. The connected-account claim is
  // asserted against `lib/plan/__tests__/boosted-unboost-leaves-accounts-alone.test.ts`,
  // which proves the driver performs no ConnectedAccount write at all.
  it("is two-step and tells the creator what happens to posting, accounts, and the charge", async () => {
    mountWith(preview({ boosted: true, activeCount: 1, boostedAt: "2026-07-01T00:00:00.000Z" }));

    fireEvent.click(await screen.findByRole("button", { name: /Turn boosting off/i }));

    const confirm = await screen.findByTestId("unboost-confirm-copy");
    expect(confirm.textContent).toMatch(/not refunded/i);
    expect(confirm.textContent).toMatch(/normal API posting/i);
    expect(confirm.textContent).toMatch(/connected accounts stay connected/i);
    expect(fetchMock.mock.calls.filter((c) => c[1]?.method === "DELETE")).toHaveLength(0);
  });

  it("confirming sends DELETE", async () => {
    mountWith(preview({ boosted: true, activeCount: 1 }));

    fireEvent.click(await screen.findByRole("button", { name: /Turn boosting off/i }));
    const buttons = await screen.findAllByRole("button", { name: /Turn boosting off/i });
    fireEvent.click(buttons[buttons.length - 1]);

    await waitFor(() =>
      expect(fetchMock.mock.calls.filter((c) => c[1]?.method === "DELETE")).toHaveLength(1),
    );
  });

  it("a boosted campaign says so, and since when", async () => {
    mountWith(preview({ boosted: true, activeCount: 1, boostedAt: "2026-07-01T00:00:00.000Z" }));

    // The shared BoostedMark component (components/posts/BoostedMark.tsx) —
    // one visual treatment for "boosted", not a second badge invented here.
    expect(await screen.findByTestId("boosted-mark")).toBeTruthy();
    expect(screen.getByText(/Boosted since Jul 1, 2026/)).toBeTruthy();
  });
});

describe("⛔ the silences", () => {
  it("an INELIGIBLE plan is told why, not shown a dead button", async () => {
    mountWith(preview({ eligible: false, blockedReason: "PLAN_NOT_ELIGIBLE" }));

    const copy = await screen.findByTestId("boost-ineligible");
    expect(copy.textContent).toMatch(/Pro includes one/i);
    expect(screen.queryByRole("button", { name: /Boost this campaign/i })).toBeNull();
  });

  it("renders NOTHING when the fulfilment migration is not deployed", async () => {
    const { container } = mountWith(preview({ available: false }));
    await waitFor(() => expect(container.textContent).toBe(""));
  });

  it("renders NOTHING on a joined replica — boosting is set on the campaign you own", async () => {
    const { container } = mountWith(preview({ blockedReason: "JOINED_REPLICA" }));
    await waitFor(() => expect(container.textContent).toBe(""));
  });

  it("a SHORT balance disables the button and says how many credits are missing", async () => {
    mountWith(
      preview({
        activeCount: 1,
        chargeCredits: 50,
        recurringCredits: 50,
        balanceCredits: 10,
        shortfallCredits: 40,
      }),
    );

    const short = await screen.findByTestId("boost-shortfall");
    expect(short.textContent).toContain("40");
    const button = screen.getByRole("button", { name: /Boost this campaign/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("PARTNER_CALL_REQUIRED hides the charge button and shows the booking CTA", async () => {
    mountWith(
      preview({
        blockedReason: "PARTNER_CALL_REQUIRED",
        partnerCallRequired: true,
        partnerCallBookingUrl: "https://calendar.app.google/qxYquvptmbEYugkJA",
      }),
    );

    expect(await screen.findByTestId("boost-partner-call")).toBeTruthy();
    expect(screen.getByTestId("boost-partner-call-book").getAttribute("href")).toBe(
      "https://calendar.app.google/qxYquvptmbEYugkJA",
    );
    expect(screen.getByTestId("boost-partner-call-attest")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Boost this campaign/i })).toBeNull();
    expect(screen.queryByTestId("boost-quote")).toBeNull();
  });

  it("attesting THIS campaign POSTs the campaign id and does NOT charge", async () => {
    const booked = preview({ blockedReason: null, partnerCallRequired: false });
    const gated = preview({
      blockedReason: "PARTNER_CALL_REQUIRED",
      partnerCallRequired: true,
      partnerCallBookingUrl: "https://calendar.app.google/qxYquvptmbEYugkJA",
    });
    fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: string }) => {
      if (typeof url === "string" && url.includes("/api/creator/partner-call")) {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(init?.body ?? "{}")).toEqual({ campaignId: "c1" });
        return { ok: true, json: async () => ({ required: true, satisfied: true }) };
      }
      if (!init?.method || init.method === "GET") {
        const attested = fetchMock.mock.calls.some(
          (c) => typeof c[0] === "string" && String(c[0]).includes("/api/creator/partner-call"),
        );
        return { ok: true, json: async () => (attested ? booked : gated) };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    });
    render(<BoostCampaignPanel campaignId="c1" />);

    fireEvent.click(await screen.findByTestId("boost-partner-call-attest"));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Boost this campaign/i })).toBeTruthy(),
    );
    expect(
      fetchMock.mock.calls.filter(
        (c) => c[1]?.method === "POST" && String(c[0]).includes("/boost"),
      ),
    ).toHaveLength(0);
  });

  it("a server refusal is surfaced with the top-up number, not swallowed", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: { method?: string }) => {
      if (!init?.method || init.method === "GET") {
        return {
          ok: true,
          json: async () => preview({ activeCount: 1, chargeCredits: 50, recurringCredits: 50 }),
        };
      }
      return {
        ok: false,
        json: async () => ({ error: "insufficient credits", shortfallCredits: 40 }),
      };
    });
    render(<BoostCampaignPanel campaignId="c1" />);

    fireEvent.click(await screen.findByRole("button", { name: /Boost this campaign/i }));
    fireEvent.click(await screen.findByRole("button", { name: /Charge 50 credits/i }));

    const err = await screen.findByTestId("boost-error");
    expect(err.textContent).toContain("insufficient credits");
    expect(err.textContent).toContain("40");
  });
});
