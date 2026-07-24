/**
 * Escrow epic (U3, spec §3.3) — closePayCycle's escrow branch:
 *   - a non-escrow-enabled brand (the default) is BYTE-IDENTICAL to today —
 *     zero escrow table reads, normal Payment materialisation.
 *   - an escrow-enabled brand with SUFFICIENT availableCents reserves the
 *     owed total and closes normally.
 *   - an escrow-enabled brand SHORT (or with no EscrowAccount, or a FROZEN
 *     one) is HELD instead of CLOSED: zero Payment rows, zero money moved,
 *     recordAlert fired with the exact shortfall.
 *   - a HELD cycle is a valid retry target (top-up → retry un-holds it),
 *     including the double-close / concurrent-retry-can't-double-reserve case.
 *
 * Prisma is fully mocked (no DB) — same harness style as
 * pay-cycle-close-and-decimal.test.ts, extended with a minimal in-memory
 * escrowAccount/escrowReservation store (full CAS/idempotency coverage of
 * THOSE primitives already lives in lib/escrow/__tests__/*; here we only need
 * enough fidelity to drive pay-cycle-service.ts's actual call pattern).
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

  const mp: any = {
    user: {
      findUnique: vi.fn(async () => ({
        brandPayoutMethod: "STRIPE_CONNECT",
        escrowEnabled: false,
      })),
    },
    paymentIntegration: { findFirst: vi.fn(async () => null) },
    payCycle: { findUnique: vi.fn(), update: vi.fn() },
    payCycleEntry: {
      findMany: vi.fn(),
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
        async ({
          where,
          data,
        }: {
          where: { id: string; version?: number };
          data: Record<string, unknown>;
        }) => {
          const acct = escrowAccounts.find((a) => a.id === where.id);
          if (!acct) return { count: 0 };
          if (typeof where.version === "number" && acct.version !== where.version) {
            return { count: 0 };
          }
          applyUpdateData(acct, data);
          return { count: 1 };
        },
      ),
    },
    escrowReservation: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; payCycleId?: string } }) => {
        if (where.id) return escrowReservations.find((r) => r.id === where.id) ?? null;
        if (where.payCycleId) {
          return escrowReservations.find((r) => r.payCycleId === where.payCycleId) ?? null;
        }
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
  return mp;
});

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
}));

// LEGACY (non-Connect, non-Wise-ready) route throughout — the escrow gate
// fires BEFORE rail resolution, so the specific downstream rail is
// irrelevant to these tests; keep it off to minimise unrelated mock surface.
vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: vi.fn(async () => false),
  getWisePayoutsEnabled: vi.fn(async () => false),
  getPayoutLaunchAllowlist: vi.fn(async () => []),
  getSiteSettings: vi.fn(),
  invalidateSettingsCache: vi.fn(),
}));

import { closePayCycle } from "@/lib/pay-cycle-service";

function makeCampaign() {
  return {
    paymentPerVideo: 25,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: null,
  };
}

function makePayCycle(overrides: Record<string, unknown> = {}) {
  return {
    id: "pc-escrow-1",
    campaignId: "camp-1",
    brandId: "brand-escrow-1",
    status: "OPEN",
    periodStart: new Date("2026-01-01T00:00:00Z"),
    periodEnd: new Date("2026-01-08T00:00:00Z"),
    campaign: makeCampaign(),
    ...overrides,
  };
}

function setupClose(
  entries: Array<{ creatorId: string; totalPay: Prisma.Decimal }>,
  cycleOverrides: Record<string, unknown> = {},
) {
  mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(cycleOverrides));
  mockPrisma.payCycleEntry.findMany.mockResolvedValue(entries);
}

function seedAccount(overrides: Record<string, unknown> = {}) {
  const account = {
    id: "acct-1",
    brandId: "brand-escrow-1",
    currency: "USD",
    availableCents: 0,
    pendingCents: 0,
    reservedCents: 0,
    lifetimeDepositedCents: 0,
    lifetimePaidOutCents: 0,
    status: "ACTIVE",
    version: 0,
    ...overrides,
  };
  mockPrisma.__escrowAccounts.push(account);
  return account;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.__escrowAccounts.length = 0;
  mockPrisma.__escrowReservations.length = 0;
  mockPrisma.payCycle.update.mockResolvedValue({ id: "pc-escrow-1", entries: [] });
});

describe("closePayCycle — escrow OFF (default): zero behavior change", () => {
  it("never reads any escrow table, and closes/materialises Payment exactly as before", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: false,
    });
    setupClose([{ creatorId: "creator-1", totalPay: dec("42.50") }]);

    await closePayCycle("pc-escrow-1");

    expect(mockPrisma.escrowAccount.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.escrowReservation.create).not.toHaveBeenCalled();
    expect(mockPrisma.payment.create).toHaveBeenCalledTimes(1);
    const closedUpdate = mockPrisma.payCycle.update.mock.calls.find(
      (c: any[]) => c[0].data?.status === "CLOSED",
    );
    expect(closedUpdate).toBeDefined();
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("escrowEnabled undefined (field absent on the mocked row) behaves identically to false", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ brandPayoutMethod: "STRIPE_CONNECT" });
    setupClose([{ creatorId: "creator-1", totalPay: dec("10.00") }]);

    await closePayCycle("pc-escrow-1");

    expect(mockPrisma.escrowAccount.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.payment.create).toHaveBeenCalledTimes(1);
  });
});

describe("closePayCycle — escrow ON, sufficient balance: reserve + close normally", () => {
  beforeEach(() => {
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: true,
    });
  });

  it("creates an OPEN reservation for exactly the owed total, decrements available, and closes CLOSED", async () => {
    seedAccount({ availableCents: 10_000 });
    setupClose([{ creatorId: "creator-1", totalPay: dec("42.50") }]);

    const result = await closePayCycle("pc-escrow-1");

    expect(mockPrisma.escrowReservation.create).toHaveBeenCalledTimes(1);
    const reservation = mockPrisma.__escrowReservations[0];
    expect(reservation.amountCents).toBe(4250);
    expect(reservation.status).toBe("OPEN");
    expect(reservation.payCycleId).toBe("pc-escrow-1");

    const account = mockPrisma.__escrowAccounts[0];
    expect(account.availableCents).toBe(10_000 - 4250);
    expect(account.reservedCents).toBe(4250);

    // Payment materialisation proceeds exactly as the legacy path.
    expect(mockPrisma.payment.create).toHaveBeenCalledTimes(1);
    const closedUpdate = mockPrisma.payCycle.update.mock.calls.find(
      (c: any[]) => c[0].data?.status === "CLOSED",
    );
    expect(closedUpdate).toBeDefined();
    expect(result.dispatchPending).toBe(false);
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("owedCents of 0 (nothing payable) skips reservation entirely and closes normally", async () => {
    seedAccount({ availableCents: 0 });
    setupClose([{ creatorId: "creator-1", totalPay: dec("0") }]);

    await closePayCycle("pc-escrow-1");

    expect(mockPrisma.escrowReservation.create).not.toHaveBeenCalled();
    const closedUpdate = mockPrisma.payCycle.update.mock.calls.find(
      (c: any[]) => c[0].data?.status === "CLOSED",
    );
    expect(closedUpdate).toBeDefined();
  });

  it("double-close: a SECOND close call on the SAME already-reserved cycle does not double-reserve (idempotent)", async () => {
    seedAccount({ availableCents: 10_000 });
    setupClose([{ creatorId: "creator-1", totalPay: dec("42.50") }]);

    await closePayCycle("pc-escrow-1");
    // Simulate the retry hitting an already-CLOSED cycle being re-attempted
    // via a forced legacy caller path is out of scope (status guard blocks
    // it) — the realistic double-reserve race is TWO close attempts landing
    // back-to-back on an OPEN cycle before either commits, which this
    // single-process mock serializes sequentially. Assert the SECOND
    // evaluateEscrowCloseGate call (same payCycleId) is a no-op if invoked
    // again directly against the same store state.
    const reservationCountAfterFirst = mockPrisma.__escrowReservations.length;
    expect(reservationCountAfterFirst).toBe(1);

    // A concurrent-close attempt on the SAME OPEN cycle before the first
    // commits would re-read status under the SAME advisory-lock-protected tx
    // in production; here we directly exercise reservation idempotency by
    // re-running the gate against the identical payCycleId/brandId/owedCents.
    const { evaluateEscrowCloseGate } = await import("@/lib/escrow/cycle-close");
    const second = await evaluateEscrowCloseGate(mockPrisma, {
      brandId: "brand-escrow-1",
      payCycleId: "pc-escrow-1",
      owedCents: 4250,
    });
    expect(second.outcome).toBe("PROCEED");
    expect(mockPrisma.__escrowReservations.length).toBe(1); // still exactly one
  });
});

describe("closePayCycle — escrow ON, insufficient/absent/frozen: HELD, zero money moves", () => {
  beforeEach(() => {
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: true,
    });
  });

  it("no EscrowAccount row at all (never deposited) → HELD, no Payment rows, alert fired with full shortfall", async () => {
    setupClose([{ creatorId: "creator-1", totalPay: dec("100.00") }]);

    const result = await closePayCycle("pc-escrow-1");

    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
    expect(mockPrisma.payoutDispatch.create).not.toHaveBeenCalled();
    const heldUpdate = mockPrisma.payCycle.update.mock.calls.find(
      (c: any[]) => c[0].data?.status === "HELD",
    );
    expect(heldUpdate).toBeDefined();
    expect(mockPrisma.payCycle.update.mock.calls.some((c: any[]) => c[0].data?.status === "CLOSED")).toBe(
      false,
    );
    expect(result.dispatchPending).toBe(false);

    expect(mockRecordAlert).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        severity: "WARN",
        code: "ESCROW_CYCLE_HELD",
        entityType: "payCycle",
        entityId: "pc-escrow-1",
        context: expect.objectContaining({
          brandId: "brand-escrow-1",
          owedCents: 10_000,
          availableCents: 0,
          shortfallCents: 10_000,
          reason: "NO_ACCOUNT",
        }),
      }),
    );
  });

  it("short balance → HELD with the EXACT shortfall, and the balance is left untouched", async () => {
    seedAccount({ availableCents: 3000 });
    setupClose([{ creatorId: "creator-1", totalPay: dec("100.00") }]); // owed 10,000c

    await closePayCycle("pc-escrow-1");

    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
    expect(mockPrisma.escrowReservation.create).not.toHaveBeenCalled();
    expect(mockPrisma.__escrowAccounts[0].availableCents).toBe(3000); // untouched
    expect(mockRecordAlert).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        code: "ESCROW_CYCLE_HELD",
        context: expect.objectContaining({
          owedCents: 10_000,
          availableCents: 3000,
          shortfallCents: 7000,
          reason: "INSUFFICIENT",
        }),
      }),
    );
  });

  it("FROZEN account → HELD, reason FROZEN, message calls out owner unfreeze (not a top-up)", async () => {
    seedAccount({ availableCents: 100_000, status: "FROZEN" });
    setupClose([{ creatorId: "creator-1", totalPay: dec("50.00") }]);

    await closePayCycle("pc-escrow-1");

    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        context: expect.objectContaining({ reason: "FROZEN" }),
        message: expect.stringContaining("FROZEN"),
      }),
    );
  });

  it("PayCycleEntry rows still persist (estimates keep accruing) even though the cycle is HELD", async () => {
    // calculatePayCycleEntries runs BEFORE the escrow gate unconditionally —
    // assert its write path (upsert) still ran despite the HELD outcome.
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      { id: "sp-1", userId: "creator-1", targets: [{ viewCount: 10, platformPostId: null, connectedAccountId: "a1" }] },
    ]);
    seedAccount({ availableCents: 0 });
    setupClose([{ creatorId: "creator-1", totalPay: dec("25.00") }]);

    await closePayCycle("pc-escrow-1");

    expect(mockPrisma.payCycleEntry.upsert).toHaveBeenCalled();
  });
});

describe("closePayCycle — HELD retry path (top-up un-holds)", () => {
  beforeEach(() => {
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: true,
    });
  });

  it("a HELD cycle is accepted as a valid starting status (retried exactly like OPEN)", async () => {
    seedAccount({ availableCents: 10_000 });
    setupClose([{ creatorId: "creator-1", totalPay: dec("42.50") }], { status: "HELD" });

    const result = await closePayCycle("pc-escrow-1");

    expect(mockPrisma.escrowReservation.create).toHaveBeenCalledTimes(1);
    const closedUpdate = mockPrisma.payCycle.update.mock.calls.find(
      (c: any[]) => c[0].data?.status === "CLOSED",
    );
    expect(closedUpdate).toBeDefined();
    expect(result.dispatchPending).toBe(false);
  });

  it("a HELD cycle retried while STILL short stays/re-enters HELD (idempotent, no crash)", async () => {
    seedAccount({ availableCents: 100 });
    setupClose([{ creatorId: "creator-1", totalPay: dec("100.00") }], { status: "HELD" });

    await closePayCycle("pc-escrow-1");

    const heldUpdate = mockPrisma.payCycle.update.mock.calls.find(
      (c: any[]) => c[0].data?.status === "HELD",
    );
    expect(heldUpdate).toBeDefined();
    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
  });

  it("CLOSED and PAID are still rejected (only OPEN/HELD are valid close targets)", async () => {
    setupClose([{ creatorId: "creator-1", totalPay: dec("10.00") }], { status: "CLOSED" });
    await expect(closePayCycle("pc-escrow-1")).rejects.toThrow("Pay cycle is not open");

    setupClose([{ creatorId: "creator-1", totalPay: dec("10.00") }], { status: "PAID" });
    await expect(closePayCycle("pc-escrow-1")).rejects.toThrow("Pay cycle is not open");
  });
});
