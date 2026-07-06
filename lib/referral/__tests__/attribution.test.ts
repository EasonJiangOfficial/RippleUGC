/**
 * Tests for referral attribution pipeline.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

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

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/referral/settings", () => settingsMock);
vi.mock("@/lib/referral/codes", () => codesMock);

import {
  trackReferralClick,
  attributeSignup,
  recordConversion,
} from "@/lib/referral/attribution";

const CODE_ROW = { id: "code-1", userId: "referrer-1", code: "katie" };
const SETTINGS = { referrerRewardCents: 2500 };

beforeEach(() => {
  vi.clearAllMocks();
  settingsMock.isReferralProgramActive.mockResolvedValue(true);
  settingsMock.getReferralProgramSettings.mockResolvedValue(SETTINGS);
  codesMock.resolveReferralCode.mockResolvedValue(CODE_ROW);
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

  it("blocks self-referral by matching email", async () => {
    mockPrisma.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      email: "same@x.com",
    }));
    mockPrisma.referralAttribution.create.mockResolvedValue({ status: "INVALID" });
    const result = await attributeSignup("referred-1", "katie");
    expect(result.status).toBe("INVALID");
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
        ipHash: "iphash",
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
  };

  beforeEach(() => {
    mockPrisma.referralAttribution.findUnique.mockResolvedValue(signedUp);
  });

  it("marks CONVERTED and creates APPROVED commission", async () => {
    const result = await recordConversion(
      "referred-1",
      "evt_123",
      "sub_1",
      "cus_1",
    );
    expect(result.converted).toBe(true);
    expect(result.commissionId).toBe("comm-1");
    expect(mockPrisma.referralAttribution.updateMany).toHaveBeenCalledWith({
      where: {
        id: "attr-1",
        status: "SIGNED_UP",
        isSelfReferral: false,
      },
      data: expect.objectContaining({
        status: "CONVERTED",
        stripeSubscriptionId: "sub_1",
        stripeCustomerId: "cus_1",
      }),
    });
    expect(mockPrisma.referralCommission.create).toHaveBeenCalledWith({
      data: {
        attributionId: "attr-1",
        referrerId: "referrer-1",
        amountCents: 2500,
        status: "APPROVED",
        idempotencyKey: "evt_123",
      },
    });
  });

  it("is idempotent on stripe event id", async () => {
    mockPrisma.referralCommission.findUnique.mockResolvedValue({ id: "comm-existing" });
    const result = await recordConversion("referred-1", "evt_123");
    expect(result.commissionId).toBe("comm-existing");
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("returns the existing attribution commission when another event wins the race", async () => {
    mockPrisma.referralAttribution.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.referralCommission.findFirst.mockResolvedValue({ id: "comm-raced" });

    const result = await recordConversion("referred-1", "evt_456");

    expect(result).toEqual({ converted: true, commissionId: "comm-raced" });
    expect(mockPrisma.referralCommission.create).not.toHaveBeenCalled();
  });

  it("skips when no SIGNED_UP attribution", async () => {
    mockPrisma.referralAttribution.findUnique.mockResolvedValue(null);
    const result = await recordConversion("referred-1", "evt_123");
    expect(result.converted).toBe(false);
  });
});
