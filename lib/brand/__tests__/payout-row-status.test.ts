/**
 * Codex G3(d)(F4): payout-row retry gating. A Wise FAILED row WITH a providerPayoutId
 * reached Wise → disabled + reconcile message; WITHOUT one → still retryable.
 */
import { describe, it, expect } from "vitest";
import { payoutRowDisabledReason } from "@/lib/brand/payout-row-status";

describe("payoutRowDisabledReason", () => {
  it("Wise FAILED + providerPayoutId → DISABLED with a reconcile reason", () => {
    expect(
      payoutRowDisabledReason({
        status: "FAILED",
        provider: "WISE",
        providerPayoutId: "918273",
      }),
    ).toBe("Payout reached Wise — being reconciled; contact support");
  });

  it("Wise FAILED WITHOUT providerPayoutId → retryable (null)", () => {
    expect(
      payoutRowDisabledReason({
        status: "FAILED",
        provider: "WISE",
        providerPayoutId: null,
      }),
    ).toBeNull();
  });

  it("non-Wise FAILED (PayPal) with a providerPayoutId → still retryable (rule is Wise-specific)", () => {
    expect(
      payoutRowDisabledReason({
        status: "FAILED",
        provider: "PAYPAL",
        providerPayoutId: "batch-1",
      }),
    ).toBeNull();
  });

  it("CONFIRMED → disabled (already confirmed)", () => {
    expect(
      payoutRowDisabledReason({ status: "CONFIRMED", provider: "WISE", providerPayoutId: "1" }),
    ).toBe("Already confirmed");
  });

  it("SENT → disabled (in flight)", () => {
    expect(
      payoutRowDisabledReason({ status: "SENT", provider: "WISE", providerPayoutId: "1" }),
    ).toBe("Payout in flight, check back soon");
  });

  it("PENDING → actionable (null)", () => {
    expect(
      payoutRowDisabledReason({ status: "PENDING", provider: null, providerPayoutId: null }),
    ).toBeNull();
  });
});
