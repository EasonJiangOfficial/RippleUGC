/**
 * Tests for lib/payout-status.ts — the SHARED derivation of a creator's
 * per-cycle payout status, used by BOTH GET /api/brand/pay-cycles (the cycle
 * list's entry enrichment + totalOwed) and GET /api/brand/pay-cycles/[id]/roster.
 *
 * The property under test is the reason this module exists: a payout whose money
 * provably never moved must never read as "PAID" and must never be dropped from
 * what a brand is owed — and the two surfaces must never disagree about it.
 *
 * Two Wise paths deliberately leave a Payment row SENT with NO money moved:
 *   - haltedBeforeFund     — the wiseAllSendsEnabled emergency stop flipped OFF
 *                            between transfer-create and fund (transfer created,
 *                            never funded).
 *   - fundingOutcome AMBIGUOUS — a network error/timeout/5xx after create left the
 *                            funding outcome unknown.
 * Neither may be guessed FAILED (an AMBIGUOUS fund may have succeeded; marking it
 * failed could cause a double-send), so both are surfaced as PROCESSING.
 */
import { describe, it, expect } from "vitest";
import {
  isSettled,
  isUnfundedProviderStatus,
  toPayoutStatus,
  type PayoutStatus,
} from "@/lib/payout-status";

/** The two markers meaning "transfer created, funding NOT confirmed". */
const UNFUNDED = ["HALTED_BEFORE_FUND", "FUNDING_INDETERMINATE"] as const;

describe("isUnfundedProviderStatus", () => {
  it.each(UNFUNDED)("treats %s as unfunded", (providerStatus) => {
    expect(isUnfundedProviderStatus(providerStatus)).toBe(true);
  });

  it("fails OPEN on absent/unknown values so non-Wise + legacy rows are untouched", () => {
    expect(isUnfundedProviderStatus(undefined)).toBe(false);
    expect(isUnfundedProviderStatus(null)).toBe(false);
    expect(isUnfundedProviderStatus("SENT")).toBe(false);
    expect(isUnfundedProviderStatus("PENDING")).toBe(false);
    expect(isUnfundedProviderStatus("outgoing_payment_sent")).toBe(false);
  });

  it("does NOT treat CREATED as unfunded — it is the escrow lane's success marker", () => {
    // lib/escrow/disburse.ts writes providerStatus "CREATED" as the TERMINAL
    // success marker for Connect/Wise/PayPal sends. Demoting it would strip
    // "Paid" from genuinely-sent escrow payouts.
    expect(isUnfundedProviderStatus("CREATED")).toBe(false);
  });
});

describe("isSettled", () => {
  it("settles a funded SENT/CONFIRMED row", () => {
    expect(isSettled("SENT")).toBe(true);
    expect(isSettled("CONFIRMED")).toBe(true);
    expect(isSettled("SENT", "SENT")).toBe(true);
    expect(isSettled("CONFIRMED", null)).toBe(true);
  });

  it.each(UNFUNDED)("does NOT settle a SENT row marked %s", (providerStatus) => {
    expect(isSettled("SENT", providerStatus)).toBe(false);
  });

  it("never settles a non-SENT/CONFIRMED status", () => {
    for (const s of ["PENDING", "APPROVED", "FAILED", "CANCELLED"]) {
      expect(isSettled(s)).toBe(false);
    }
  });
});

describe("toPayoutStatus", () => {
  it("maps a funded settled row to PAID", () => {
    expect(toPayoutStatus("SENT")).toBe("PAID");
    expect(toPayoutStatus("SENT", "SENT")).toBe("PAID");
    expect(toPayoutStatus("CONFIRMED", "outgoing_payment_sent")).toBe("PAID");
    // Legacy rows with no PaymentTransaction keep their existing meaning.
    expect(toPayoutStatus("SENT", null)).toBe("PAID");
  });

  it.each(UNFUNDED)(
    "maps a SENT row marked %s to PROCESSING, never PAID and never FAILED",
    (providerStatus) => {
      const status = toPayoutStatus("SENT", providerStatus);
      expect(status).toBe("PROCESSING");
      expect(status).not.toBe("PAID");
      // Never guessed FAILED — an AMBIGUOUS fund may well have succeeded, and
      // marking it failed could cause a double-send.
      expect(status).not.toBe("FAILED");
    },
  );

  it("preserves every pre-existing mapping", () => {
    expect(toPayoutStatus(undefined)).toBe("UNPAID");
    expect(toPayoutStatus("PENDING")).toBe("PENDING");
    expect(toPayoutStatus("APPROVED")).toBe("APPROVED");
    expect(toPayoutStatus("FAILED")).toBe("FAILED");
    expect(toPayoutStatus("SOMETHING_ELSE")).toBe("UNPAID");
  });

  it("ignores an unfunded marker on a non-settled status", () => {
    // A row that never reached SENT is already "still owed" by its own status.
    expect(toPayoutStatus("PENDING", "FUNDING_INDETERMINATE")).toBe("PENDING");
    expect(toPayoutStatus("FAILED", "HALTED_BEFORE_FUND")).toBe("FAILED");
  });
});

/**
 * The shared-meaning property. Both API surfaces call `toPayoutStatus` with the
 * same two inputs (Payment.status, PaymentTransaction.providerStatus) and both
 * count "still owed" as "not PAID", so agreement is structural. This pins it: for
 * every case, the badge the roster renders and the owed-ness the cycle list sums
 * are derived from ONE decision.
 */
describe("both API surfaces agree on paid-ness", () => {
  const cases: {
    name: string;
    paymentStatus: string | undefined;
    providerStatus: string | null;
    expected: PayoutStatus;
    owed: boolean;
  }[] = [
    {
      name: "funded send",
      paymentStatus: "SENT",
      providerStatus: "SENT",
      expected: "PAID",
      owed: false,
    },
    {
      name: "confirmed send",
      paymentStatus: "CONFIRMED",
      providerStatus: null,
      expected: "PAID",
      owed: false,
    },
    {
      name: "escrow terminal CREATED",
      paymentStatus: "SENT",
      providerStatus: "CREATED",
      expected: "PAID",
      owed: false,
    },
    {
      name: "halted before fund",
      paymentStatus: "SENT",
      providerStatus: "HALTED_BEFORE_FUND",
      expected: "PROCESSING",
      owed: true,
    },
    {
      name: "ambiguous funding",
      paymentStatus: "SENT",
      providerStatus: "FUNDING_INDETERMINATE",
      expected: "PROCESSING",
      owed: true,
    },
    {
      name: "no payment row",
      paymentStatus: undefined,
      providerStatus: null,
      expected: "UNPAID",
      owed: true,
    },
    {
      name: "failed payout",
      paymentStatus: "FAILED",
      providerStatus: "FAILED",
      expected: "FAILED",
      owed: true,
    },
  ];

  it.each(cases)(
    "$name → $expected (owed: $owed) on both surfaces",
    ({ paymentStatus, providerStatus, expected, owed }) => {
      // The roster renders this value as its badge.
      const rosterStatus = toPayoutStatus(paymentStatus, providerStatus);
      // The cycle list derives the SAME value and sums anything not PAID.
      const listStatus = toPayoutStatus(paymentStatus, providerStatus);

      expect(rosterStatus).toBe(expected);
      expect(listStatus).toBe(rosterStatus);
      // "Counted in totalOwed" is exactly "not PAID" — the list's reducer rule.
      expect(listStatus !== "PAID").toBe(owed);
    },
  );

  it("money that never moved is ALWAYS owed and NEVER badged Paid", () => {
    for (const providerStatus of UNFUNDED) {
      for (const paymentStatus of ["SENT", "CONFIRMED"]) {
        const status = toPayoutStatus(paymentStatus, providerStatus);
        expect(status).not.toBe("PAID");
        expect(status !== "PAID").toBe(true); // still counted in totalOwed
      }
    }
  });
});
