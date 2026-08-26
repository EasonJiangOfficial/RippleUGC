/**
 * Escrow P0 verification suite — P0 #15 (C2): escrowEnabled flip cannot
 * re-close a legacy-funded cycle under the escrow branch.
 *
 * UPDATED for U3's round-2 tip (1d84055f): the mutual exclusion is now an
 * EXPLICIT pair of guards in lib/pay-cycle-service.ts (not merely an
 * emergent property of the OPEN/HELD-only status guard, as it was against
 * the branch's earlier tip):
 *   - Guard A: an existing PayCycleFunding row (ANY status) for this
 *     payCycleId keeps the cycle on the LEGACY path even if escrowEnabled is
 *     now true (`escrowActiveForThisCycle = escrowEnabled && !existingFunding`).
 *   - Guard B: an existing NON-RELEASED EscrowReservation for this
 *     payCycleId throws `EscrowEraMismatchError` if escrowEnabled has since
 *     flipped OFF — never silently falls through to the legacy rails.
 * Both are read ONCE under the SAME boundary lock as everything else.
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
  const payCycleFundings: Array<Record<string, unknown>> = [];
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
    // Pay stack 3: closePayCycle reads the campaign's cyclePayoutMode/
    // maturityWindowDays override under the boundary lock. null/null here
    // inherits the site default (CYCLE_ONLY, mocked above) — every existing
    // test in this file stays byte-identical (no settlement row created).
    campaign: {
      findUnique: vi.fn(async () => ({ cyclePayoutMode: null, maturityWindowDays: null })),
    },
    payCycleEntry: {
      findMany: vi.fn(async () => [{ creatorId: "creator-1", totalPay: dec("100.00") }]),
      upsert: vi.fn(async () => ({})),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      aggregate: vi.fn(async () => ({ _sum: { totalPay: dec(0) } })),
    },
    scheduledPost: { findMany: vi.fn(async () => []) },
    platformPost: { findMany: vi.fn(async () => []) },
    creatorPayoutInfo: { findUnique: vi.fn(async () => null), findMany: vi.fn(async () => []) },
    connectedPayoutAccount: { findMany: vi.fn(async () => []) },
    payment: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      create: vi.fn(async () => ({})),
      update: vi.fn(async () => ({})),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    brandMembership: { findMany: vi.fn(async () => []) },
    payoutDispatch: { create: vi.fn(async () => ({})) },
    // Guard A's dependency — U3 round 2. Absent from the branch's earlier
    // tip's test harness entirely.
    payCycleFunding: {
      findUnique: vi.fn(async ({ where }: { where: { payCycleId: string } }) => {
        return payCycleFundings.find((f) => f.payCycleId === where.payCycleId) ?? null;
      }),
    },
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
  mp.__payCycleFundings = payCycleFundings;
  mp.__cycleStatus = cycleStatus;
  return mp;
});

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
    resolveAlert: vi.fn(async () => 0),
  }),
);

vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: vi.fn(async () => false),
  getWisePayoutsEnabled: vi.fn(async () => false),
  getPayoutLaunchAllowlist: vi.fn(async () => []),
  getSiteSettings: vi.fn(async () => ({ cyclePayoutMode: "CYCLE_ONLY", maturityWindowDays: 14 })),
  invalidateSettingsCache: vi.fn(),
}));

import { closePayCycle } from "@/lib/pay-cycle-service";
import { EscrowEraMismatchError } from "@/lib/escrow/cycle-close";

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.__escrowAccounts.length = 0;
  mockPrisma.__escrowReservations.length = 0;
  mockPrisma.__payCycleFundings.length = 0;
  mockPrisma.__cycleStatus.current = "OPEN";
  mockPrisma.payCycle.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      if (typeof data.status === "string") mockPrisma.__cycleStatus.current = data.status as string;
      return { id: "pc-c2-1", entries: [] };
    },
  );
});

describe("P0 #15 (C2): era mutual-exclusion — explicit Guard A + Guard B (U3 round 2)", () => {
  it("Guard A: an existing PayCycleFunding row keeps the cycle on the LEGACY path even after escrowEnabled flips true — no reservation, no double-pay", async () => {
    // This cycle already has legacy funding committed (any status — Guard A
    // checks existence, not status).
    mockPrisma.__payCycleFundings.push({ id: "fund-1", payCycleId: "pc-c2-1", achFeeCents: 0 });
    mockPrisma.user.findUnique.mockResolvedValue({ brandPayoutMethod: "STRIPE_CONNECT", escrowEnabled: true });

    await closePayCycle("pc-c2-1");

    // escrowActiveForThisCycle was false (existingFunding present) — the
    // escrow branch never ran.
    expect(mockPrisma.escrowReservation.create).not.toHaveBeenCalled();
    expect(mockPrisma.__escrowReservations).toHaveLength(0);
    expect(mockPrisma.payment.create).toHaveBeenCalledTimes(1); // legacy materialisation proceeded
    expect(mockPrisma.__cycleStatus.current).toBe("CLOSED");
  });

  it("Guard B: an existing OPEN EscrowReservation throws EscrowEraMismatchError if escrowEnabled has since flipped OFF — never silently legacy-closes", async () => {
    mockPrisma.__escrowReservations.push({
      id: "resv-existing",
      escrowAccountId: "acct-x",
      brandId: "brand-c2",
      payCycleId: "pc-c2-1",
      amountCents: 10_000,
      consumedCents: 0,
      releasedCents: 0,
      status: "OPEN",
      resolvedAt: null,
      createdAt: new Date(),
    });
    mockPrisma.user.findUnique.mockResolvedValue({ brandPayoutMethod: "STRIPE_CONNECT", escrowEnabled: false });

    await expect(closePayCycle("pc-c2-1")).rejects.toThrow(EscrowEraMismatchError);

    // Nothing committed: no Payment rows, cycle status untouched.
    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
    expect(mockPrisma.__cycleStatus.current).toBe("OPEN");
  });

  it("Guard B allows a RELEASED reservation to legacy-close normally (era is truly closed out, not live)", async () => {
    mockPrisma.__escrowReservations.push({
      id: "resv-released",
      escrowAccountId: "acct-x",
      brandId: "brand-c2",
      payCycleId: "pc-c2-1",
      amountCents: 10_000,
      consumedCents: 0,
      releasedCents: 10_000,
      status: "RELEASED",
      resolvedAt: new Date(),
      createdAt: new Date(),
    });
    mockPrisma.user.findUnique.mockResolvedValue({ brandPayoutMethod: "STRIPE_CONNECT", escrowEnabled: false });

    await closePayCycle("pc-c2-1");

    expect(mockPrisma.payment.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.__cycleStatus.current).toBe("CLOSED");
  });

  it("baseline (no prior era commitment either way): escrow ON with sufficient balance reserves + closes normally", async () => {
    mockPrisma.__escrowAccounts.push({
      id: "acct-c2",
      brandId: "brand-c2",
      currency: "USD",
      availableCents: 100_000,
      pendingCents: 0,
      reservedCents: 0,
      lifetimeDepositedCents: 0,
      lifetimePaidOutCents: 0,
      status: "ACTIVE",
      version: 0,
    });
    mockPrisma.user.findUnique.mockResolvedValue({ brandPayoutMethod: "STRIPE_CONNECT", escrowEnabled: true });

    await closePayCycle("pc-c2-1");

    expect(mockPrisma.escrowReservation.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.__cycleStatus.current).toBe("CLOSED");
  });

  it("double-close: a legacy-CLOSED cycle (no funding row mocked, but status advanced) still can't be re-closed — status guard as defense-in-depth alongside Guard A", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ brandPayoutMethod: "STRIPE_CONNECT", escrowEnabled: false });
    await closePayCycle("pc-c2-1");
    expect(mockPrisma.__cycleStatus.current).toBe("CLOSED");

    mockPrisma.user.findUnique.mockResolvedValue({ brandPayoutMethod: "STRIPE_CONNECT", escrowEnabled: true });
    await expect(closePayCycle("pc-c2-1")).rejects.toThrow("Pay cycle is not open");
    expect(mockPrisma.escrowReservation.create).not.toHaveBeenCalled();
  });
});
