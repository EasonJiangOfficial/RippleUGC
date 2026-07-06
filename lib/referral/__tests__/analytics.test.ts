/**
 * Tests for admin referral analytics helpers.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  count: vi.fn(),
  aggregate: vi.fn(),
  findMany: vi.fn(),
  groupBy: vi.fn(),
  findUnique: vi.fn(),
  update: vi.fn(),
  updateMany: vi.fn(),
  userFindMany: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    referralAttribution: {
      count: (...a: unknown[]) => mockPrisma.count(...a),
      findMany: (...a: unknown[]) => mockPrisma.findMany(...a),
      groupBy: (...a: unknown[]) => mockPrisma.groupBy(...a),
      findUnique: (...a: unknown[]) => mockPrisma.findUnique(...a),
      update: (...a: unknown[]) => mockPrisma.update(...a),
    },
    referralCommission: {
      aggregate: (...a: unknown[]) => mockPrisma.aggregate(...a),
      groupBy: (...a: unknown[]) => mockPrisma.groupBy(...a),
      updateMany: (...a: unknown[]) => mockPrisma.updateMany(...a),
    },
    user: {
      findMany: (...a: unknown[]) => mockPrisma.userFindMany(...a),
    },
    $transaction: (...a: unknown[]) => mockPrisma.transaction(...a),
  },
}));

import {
  getReferralProgramSummary,
  listReferralAttributions,
  getTopReferrers,
  invalidateReferralAttribution,
} from "@/lib/referral/analytics";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getReferralProgramSummary", () => {
  it("computes funnel metrics and conversion rate", async () => {
    mockPrisma.count
      .mockResolvedValueOnce(100)
      .mockResolvedValueOnce(40)
      .mockResolvedValueOnce(10);
    mockPrisma.aggregate.mockResolvedValue({ _sum: { amountCents: 25_000 } });

    await expect(getReferralProgramSummary()).resolves.toEqual({
      clicks: 100,
      signups: 40,
      conversions: 10,
      conversionRate: 25,
      totalPaidOutCents: 25_000,
    });

    expect(mockPrisma.aggregate).toHaveBeenCalledWith({
      where: { status: "PAID" },
      _sum: { amountCents: true },
    });
  });

  it("returns zero conversion rate when there are no signups", async () => {
    mockPrisma.count
      .mockResolvedValueOnce(5)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0);
    mockPrisma.aggregate.mockResolvedValue({ _sum: { amountCents: null } });

    const summary = await getReferralProgramSummary();
    expect(summary.conversionRate).toBe(0);
    expect(summary.totalPaidOutCents).toBe(0);
  });
});

describe("listReferralAttributions", () => {
  it("returns paginated rows with commission totals", async () => {
    const clickedAt = new Date("2026-06-01T12:00:00.000Z");
    mockPrisma.findMany.mockResolvedValue([
      {
        id: "attr_1",
        referrerId: "ref_1",
        status: "CONVERTED",
        clickedAt,
        signedUpAt: clickedAt,
        convertedAt: clickedAt,
        invalidReason: null,
        referrer: { email: "referrer@example.com", name: "Referrer" },
        referred: { email: "referred@example.com", name: "Referred" },
        commissions: [{ amountCents: 2500, status: "APPROVED" }],
      },
    ]);
    mockPrisma.count.mockResolvedValue(1);

    const result = await listReferralAttributions({
      page: 1,
      limit: 20,
      status: "CONVERTED",
    });

    expect(result.total).toBe(1);
    expect(result.items[0]).toMatchObject({
      referrerEmail: "referrer@example.com",
      referredEmail: "referred@example.com",
      status: "CONVERTED",
      commissionCents: 2500,
    });
    expect(mockPrisma.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: "CONVERTED" },
        skip: 0,
        take: 20,
      }),
    );
  });
});

describe("getTopReferrers", () => {
  it("returns an empty list when there are no attributions", async () => {
    mockPrisma.groupBy.mockResolvedValueOnce([]);
    await expect(getTopReferrers(5)).resolves.toEqual([]);
  });
});

describe("invalidateReferralAttribution", () => {
  it("marks attribution invalid and reverses open commissions", async () => {
    mockPrisma.findUnique.mockResolvedValue({
      id: "attr_1",
      status: "CONVERTED",
      commissions: [{ status: "APPROVED" }],
    });
    mockPrisma.transaction.mockImplementation(
      async (fn: (tx: unknown) => Promise<void>) => {
        const tx = {
          referralAttribution: { update: mockPrisma.update },
          referralCommission: { updateMany: mockPrisma.updateMany },
        };
        await fn(tx);
      },
    );

    await expect(
      invalidateReferralAttribution("attr_1", "fraud review"),
    ).resolves.toEqual({ ok: true });

    expect(mockPrisma.update).toHaveBeenCalledWith({
      where: { id: "attr_1" },
      data: { status: "INVALID", invalidReason: "fraud review" },
    });
    expect(mockPrisma.updateMany).toHaveBeenCalledWith({
      where: {
        attributionId: "attr_1",
        status: { in: ["PENDING", "APPROVED"] },
      },
      data: { status: "REVERSED" },
    });
  });

  it("rejects when commission was already paid", async () => {
    mockPrisma.findUnique.mockResolvedValue({
      id: "attr_1",
      status: "CONVERTED",
      commissions: [{ status: "PAID" }],
    });

    const result = await invalidateReferralAttribution("attr_1", "too late");
    expect(result.ok).toBe(false);
    expect(mockPrisma.transaction).not.toHaveBeenCalled();
  });
});
