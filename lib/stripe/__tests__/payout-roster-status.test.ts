import { describe, it, expect } from "vitest";
import {
  derivePayoutChipStatus,
  type PayoutChipInput,
} from "@/lib/stripe/payout-roster-status";

function input(over: Partial<PayoutChipInput> = {}): PayoutChipInput {
  return {
    accountStatus: null,
    fundingStatus: null,
    transferStatus: null,
    payoutBankStatus: null,
    ...over,
  };
}

describe("derivePayoutChipStatus", () => {
  it("needs_onboarding when the creator has no READY account and no transfer", () => {
    expect(derivePayoutChipStatus(input({ accountStatus: null }))).toBe(
      "needs_onboarding",
    );
    expect(
      derivePayoutChipStatus(input({ accountStatus: "NOT_STARTED" })),
    ).toBe("needs_onboarding");
    expect(derivePayoutChipStatus(input({ accountStatus: "PENDING" }))).toBe(
      "needs_onboarding",
    );
    expect(
      derivePayoutChipStatus(input({ accountStatus: "RESTRICTED" })),
    ).toBe("needs_onboarding");
  });

  it("funding_pending when READY but the cycle is not yet funded", () => {
    expect(
      derivePayoutChipStatus(input({ accountStatus: "READY", fundingStatus: null })),
    ).toBe("funding_pending");
    expect(
      derivePayoutChipStatus(
        input({ accountStatus: "READY", fundingStatus: "PAYMENT_SUCCEEDED" }),
      ),
    ).toBe("funding_pending");
    expect(
      derivePayoutChipStatus(
        input({ accountStatus: "READY", fundingStatus: "PENDING" }),
      ),
    ).toBe("funding_pending");
  });

  it("funded when READY and funds are available, before any transfer", () => {
    expect(
      derivePayoutChipStatus(
        input({ accountStatus: "READY", fundingStatus: "FUNDS_AVAILABLE" }),
      ),
    ).toBe("funded");
  });

  it("transfer_sent once the platform→creator transfer lands but bank payout pending", () => {
    expect(
      derivePayoutChipStatus(
        input({
          accountStatus: "READY",
          fundingStatus: "FUNDS_AVAILABLE",
          transferStatus: "TRANSFERRED",
          payoutBankStatus: "UNKNOWN",
        }),
      ),
    ).toBe("transfer_sent");
    expect(
      derivePayoutChipStatus(
        input({ transferStatus: "PROCESSING" }),
      ),
    ).toBe("transfer_sent");
    expect(
      derivePayoutChipStatus(
        input({ transferStatus: "TRANSFERRED", payoutBankStatus: "IN_TRANSIT" }),
      ),
    ).toBe("transfer_sent");
  });

  it("paid_to_bank only when the bank payout is confirmed PAID", () => {
    expect(
      derivePayoutChipStatus(
        input({ transferStatus: "TRANSFERRED", payoutBankStatus: "PAID" }),
      ),
    ).toBe("paid_to_bank");
  });

  it("failed on a failed/reversed transfer or a failed bank payout", () => {
    expect(derivePayoutChipStatus(input({ transferStatus: "FAILED" }))).toBe(
      "failed",
    );
    expect(derivePayoutChipStatus(input({ transferStatus: "REVERSED" }))).toBe(
      "failed",
    );
    expect(
      derivePayoutChipStatus(input({ payoutBankStatus: "FAILED" })),
    ).toBe("failed");
  });

  it("money-forward: a confirmed payout wins even if the account later went RESTRICTED", () => {
    expect(
      derivePayoutChipStatus(
        input({
          accountStatus: "RESTRICTED",
          transferStatus: "TRANSFERRED",
          payoutBankStatus: "PAID",
        }),
      ),
    ).toBe("paid_to_bank");
  });
});
