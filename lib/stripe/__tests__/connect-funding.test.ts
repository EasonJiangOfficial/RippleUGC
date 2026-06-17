import { beforeEach, describe, expect, it, vi } from "vitest";

const mockBrandFundingFindUnique = vi.fn();
const mockBrandFundingUpsert = vi.fn();
const mockUserFindUnique = vi.fn();
const mockUserUpdate = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandFundingSource: {
      findUnique: (...args: unknown[]) => mockBrandFundingFindUnique(...args),
      upsert: (...args: unknown[]) => mockBrandFundingUpsert(...args),
      updateMany: vi.fn(),
    },
    user: {
      findUnique: (...args: unknown[]) => mockUserFindUnique(...args),
      update: (...args: unknown[]) => mockUserUpdate(...args),
    },
  },
}));

const mockStripe = vi.hoisted(() => ({
  customers: { create: vi.fn() },
  setupIntents: { create: vi.fn(), retrieve: vi.fn() },
  paymentMethods: { retrieve: vi.fn() },
  mandates: { retrieve: vi.fn() },
}));

vi.mock("@/lib/stripe", () => ({
  getStripe: () => mockStripe,
}));

import {
  BRAND_FUNDING_MANDATE_VERSION,
  confirmBrandFundingSetupIntent,
  createBrandFundingSetupIntent,
} from "@/lib/stripe/connect-funding";

describe("Stripe Connect brand funding helpers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBrandFundingFindUnique.mockResolvedValue(null);
    mockUserFindUnique.mockResolvedValue({
      id: "brand-1",
      email: "brand@example.com",
      name: "Brand Owner",
      brandName: "Acme",
      stripeCustomerId: null,
    });
    mockUserUpdate.mockResolvedValue({});
    mockStripe.customers.create.mockResolvedValue({ id: "cus_brand" });
    mockBrandFundingUpsert.mockResolvedValue({
      status: "ACTIVE",
      bankLast4: "6789",
      accountHolderType: "company",
      mandateAcceptedAt: new Date("2026-06-16T00:00:00Z"),
    });
  });

  it("creates a SetupIntent configured for Financial Connections ACH", async () => {
    mockStripe.setupIntents.create.mockResolvedValue({
      id: "seti_1",
      client_secret: "secret",
    });

    await createBrandFundingSetupIntent("brand-1");

    expect(mockStripe.customers.create).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "brand@example.com",
        name: "Acme",
        metadata: { brandId: "brand-1", kind: "brand_funding_source" },
      }),
    );
    expect(mockStripe.setupIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({
        customer: "cus_brand",
        usage: "off_session",
        payment_method_types: ["us_bank_account"],
        payment_method_options: {
          us_bank_account: {
            verification_method: "instant",
            // Default (STRIPE_FC_BALANCES_ENABLED off): only payment_method.
            // `balances` is added solely when the FC balances flag is on (it
            // requires a completed Stripe FC product registration).
            financial_connections: {
              permissions: ["payment_method"],
            },
          },
        },
        metadata: expect.objectContaining({
          brandId: "brand-1",
          mandateVersion: BRAND_FUNDING_MANDATE_VERSION,
        }),
      }),
    );
  });

  it("persists mandate and bank proof-of-authorization from a completed SetupIntent", async () => {
    mockStripe.setupIntents.retrieve.mockResolvedValue({
      id: "seti_1",
      status: "succeeded",
      customer: "cus_brand",
      payment_method: {
        id: "pm_bank",
        type: "us_bank_account",
        us_bank_account: {
          last4: "6789",
          account_holder_type: "company",
        },
      },
      mandate: {
        id: "mandate_1",
        customer_acceptance: {
          accepted_at: 1_781_568_000,
          online: { ip_address: "198.51.100.7" },
        },
      },
      metadata: { brandId: "brand-1" },
    });

    await confirmBrandFundingSetupIntent({
      brandId: "brand-1",
      setupIntentId: "seti_1",
      mandateAcceptedIp: "203.0.113.10",
    });

    expect(mockBrandFundingUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { brandId: "brand-1" },
        update: expect.objectContaining({
          stripeCustomerId: "cus_brand",
          stripePaymentMethodId: "pm_bank",
          bankLast4: "6789",
          accountHolderType: "company",
          stripeMandateId: "mandate_1",
          mandateVersion: BRAND_FUNDING_MANDATE_VERSION,
          mandateAcceptedAt: new Date(1_781_568_000 * 1000),
          mandateAcceptedIp: "198.51.100.7",
          status: "ACTIVE",
        }),
      }),
    );
  });

  it("M1: rejects a SetupIntent whose metadata.brandId is absent (no longer passes)", async () => {
    // The old guard (`metadata?.brandId && …`) let a SetupIntent with NO brandId
    // through. M1 requires an explicit match.
    mockBrandFundingFindUnique.mockResolvedValue({ stripeCustomerId: "cus_brand" });
    mockStripe.setupIntents.retrieve.mockResolvedValue({
      id: "seti_1",
      status: "succeeded",
      customer: "cus_brand",
      payment_method: { id: "pm_bank", type: "us_bank_account" },
      mandate: { id: "mandate_1" },
      metadata: {},
    });

    await expect(
      confirmBrandFundingSetupIntent({
        brandId: "brand-1",
        setupIntentId: "seti_1",
        mandateAcceptedIp: "203.0.113.10",
      }),
    ).rejects.toThrow(/does not belong to this brand/);
    expect(mockBrandFundingUpsert).not.toHaveBeenCalled();
  });

  it("M1: rejects a SetupIntent attached to a foreign Stripe customer", async () => {
    // metadata names this brand, but the SetupIntent is bound to someone else's
    // customer — the customer-ownership pin must block saving a foreign bank
    // account against this brand's funding source.
    mockBrandFundingFindUnique.mockResolvedValue({ stripeCustomerId: "cus_brand" });
    mockStripe.setupIntents.retrieve.mockResolvedValue({
      id: "seti_1",
      status: "succeeded",
      customer: "cus_attacker",
      payment_method: { id: "pm_bank", type: "us_bank_account" },
      mandate: { id: "mandate_1" },
      metadata: { brandId: "brand-1" },
    });

    await expect(
      confirmBrandFundingSetupIntent({
        brandId: "brand-1",
        setupIntentId: "seti_1",
        mandateAcceptedIp: "203.0.113.10",
      }),
    ).rejects.toThrow(/customer does not belong to this brand/);
    expect(mockBrandFundingUpsert).not.toHaveBeenCalled();
  });
});
