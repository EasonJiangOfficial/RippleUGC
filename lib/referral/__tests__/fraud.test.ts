/**
 * Tests for referral fraud detection.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";

const mockPrisma = vi.hoisted(() => ({
  referralAttribution: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
  },
  user: { findUnique: vi.fn() },
}));

const settingsMock = vi.hoisted(() => ({
  getReferralProgramSettings: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/referral/settings", () => settingsMock);

import {
  evaluateConversionFraud,
  evaluateSignupFraud,
  findLinkedClickForCode,
  getPaymentMethodFingerprintFromCustomer,
  getPaymentMethodFingerprintFromInvoice,
} from "@/lib/referral/fraud";

const SETTINGS = { attributionWindowDays: 30 };

beforeEach(() => {
  vi.clearAllMocks();
  settingsMock.getReferralProgramSettings.mockResolvedValue(SETTINGS);
});

describe("findLinkedClickForCode", () => {
  it("returns latest CLICKED row within window", async () => {
    mockPrisma.referralAttribution.findFirst.mockResolvedValue({
      id: "click-1",
      ipHash: "abc",
    });
    const row = await findLinkedClickForCode("code-1");
    expect(row?.id).toBe("click-1");
    expect(mockPrisma.referralAttribution.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          referralCodeId: "code-1",
          status: "CLICKED",
        }),
      }),
    );
  });
});

describe("evaluateSignupFraud", () => {
  it("blocks same IP as linked click", async () => {
    mockPrisma.referralAttribution.findFirst
      .mockResolvedValueOnce({ id: "click-1", ipHash: "hash-a" })
      .mockResolvedValueOnce(null);

    const result = await evaluateSignupFraud({
      referrerId: "ref-1",
      referralCodeId: "code-1",
      signupIpHash: "hash-a",
    });

    expect(result.blocked).toBe(true);
    expect(result.reason).toBe("same_ip");
    expect(result.flags).toContain("same_ip");
  });

  it("flags missing signup IP as suspicious", async () => {
    mockPrisma.referralAttribution.findFirst.mockResolvedValue(null);

    const result = await evaluateSignupFraud({
      referrerId: "ref-1",
      referralCodeId: "code-1",
    });

    expect(result.blocked).toBe(false);
    expect(result.suspicious).toBe(true);
    expect(result.flags).toContain("missing_signup_ip");
  });

  it("flags no linked click as suspicious", async () => {
    mockPrisma.referralAttribution.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);

    const result = await evaluateSignupFraud({
      referrerId: "ref-1",
      referralCodeId: "code-1",
      signupIpHash: "hash-b",
    });

    expect(result.blocked).toBe(false);
    expect(result.suspicious).toBe(true);
    expect(result.flags).toContain("no_linked_click");
  });
});

describe("getPaymentMethodFingerprintFromCustomer", () => {
  it("reads card fingerprint from default payment method", async () => {
    const stripe = {
      customers: {
        retrieve: vi.fn().mockResolvedValue({
          deleted: false,
          invoice_settings: {
            default_payment_method: {
              type: "card",
              card: { fingerprint: "fp_ref" },
            },
          },
        }),
      },
      paymentMethods: { list: vi.fn() },
    } as unknown as Stripe;

    const fp = await getPaymentMethodFingerprintFromCustomer(stripe, "cus_ref");
    expect(fp).toBe("fp_ref");
  });
});

describe("getPaymentMethodFingerprintFromInvoice", () => {
  it("reads card fingerprint from payment intent", async () => {
    const stripe = {
      invoicePayments: { list: vi.fn() },
      paymentIntents: {
        retrieve: vi.fn().mockResolvedValue({
          payment_method: {
            type: "card",
            card: { fingerprint: "fp_inv" },
          },
        }),
      },
    } as unknown as Stripe;

    const fp = await getPaymentMethodFingerprintFromInvoice(stripe, {
      id: "in_1",
      payments: {
        data: [{ payment: { payment_intent: "pi_1" } }],
      },
    } as Stripe.Invoice);

    expect(fp).toBe("fp_inv");
  });
});

describe("evaluateConversionFraud", () => {
  const stripe = {
    paymentIntents: {
      retrieve: vi.fn().mockResolvedValue({
        payment_method: {
          type: "card",
          card: { fingerprint: "fp_same" },
        },
      }),
    },
    customers: {
      retrieve: vi.fn().mockResolvedValue({
        deleted: false,
        invoice_settings: {
          default_payment_method: {
            type: "card",
            card: { fingerprint: "fp_same" },
          },
        },
      }),
    },
    paymentMethods: { list: vi.fn() },
  } as unknown as Stripe;

  beforeEach(() => {
    mockPrisma.user.findUnique.mockResolvedValue({ stripeCustomerId: "cus_ref" });
  });

  it("blocks same payment method fingerprint", async () => {
    const result = await evaluateConversionFraud({
      stripe,
      referrerId: "ref-1",
      referredCustomerId: "cus_new",
      invoice: { id: "in_1", payments: { data: [{ payment: { payment_intent: "pi_1" } }] } } as Stripe.Invoice,
    });

    expect(result.blocked).toBe(true);
    expect(result.reason).toBe("same_payment_method");
  });

  it("flags missing fingerprints as suspicious", async () => {
    const stripeNoPm = {
      invoicePayments: { list: vi.fn().mockResolvedValue({ data: [] }) },
      paymentIntents: {
        retrieve: vi.fn().mockResolvedValue({ payment_method: null }),
      },
      customers: {
        retrieve: vi.fn().mockResolvedValue({ deleted: false, invoice_settings: {} }),
      },
      paymentMethods: { list: vi.fn().mockResolvedValue({ data: [] }) },
    } as unknown as Stripe;

    const result = await evaluateConversionFraud({
      stripe: stripeNoPm,
      referrerId: "ref-1",
      referredCustomerId: "cus_new",
      invoice: { id: "in_1", payments: { data: [{ payment: { payment_intent: "pi_1" } }] } } as Stripe.Invoice,
      signupFlags: ["no_linked_click"],
    });

    expect(result.blocked).toBe(false);
    expect(result.suspicious).toBe(true);
    expect(result.flags).toContain("no_linked_click");
  });
});
