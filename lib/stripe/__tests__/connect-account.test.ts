/**
 * Tests for lib/stripe/connect-account.ts — the pure status-derivation that feeds
 * the worker's READY eligibility predicate.
 *
 * Cross-border sweep: a Canadian (or any non-US) account must NOT be spuriously
 * downgraded. Status is derived ONLY from payouts_enabled + the transfers
 * capability + requirements — never from country or default_currency. These tests
 * pin that a CA-shaped account (CAD currency, CA country, CAD bank) derives to
 * READY exactly like a US one, so the worker will fund + transfer to it.
 */
import { describe, it, expect, vi } from "vitest";

// connect-account.ts imports prisma at module load (for the sync helper we don't
// exercise here) — stub it so importing the pure helpers has no side effects.
vi.mock("@/lib/prisma", () => ({
  prisma: { connectedPayoutAccount: { updateMany: vi.fn() } },
}));

import {
  deriveConnectedPayoutStatus,
  connectedPayoutAccountDataFromStripe,
  type StripeAccountForPayout,
} from "@/lib/stripe/connect-account";

// A fully-onboarded Canadian account: CA country, CAD external bank, transfers
// active, payouts enabled. Extra `default_currency` proves currency is ignored.
const readyCanadianAccount = {
  id: "acct_ca",
  country: "CA",
  default_currency: "cad",
  payouts_enabled: true,
  details_submitted: true,
  capabilities: { transfers: "active" },
  requirements: { currently_due: [], past_due: [] },
  external_accounts: { data: [{ last4: "4242" }] },
  settings: { payouts: { schedule: { interval: "daily" } } },
} as unknown as StripeAccountForPayout;

describe("deriveConnectedPayoutStatus — cross-border", () => {
  it("a fully-onboarded CANADIAN account derives to READY (no US/usd assumption)", () => {
    expect(deriveConnectedPayoutStatus(readyCanadianAccount)).toBe("READY");
  });

  it("READY derivation is country-agnostic: US and CA shapes agree", () => {
    const usShape = { ...readyCanadianAccount, country: "US", default_currency: "usd" };
    expect(deriveConnectedPayoutStatus(usShape)).toBe(
      deriveConnectedPayoutStatus(readyCanadianAccount),
    );
  });

  it("a CA account still verifying (transfers pending) is PENDING — ineligible for the RIGHT reason, not country", () => {
    const pending = {
      ...readyCanadianAccount,
      payouts_enabled: false,
      capabilities: { transfers: "pending" },
    } as StripeAccountForPayout;
    expect(deriveConnectedPayoutStatus(pending)).toBe("PENDING");
  });

  it("a CA account with a hard rejection is DISABLED regardless of country", () => {
    const rejected = {
      ...readyCanadianAccount,
      payouts_enabled: false,
      capabilities: { transfers: "inactive" },
      requirements: { disabled_reason: "rejected.fraud", currently_due: [], past_due: [] },
    } as StripeAccountForPayout;
    expect(deriveConnectedPayoutStatus(rejected)).toBe("DISABLED");
  });
});

describe("connectedPayoutAccountDataFromStripe — cross-border", () => {
  it("persists the CA country AND the READY eligibility fields the worker keys on", () => {
    const data = connectedPayoutAccountDataFromStripe(readyCanadianAccount);
    expect(data).toEqual(
      expect.objectContaining({
        country: "CA",
        status: "READY",
        payoutsEnabled: true,
        transfersActive: true,
        detailsSubmitted: true,
        externalAccountLast4: "4242",
      }),
    );
  });

  it("still defaults country to US when Stripe omits it (back-compat)", () => {
    const noCountry = { ...readyCanadianAccount, country: undefined };
    expect(connectedPayoutAccountDataFromStripe(noCountry).country).toBe("US");
  });

  it("D2: omitCountry drops `country` entirely so a SYNC can never rewrite the immutable value", () => {
    const data = connectedPayoutAccountDataFromStripe(readyCanadianAccount, {
      omitCountry: true,
    });
    expect(data).not.toHaveProperty("country");
    // The rest of the sync fields are still present.
    expect(data).toEqual(
      expect.objectContaining({ status: "READY", transfersActive: true }),
    );
  });
});
