// @vitest-environment jsdom
/**
 * Payments roster Stripe Connect payout-status chip
 * (components/brand/PaymentsCreatorRoster).
 *
 *  1. Flag OFF (roster rows carry no `connectStatus`): NO Connect chip renders,
 *     and the existing owed amount + payout badge are untouched (#115 guard).
 *  2. Flag ON: each row's `connectStatus` renders its labeled chip
 *     (Needs onboarding / Funding pending / Funded / Transfer sent /
 *     Paid to bank / Payout failed), additively next to the payout badge,
 *     without changing the displayed owed total.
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
  it.each([
    ["needs_onboarding", "Needs onboarding"],
    ["funding_pending", "Funding pending"],
    ["funded", "Funded"],
    ["transfer_sent", "Transfer sent"],
    ["paid_to_bank", "Paid to bank"],
    ["failed", "Payout failed"],
  ])("renders the %s chip as %s", async (connectStatus, label) => {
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
