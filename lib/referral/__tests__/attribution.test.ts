/**
 * Tests for referral attribution pipeline.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type Stripe from "stripe";

const mockPrisma = vi.hoisted(() => ({
  referralAttribution: {
    create: vi.fn(),
    findUnique: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  referralCommission: {
    create: vi.fn(),
    findUnique: vi.fn(),
    findFirst: vi.fn(),
  },
  user: { findUnique: vi.fn() },
  $transaction: vi.fn(),
}));

const settingsMock = vi.hoisted(() => ({
  isReferralProgramActive: vi.fn(),
  getReferralProgramSettings: vi.fn(),
}));

const codesMock = vi.hoisted(() => ({
  resolveReferralCode: vi.fn(),
  normalizeReferralCode: vi.fn((c: string) => c.trim().toLowerCase()),
}));

const fraudMock = vi.hoisted(() => ({
  findLinkedClickForCode: vi.fn(),
  evaluateSignupFraud: vi.fn(),
  evaluateConversionFraud: vi.fn(),
  getPaymentMethodFingerprintFromInvoice: vi.fn(),
}));

const emailsMock = vi.hoisted(() => ({
  sendReferrerConversionEmail: vi.fn().mockResolvedValue(undefined),
  sendReferralSuspiciousAlertEmail: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/referral/settings", () => settingsMock);
vi.mock("@/lib/referral/codes", () => codesMock);
vi.mock("@/lib/referral/fraud", () => fraudMock);
vi.mock("@/lib/referral/emails", () => emailsMock);
vi.mock("@/lib/stripe", () => ({
  stripe: {},
  planForPriceId: vi.fn((priceId: string) => {
    if (priceId.startsWith("price_pro")) return "PRO";
    if (priceId.startsWith("price_max")) return "MAX";
    return null;
  }),
}));

import {
  trackReferralClick,
  attributeSignup,
  recordConversion,
} from "@/lib/referral/attribution";

const CODE_ROW = { id: "code-1", userId: "referrer-1", code: "katie" };
const SETTINGS = {
  referrerRewardCents: 2500,
  referrerRewardProCents: 2000,
  referrerRewardMaxCents: 3000,
};

beforeEach(() => {
  vi.clearAllMocks();
  settingsMock.isReferralProgramActive.mockResolvedValue(true);
  settingsMock.getReferralProgramSettings.mockResolvedValue(SETTINGS);
  codesMock.resolveReferralCode.mockResolvedValue(CODE_ROW);
  fraudMock.findLinkedClickForCode.mockResolvedValue({ id: "click-1", ipHash: "click-ip" });
  fraudMock.evaluateSignupFraud.mockResolvedValue({ blocked: false, suspicious: false, flags: [] });
  fraudMock.evaluateConversionFraud.mockResolvedValue({ blocked: false, suspicious: false, flags: [] });
  fraudMock.getPaymentMethodFingerprintFromInvoice.mockResolvedValue("fp_ref");
  mockPrisma.referralAttribution.create.mockResolvedValue({ id: "attr-1", status: "CLICKED" });
  mockPrisma.referralAttribution.findUnique.mockResolvedValue(null);
  mockPrisma.referralCommission.findUnique.mockResolvedValue(null);
  mockPrisma.referralCommission.findFirst.mockResolvedValue(null);
  mockPrisma.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
    if (where.id === "referrer-1") return { email: "referrer@x.com" };
    if (where.id === "referred-1") return { email: "new@x.com" };
    return null;
  });
  mockPrisma.$transaction.mockImplementation(async (fn: (tx: typeof mockPrisma) => unknown) =>
    fn(mockPrisma),
  );
  mockPrisma.referralAttribution.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.referralCommission.create.mockResolvedValue({ id: "comm-1" });
});

describe("trackReferralClick", () => {
  it("no-ops when program inactive", async () => {
    settingsMock.isReferralProgramActive.mockResolvedValue(false);
    const result = await trackReferralClick("katie");
    expect(result.tracked).toBe(false);
    expect(mockPrisma.referralAttribution.create).not.toHaveBeenCalled();
  });

  it("creates CLICKED attribution for valid code", async () => {
    const result = await trackReferralClick("katie", "iphash");
    expect(result.tracked).toBe(true);
    expect(mockPrisma.referralAttribution.create).toHaveBeenCalledWith({
      data: {
        referrerId: "referrer-1",
        referralCodeId: "code-1",
        status: "CLICKED",
        ipHash: "iphash",
      },
    });
  });
});

describe("attributeSignup", () => {
  it("blocks self-referral by user id", async () => {
    mockPrisma.referralAttribution.create.mockResolvedValue({ status: "INVALID" });
    const result = await attributeSignup("referrer-1", "katie");
    expect(result.status).toBe("INVALID");
    expect(mockPrisma.referralAttribution.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          isSelfReferral: true,
          status: "INVALID",
          invalidReason: "self_referral",
        }),
      }),
    );
  });

  it("blocks same-IP fraud at signup", async () => {
    fraudMock.evaluateSignupFraud.mockResolvedValue({
      blocked: true,
      reason: "same_ip",
      suspicious: false,
      flags: ["same_ip"],
    });
    mockPrisma.referralAttribution.create.mockResolvedValue({ status: "INVALID" });

    const result = await attributeSignup("referred-1", "katie", "same-ip");
    expect(result.status).toBe("INVALID");
    expect(mockPrisma.referralAttribution.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          clickIpHash: "click-ip",
          signupIpHash: "same-ip",
          invalidReason: "same_ip",
          fraudFlags: ["same_ip"],
        }),
      }),
    );
  });

  it("creates SIGNED_UP for valid referral", async () => {
    mockPrisma.referralAttribution.create.mockResolvedValue({ status: "SIGNED_UP" });
    const result = await attributeSignup("referred-1", "katie", "iphash");
    expect(result.status).toBe("SIGNED_UP");
    expect(mockPrisma.referralAttribution.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        referredUserId: "referred-1",
        status: "SIGNED_UP",
        isSelfReferral: false,
        clickIpHash: "click-ip",
        signupIpHash: "iphash",
      }),
    });
  });

  it("is idempotent when attribution already exists", async () => {
    mockPrisma.referralAttribution.findUnique.mockResolvedValue({ status: "SIGNED_UP" });
    const result = await attributeSignup("referred-1", "katie");
    expect(result.attributed).toBe(true);
    expect(mockPrisma.referralAttribution.create).not.toHaveBeenCalled();
  });
});

describe("recordConversion", () => {
  const signedUp = {
    id: "attr-1",
    referrerId: "referrer-1",
    status: "SIGNED_UP",
    isSelfReferral: false,
    fraudFlags: [],
  };

  // Current Stripe.Invoice shape (payment_intent moved off Invoice onto
  // invoice.payments.data[].payment.payment_intent) — matches what the webhook
  // actually passes and what getPaymentMethodFingerprintFromInvoice reads.
  const invoice = {
    id: "in_1",
    payments: { data: [{ payment: { payment_intent: "pi_1" } }] },
  } as Stripe.Invoice;

  beforeEach(() => {
    mockPrisma.referralAttribution.findUnique.mockResolvedValue(signedUp);
  });

  it("marks CONVERTED and creates APPROVED commission", async () => {
    const result = await recordConversion(
      "referred-1",
      "evt_123",
      "sub_1",
      "cus_1",
      invoice,
      "price_max_monthly",
    );
    expect(result.converted).toBe(true);
    expect(result.commissionId).toBe("comm-1");
    expect(mockPrisma.referralCommission.create).toHaveBeenCalledWith({
      data: {
        attributionId: "attr-1",
        referrerId: "referrer-1",
        amountCents: 3000,
        status: "APPROVED",
        idempotencyKey: "evt_123",
      },
    });
    expect(emailsMock.sendReferrerConversionEmail).toHaveBeenCalled();
  });


  it("uses Pro reward when referred creator subscribes to Pro", async () => {
    await recordConversion(
      "referred-1",
      "evt_pro",
      "sub_1",
      "cus_1",
      invoice,
      "price_pro_monthly",
    );
    expect(mockPrisma.referralCommission.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ amountCents: 2000 }),
    });
  });

  it("creates PENDING commission and alerts admin when suspicious", async () => {
    fraudMock.evaluateConversionFraud.mockResolvedValue({
      blocked: false,
      suspicious: true,
      flags: ["no_linked_click"],
    });

    await recordConversion("referred-1", "evt_789", "sub_1", "cus_1", invoice);

    expect(mockPrisma.referralCommission.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: "PENDING" }),
    });
    expect(emailsMock.sendReferralSuspiciousAlertEmail).toHaveBeenCalled();
    expect(emailsMock.sendReferrerConversionEmail).not.toHaveBeenCalled();
  });

  it("marks INVALID when conversion fraud blocks", async () => {
    fraudMock.evaluateConversionFraud.mockResolvedValue({
      blocked: true,
      reason: "same_payment_method",
      suspicious: false,
      flags: ["same_payment_method"],
    });
    mockPrisma.referralAttribution.update = vi.fn().mockResolvedValue({});

    const result = await recordConversion(
      "referred-1",
      "evt_block",
      "sub_1",
      "cus_1",
      invoice,
    );

    expect(result.converted).toBe(false);
    expect(mockPrisma.referralAttribution.update).toHaveBeenCalledWith({
      where: { id: "attr-1" },
      data: expect.objectContaining({
        status: "INVALID",
        invalidReason: "same_payment_method",
      }),
    });
    expect(mockPrisma.referralCommission.create).not.toHaveBeenCalled();
  });

  it("is idempotent on stripe event id", async () => {
    mockPrisma.referralCommission.findUnique.mockResolvedValue({ id: "comm-existing" });
    const result = await recordConversion("referred-1", "evt_123", undefined, undefined, invoice);
    expect(result.commissionId).toBe("comm-existing");
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("skips when no SIGNED_UP attribution", async () => {
    mockPrisma.referralAttribution.findUnique.mockResolvedValue(null);
    const result = await recordConversion("referred-1", "evt_123", undefined, undefined, invoice);
    expect(result.converted).toBe(false);
  });
});
