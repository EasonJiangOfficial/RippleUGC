// @vitest-environment jsdom
/**
 * Payments roster Stripe Connect payout-PIPELINE chip
 * (components/brand/PaymentsCreatorRoster).
 *
 * Owner decision 2026-07-22 ("remove these tags"): the blanket per-row
 * "Needs onboarding" pill is GONE. The contract now:
 *  1. Flag OFF (rows carry no `connectStatus`): NO Connect chip renders; owed
 *     amount + payout badge untouched (#115 guard).
 *  2. Flag ON: only PIPELINE movement renders a chip (Funding pending / Funded /
 *     Transfer sent / Paid to bank / Payout failed) — `needs_onboarding` renders
 *     NOTHING (its signal is the targeted inline warning instead) — and only for
 *     a creator whose EFFECTIVE rail is Stripe with auto payout ON.
 *
 * The shared ManualMatchPanel and impersonation context are stubbed; rows are
 * collapsed, so no panel fetch fires.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

vi.mock("@/components/campaigns/ManualMatchPanel", () => ({
  ManualMatchPanel: () => <div data-testid="match-panel" />,
}));

vi.mock("@/components/brand/BrandVideoMatchingSection", () => ({
  brandMatchPanelEndpoints: () => ({}),
}));

import { PaymentsCreatorRoster } from "@/components/brand/PaymentsCreatorRoster";

const cycle = {
  id: "cycle-1",
  status: "OPEN",
  periodStart: "2026-05-01T00:00:00.000Z",
  periodEnd: "2026-06-01T00:00:00.000Z",
  campaign: { name: "Spring" },
};

type Creator = Record<string, unknown>;

function creator(over: Creator = {}): Creator {
  return {
    id: "c1",
    name: "Ada Lovelace",
    image: null,
    accounts: [],
    videoCount: 2,
    totalViews: 1000,
    basePay: 50,
    bonusPay: 0,
    cpmPay: 10,
    totalPay: 60,
    payoutStatus: "UNPAID",
    hasEntry: false,
    // Per-creator rails: default = Stripe effective rail, auto payout on, no
    // warning (the pipeline chip's rendering precondition).
    payoutRail: {
      override: null,
      autoPayoutOverride: null,
      effectiveRail: "STRIPE_CONNECT",
      effectiveAutoPayout: true,
      warning: null,
    },
    ...over,
  };
}

function rosterResponse(creators: Creator[]) {
  return Promise.resolve({
    ok: true,
    status: 200,
    json: () =>
      Promise.resolve({ cycle: { id: "cycle-1" }, mode: "live", creators }),
  } as Response);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("roster payout chip — flag off", () => {
  it("renders no Connect chip and keeps the owed amount + payout badge", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => rosterResponse([creator()])),
    );
    render(<PaymentsCreatorRoster cycle={cycle} />);

    expect(await screen.findByText("Ada Lovelace")).toBeInTheDocument();
    // Owed total (#115) still shown.
    expect(screen.getByText("$60.00")).toBeInTheDocument();
    // Legacy payout badge still shown.
    expect(screen.getByText("Unpaid")).toBeInTheDocument();
    // No Connect chip labels anywhere.
    expect(screen.queryByText("Needs onboarding")).not.toBeInTheDocument();
    expect(screen.queryByText("Funded")).not.toBeInTheDocument();
    expect(screen.queryByText("Paid to bank")).not.toBeInTheDocument();
  });
});

describe("roster payout chip — flag on", () => {
  it("needs_onboarding renders NO chip (owner: the blanket pill is gone)", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation(() =>
          rosterResponse([creator({ connectStatus: "needs_onboarding" })]),
        ),
    );
    render(<PaymentsCreatorRoster cycle={cycle} />);

    expect(await screen.findByText("Ada Lovelace")).toBeInTheDocument();
    expect(screen.queryByText("Needs onboarding")).not.toBeInTheDocument();
  });

  it("a WISE-rail creator renders no Connect pipeline chip even with a connectStatus", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        rosterResponse([
          creator({
            connectStatus: "funded",
            payoutRail: {
              override: "WISE",
              autoPayoutOverride: null,
              effectiveRail: "WISE",
              effectiveAutoPayout: true,
              warning: null,
            },
          }),
        ]),
      ),
    );
    render(<PaymentsCreatorRoster cycle={cycle} />);

    expect(await screen.findByText("Ada Lovelace")).toBeInTheDocument();
    expect(screen.queryByText("Funded")).not.toBeInTheDocument();
  });

  it("an auto-payout-OFF creator renders no Connect pipeline chip", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        rosterResponse([
          creator({
            connectStatus: "funded",
            payoutRail: {
              override: null,
              autoPayoutOverride: false,
              effectiveRail: "STRIPE_CONNECT",
              effectiveAutoPayout: false,
              warning: null,
            },
          }),
        ]),
      ),
    );
    render(<PaymentsCreatorRoster cycle={cycle} />);

    expect(await screen.findByText("Ada Lovelace")).toBeInTheDocument();
    expect(screen.queryByText("Funded")).not.toBeInTheDocument();
  });

  it.each([
    ["funding_pending", "Funding pending"],
    ["funded", "Funded"],
    ["transfer_sent", "Transfer sent"],
    ["paid_to_bank", "Paid to bank"],
    ["failed", "Payout failed"],
  ])("renders the %s pipeline chip as %s", async (connectStatus, label) => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation(() => rosterResponse([creator({ connectStatus })])),
    );
    render(<PaymentsCreatorRoster cycle={cycle} />);

    expect(await screen.findByText("Ada Lovelace")).toBeInTheDocument();
    expect(screen.getByText(label)).toBeInTheDocument();
    // Owed amount still present (additive chip, #115 untouched).
    expect(screen.getByText("$60.00")).toBeInTheDocument();
  });

  it("does not render a Connect chip for a row missing connectStatus", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        rosterResponse([
          creator({ id: "c1", name: "Ada", connectStatus: "funded", totalPay: 60 }),
          creator({ id: "c2", name: "Babbage", totalPay: 40 }),
        ]),
      ),
    );
    render(<PaymentsCreatorRoster cycle={cycle} />);

    await waitFor(() => expect(screen.getByText("Babbage")).toBeInTheDocument());
    // Exactly one "Funded" chip (Ada's), none for Babbage.
    expect(screen.getAllByText("Funded")).toHaveLength(1);
  });
});
