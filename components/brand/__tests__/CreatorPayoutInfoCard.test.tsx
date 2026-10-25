// @vitest-environment jsdom
/**
 * CreatorPayoutInfoCard — the brand twin's Payout Info card, and since
 * 2026-10-25 the one home of the creator's "Total paid" (review leftover h:
 * the figure left the page with the old 4-tile stat strip). Same figure as the
 * strip (GET /api/brand/creators/[id] `creator.totalPaid`), same money format.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { CreatorPayoutInfoCard } from "@/components/brand/CreatorPayoutInfoCard";

function stubPayoutInfo(body: unknown, ok = true) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status: ok ? 200 : 500 })),
  );
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe("CreatorPayoutInfoCard — Total paid", () => {
  it("prints the brand's total paid in the old strip's dollars-and-cents format", async () => {
    stubPayoutInfo({ method: "PAYPAL", paypalEmailMasked: "c***@example.com" });
    render(<CreatorPayoutInfoCard creatorId="c-1" totalPaid={1840.5} />);
    const total = await screen.findByTestId("payout-total-paid");
    expect(total).toHaveTextContent("$1,840.50 paid");
    expect(screen.getAllByText(/\$1,840\.50/)).toHaveLength(1);
  });

  it("shows $0.00 paid for a creator never paid, and survives a failed payout-info read", async () => {
    stubPayoutInfo({ error: "nope" }, false);
    render(<CreatorPayoutInfoCard creatorId="c-1" totalPaid={0} />);
    expect(await screen.findByTestId("payout-total-paid")).toHaveTextContent("$0.00 paid");
    expect(screen.getByText("Creator hasn't set up payout info yet.")).toBeInTheDocument();
  });

  it("no total prop: no total row (behaviour unchanged for a caller that passes none)", async () => {
    stubPayoutInfo({ method: null });
    render(<CreatorPayoutInfoCard creatorId="c-1" />);
    expect(await screen.findByText("Payout Info")).toBeInTheDocument();
    expect(screen.queryByTestId("payout-total-paid")).not.toBeInTheDocument();
  });
});
