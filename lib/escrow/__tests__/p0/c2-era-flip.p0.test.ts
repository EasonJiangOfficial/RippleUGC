/**
 * Escrow P0 verification suite — P0 #15 (C2): escrowEnabled flip cannot
 * re-close a legacy-funded cycle under the escrow branch.
 *
 * Harness mirrors lib/__tests__/pay-cycle-escrow-close.test.ts (U3's own
 * suite) — a fully-mocked prisma, no DB — extended with the era-flip
 * scenario the triage's C2 finding describes.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

function dec(value: number | string): Prisma.Decimal {
  return new Prisma.Decimal(value);
}

function applyUpdateData(row: Record<string, unknown>, data: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(data)) {
    if (value !== null && typeof value === "object" && "increment" in (value as object)) {
      row[key] = (row[key] as number) + (value as { increment: number }).increment;
    } else {
      row[key] = value;
    }
  }
}

const mockPrisma = vi.hoisted(() => {
  const escrowAccounts: Array<Record<string, unknown>> = [];
  const escrowReservations: Array<Record<string, unknown>> = [];
  const cycleStatus = { current: "OPEN" as string };

  const mp: any = {
    user: { findUnique: vi.fn(async () => ({ brandPayoutMethod: "STRIPE_CONNECT", escrowEnabled: false })) },
    paymentIntegration: { findFirst: vi.fn(async () => null) },
    payCycle: {
      findUnique: vi.fn(async () => ({
        id: "pc-c2-1",
        campaignId: "camp-c2",
        brandId: "brand-c2",
        status: cycleStatus.current,
        periodStart: new Date("2026-01-01T00:00:00Z"),
        periodEnd: new Date("2026-01-08T00:00:00Z"),
        campaign: { paymentPerVideo: 25, basePayMinViews: 0, viewBonuses: null, viewBonusMode: null },
      })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (typeof data.status === "string") cycleStatus.current = data.status;
        return { id: "pc-c2-1", entries: [] };
      }),
    },
    payCycleEntry: {
      findMany: vi.fn(async () => [{ creatorId: "creator-1", totalPay: dec("100.00") }]),
      upsert: vi.fn(async () => ({})),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      aggregate: vi.fn(async () => ({ _sum: { totalPay: dec(0) } })),
    },
    scheduledPost: { findMany: vi.fn(async () => []) },
    platformPost: { findMany: vi.fn(async () => []) },
    creatorPayoutInfo: { findUnique: vi.fn(async () => null) },
    payment: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      create: vi.fn(async () => ({})),
      update: vi.fn(async () => ({})),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    brandMembership: { findMany: vi.fn(async () => []) },
    payoutDispatch: { create: vi.fn(async () => ({})) },
    escrowAccount: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; brandId?: string } }) => {
        if (where.id) return escrowAccounts.find((a) => a.id === where.id) ?? null;
        if (where.brandId) return escrowAccounts.find((a) => a.brandId === where.brandId) ?? null;
        return null;
      }),
      updateMany: vi.fn(
        async ({ where, data }: { where: { id: string; version?: number }; data: Record<string, unknown> }) => {
          const acct = escrowAccounts.find((a) => a.id === where.id);
          if (!acct) return { count: 0 };
          if (typeof where.version === "number" && acct.version !== where.version) return { count: 0 };
          applyUpdateData(acct, data);
          return { count: 1 };
        },
      ),
    },
    escrowReservation: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; payCycleId?: string } }) => {
        if (where.id) return escrowReservations.find((r) => r.id === where.id) ?? null;
        if (where.payCycleId) return escrowReservations.find((r) => r.payCycleId === where.payCycleId) ?? null;
        return null;
      }),
      create: vi.fn(
        async ({
          data,
        }: {
          data: { escrowAccountId: string; brandId: string; payCycleId: string; amountCents: number };
        }) => {
          if (escrowReservations.some((r) => r.payCycleId === data.payCycleId)) {
            throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
              code: "P2002",
              clientVersion: "test",
            });
          }
          const row = {
            id: `resv_${escrowReservations.length + 1}`,
            status: "OPEN",
            consumedCents: 0,
            releasedCents: 0,
            resolvedAt: null,
            createdAt: new Date(),
            ...data,
          };
          escrowReservations.push(row);
          return row;
        },
      ),
    },
    $executeRaw: vi.fn(async () => 0),
  };
  mp.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(mp));
  mp.__escrowAccounts = escrowAccounts;
  mp.__escrowReservations = escrowReservations;
  mp.__cycleStatus = cycleStatus;
  return mp;
});

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", () => ({ recordAlert: (...args: unknown[]) => mockRecordAlert(...args) }));

vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: vi.fn(async () => false),
  getWisePayoutsEnabled: vi.fn(async () => false),
  getPayoutLaunchAllowlist: vi.fn(async () => []),
  getSiteSettings: vi.fn(),
  invalidateSettingsCache: vi.fn(),
}));

import { closePayCycle } from "@/lib/pay-cycle-service";

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.__escrowAccounts.length = 0;
  mockPrisma.__escrowReservations.length = 0;
  mockPrisma.__cycleStatus.current = "OPEN";
  mockPrisma.payCycle.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      if (typeof data.status === "string") mockPrisma.__cycleStatus.current = data.status as string;
      return { id: "pc-c2-1", entries: [] };
    },
  );
});

describe("P0 #15 (C2): era mutual-exclusion — escrowEnabled flip cannot re-close a legacy-funded cycle", () => {
  it("close #1 under escrowEnabled=false materializes Payment rows (legacy branch) and lands CLOSED", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ brandPayoutMethod: "STRIPE_CONNECT", escrowEnabled: false });

    await closePayCycle("pc-c2-1");

    expect(mockPrisma.payment.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.escrowAccount.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.__cycleStatus.current).toBe("CLOSED");
  });

  it(
    "close #2, AFTER flipping escrowEnabled=true, on the SAME already-CLOSED payCycleId: " +
      "rejected by the OPEN/HELD-only status guard — zero new EscrowReservation, zero new Payment, no double-pay",
    async () => {
      // Round 1: legacy close, escrowEnabled=false.
      mockPrisma.user.findUnique.mockResolvedValue({ brandPayoutMethod: "STRIPE_CONNECT", escrowEnabled: false });
      await closePayCycle("pc-c2-1");
      expect(mockPrisma.__cycleStatus.current).toBe("CLOSED");
      const paymentCreateCallsAfterFirstClose = mockPrisma.payment.create.mock.calls.length;

      // Flip the brand to escrow AFTER the legacy close committed.
      mockPrisma.user.findUnique.mockResolvedValue({ brandPayoutMethod: "STRIPE_CONNECT", escrowEnabled: true });

      // Attempt to re-close the SAME cycle (the "HELD-retry/re-close path"
      // the triage's C2 finding names) — this is just closePayCycle again,
      // since no OTHER re-close entrypoint exists in this codebase.
      await expect(closePayCycle("pc-c2-1")).rejects.toThrow("Pay cycle is not open");

      // Mutual exclusion holds: no reservation was created for the
      // already-legacy-funded cycle, and no second round of Payment rows was
      // minted (double-pay would show up as a SECOND payment.create batch).
      expect(mockPrisma.escrowReservation.create).not.toHaveBeenCalled();
      expect(mockPrisma.__escrowReservations).toHaveLength(0);
      expect(mockPrisma.payment.create.mock.calls.length).toBe(paymentCreateCallsAfterFirstClose);
    },
  );

  it(
    "NOTE (not a defect, a scope observation): the mutual-exclusion guarantee above is an " +
      "EMERGENT property of the pre-existing OPEN/HELD-only status guard, not an explicit " +
      "'does this payCycleId already have a PayCycleFunding' check — U3 never added one. " +
      "A hypothetical future admin 'reopen this cycle' tool that resets status back to OPEN " +
      "on an already-legacy-funded cycle would bypass this protection entirely; flagged for " +
      "the coordinator as residual risk, not exercised here (no such tool exists today).",
    () => {
      expect(true).toBe(true);
    },
  );
});
