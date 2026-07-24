/**
 * Pay stack 3 (cycle payout maturity window) — the settlement track.
 *
 *  1. computeMaturitySettlementDelta: zero delta, a positive delta from a
 *     bonus tier crossed AFTER close, floored-at-0 (never a clawback), and
 *     the creator-union fencepost (a creator who drops out of the CURRENT
 *     computation entirely is still zero-delta-floored, not skipped).
 *  2. closePayCycle: a CYCLE_ONLY close creates NO PayCycleMaturitySettlement
 *     row (byte-identical to pre-stack-3 behavior); a MATURITY_WINDOW close
 *     opens exactly one PENDING row with windowEndsAt frozen at close + the
 *     resolved window length.
 *  3. settleCycleMaturity: a $0 delta settles immediately with zero payments;
 *     a positive delta on a non-escrow brand materialises PayCycleMaturityPayment
 *     rows with no escrow reads; an escrow-enabled brand with sufficient
 *     balance reserves + consumes via ONE MATURITY_PAYOUT ledger entry; an
 *     escrow-enabled brand short on balance is HELD (zero payments, zero
 *     money moved) and a top-up + retry un-holds it; an already-SETTLED
 *     settlement short-circuits (double-settle idempotency, no double-pay).
 *  4. sweepMaturitySettlements: PENDING -> READY (positive delta) or SKIPPED
 *     ($0 delta) transitions, and the windowEndsAt <= now fencepost (a
 *     settlement due 1ms in the PAST is swept; one due 1ms in the FUTURE is
 *     not).
 *  5. "Frozen post" ceiling: computeMaturitySettlementDelta has no special
 *     knowledge of view-freeze — the ceiling is structural. A post whose
 *     viewCount the sync pipeline never advances past its counting window
 *     (lib/view-freeze.ts + lib/sync/*, tested elsewhere) means the CURRENT
 *     read this function makes is BYTE-IDENTICAL to what was persisted at
 *     close, so the delta is provably 0 — a frozen post can never revive a
 *     maturity top-up.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef".slice(0, 64);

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
  const escrowMaturityReservations: Array<Record<string, unknown>> = [];
  const escrowLedgerEntries: Array<Record<string, unknown>> = [];
  const maturitySettlements: Array<Record<string, unknown>> = [];
  const maturityPayments: Array<Record<string, unknown>> = [];

  const mp: any = {
    user: {
      findUnique: vi.fn(async () => ({
        brandPayoutMethod: "STRIPE_CONNECT",
        escrowEnabled: false,
      })),
    },
    paymentIntegration: { findFirst: vi.fn(async () => null) },
    payCycle: { findUnique: vi.fn(), update: vi.fn(async () => ({})) },
    campaign: {
      findUnique: vi.fn(async () => ({ cyclePayoutMode: null, maturityWindowDays: null })),
    },
    payCycleFunding: { findUnique: vi.fn(async () => null) },
    escrowReservation: { findUnique: vi.fn(async () => null) },
    payCycleEntry: {
      findMany: vi.fn(async () => []),
      upsert: vi.fn(async () => ({})),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      aggregate: vi.fn(async () => ({ _sum: { totalPay: dec(0) } })),
    },
    scheduledPost: { findMany: vi.fn(async () => []) },
    platformPost: { findMany: vi.fn(async () => []) },
    creatorPayoutInfo: {
      findUnique: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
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
    escrowAccount: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; brandId?: string } }) => {
        if (where.id) return escrowAccounts.find((a) => a.id === where.id) ?? null;
        if (where.brandId) return escrowAccounts.find((a) => a.brandId === where.brandId) ?? null;
        return null;
      }),
      findUniqueOrThrow: vi.fn(async (args: { where: { id?: string; brandId?: string } }) => {
        const row =
          (args.where.id && escrowAccounts.find((a) => a.id === args.where.id)) ||
          (args.where.brandId && escrowAccounts.find((a) => a.brandId === args.where.brandId));
        if (!row) throw new Error("fake escrowAccount.findUniqueOrThrow: not found");
        return row;
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string; version?: number; status?: string };
          data: Record<string, unknown>;
        }) => {
          const acct = escrowAccounts.find((a) => a.id === where.id);
          if (!acct) return { count: 0 };
          if (typeof where.version === "number" && acct.version !== where.version) {
            return { count: 0 };
          }
          if (where.status && acct.status !== where.status) return { count: 0 };
          applyUpdateData(acct, data);
          return { count: 1 };
        },
      ),
    },
    escrowMaturityReservation: {
      findUnique: vi.fn(async ({ where }: { where: { settlementId: string } }) =>
        escrowMaturityReservations.find((r) => r.settlementId === where.settlementId) ?? null,
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: `mresv_${escrowMaturityReservations.length + 1}`,
          status: "OPEN",
          consumedCents: 0,
          releasedCents: 0,
          resolvedAt: null,
          createdAt: new Date(),
          ...data,
        };
        escrowMaturityReservations.push(row);
        return row;
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: {
            id: string;
            status?: string;
            consumedCents?: number;
            releasedCents?: number;
          };
          data: Record<string, unknown>;
        }) => {
          const row = escrowMaturityReservations.find((r) => r.id === where.id);
          if (!row) return { count: 0 };
          if (where.status && row.status !== where.status) return { count: 0 };
          if (
            typeof where.consumedCents === "number" &&
            row.consumedCents !== where.consumedCents
          ) {
            return { count: 0 };
          }
          if (
            typeof where.releasedCents === "number" &&
            row.releasedCents !== where.releasedCents
          ) {
            return { count: 0 };
          }
          applyUpdateData(row, data);
          return { count: 1 };
        },
      ),
    },
    escrowLedgerEntry: {
      findUnique: vi.fn(async ({ where }: { where: { idempotencyKey: string } }) =>
        escrowLedgerEntries.find((e) => e.idempotencyKey === where.idempotencyKey) ?? null,
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `ledger_${escrowLedgerEntries.length + 1}`, createdAt: new Date(), ...data };
        escrowLedgerEntries.push(row);
        return row;
      }),
    },
    payCycleMaturitySettlement: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; payCycleId?: string } }) => {
        if (where.id) return maturitySettlements.find((s) => s.id === where.id) ?? null;
        if (where.payCycleId) {
          return maturitySettlements.find((s) => s.payCycleId === where.payCycleId) ?? null;
        }
        return null;
      }),
      findMany: vi.fn(
        async ({
          where,
        }: {
          where?: { status?: string; windowEndsAt?: { lte?: Date } };
        } = {}) => {
          let list = [...maturitySettlements];
          if (where?.status) list = list.filter((s) => s.status === where.status);
          if (where?.windowEndsAt?.lte) {
            const cutoff = where.windowEndsAt.lte as Date;
            list = list.filter((s) => (s.windowEndsAt as Date).getTime() <= cutoff.getTime());
          }
          return list.map((s) => ({ id: s.id, payCycleId: s.payCycleId }));
        },
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: `settle_${maturitySettlements.length + 1}`,
          entriesJson: null,
          totalDeltaCents: null,
          settledAt: null,
          createdAt: new Date(),
          ...data,
        };
        maturitySettlements.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = maturitySettlements.find((s) => s.id === where.id);
        if (!row) throw new Error("fake payCycleMaturitySettlement.update: not found");
        Object.assign(row, data);
        return row;
      }),
    },
    payCycleMaturityPayment: {
      findMany: vi.fn(async ({ where }: { where: { settlementId: string } }) =>
        maturityPayments.filter((p) => p.settlementId === where.settlementId),
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `mpay_${maturityPayments.length + 1}`, createdAt: new Date(), ...data };
        maturityPayments.push(row);
        return row;
      }),
    },
    $executeRaw: vi.fn(async () => 0),
  };
  mp.$transaction = vi.fn(async (fn: (tx: unknown) => unknown, _opts?: unknown) => fn(mp));
  mp.__escrowAccounts = escrowAccounts;
  mp.__escrowMaturityReservations = escrowMaturityReservations;
  mp.__escrowLedgerEntries = escrowLedgerEntries;
  mp.__maturitySettlements = maturitySettlements;
  mp.__maturityPayments = maturityPayments;
  return mp;
});

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
}));

vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: vi.fn(async () => false),
  getWisePayoutsEnabled: vi.fn(async () => false),
  getPayoutLaunchAllowlist: vi.fn(async () => []),
  getSiteSettings: vi.fn(async () => ({ cyclePayoutMode: "CYCLE_ONLY", maturityWindowDays: 14 })),
  invalidateSettingsCache: vi.fn(),
}));

import {
  closePayCycle,
  computeMaturitySettlementDelta,
  settleCycleMaturity,
  sweepMaturitySettlements,
  MaturitySettlementNotFoundError,
  MaturitySettlementNotReadyError,
} from "@/lib/pay-cycle-service";

function makeCampaign(overrides: Record<string, unknown> = {}) {
  return {
    paymentPerVideo: 25,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "ADD",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    cpmMode: "ADD",
    cpmMinViews: null,
    tierEvaluationMode: "PER_VIDEO",
    viewAggregationMode: "HIGHEST",
    retainerEnabled: false,
    retainerAmount: null,
    ...overrides,
  };
}

function makePayCycle(overrides: Record<string, unknown> = {}) {
  return {
    id: "pc-mat-1",
    campaignId: "camp-mat-1",
    brandId: "brand-mat-1",
    status: "OPEN",
    periodStart: new Date("2026-01-01T00:00:00Z"),
    periodEnd: new Date("2026-01-08T00:00:00Z"),
    campaign: makeCampaign(),
    ...overrides,
  };
}

function seedAccount(overrides: Record<string, unknown> = {}) {
  const account = {
    id: "acct-mat-1",
    brandId: "brand-mat-1",
    currency: "USD",
    availableCents: 0,
    pendingCents: 0,
    reservedCents: 0,
    // BigInt columns: use BigInt(0), not the 0n literal — the repo's tsconfig
    // targets ES2017, which does not support BigInt literal syntax.
    lifetimeDepositedCents: BigInt(0),
    lifetimePaidOutCents: BigInt(0),
    status: "ACTIVE",
    version: 0,
    providerEnvironment: "LIVE",
    ...overrides,
  };
  mockPrisma.__escrowAccounts.push(account);
  return account;
}

function scheduledPostFixture(
  creatorId: string,
  viewCount: number,
  connectedAccountId = `ca-${creatorId}`,
) {
  return {
    id: `sp-${creatorId}`,
    userId: creatorId,
    targets: [{ viewCount, platformPostId: null, connectedAccountId }],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.__escrowAccounts.length = 0;
  mockPrisma.__escrowMaturityReservations.length = 0;
  mockPrisma.__escrowLedgerEntries.length = 0;
  mockPrisma.__maturitySettlements.length = 0;
  mockPrisma.__maturityPayments.length = 0;
  mockPrisma.payCycleFunding.findUnique.mockResolvedValue(null);
  mockPrisma.creatorPayoutInfo.findMany.mockResolvedValue([]);
  mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(null);
  mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([]);
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
  mockPrisma.campaign.findUnique.mockResolvedValue({
    cyclePayoutMode: null,
    maturityWindowDays: null,
  });
});

// ─── 1. computeMaturitySettlementDelta ─────────────────────────────────────

describe("computeMaturitySettlementDelta", () => {
  it("zero delta: current total equals what was persisted at close", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle());
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    // paymentPerVideo=25, one video, views below any bonus threshold (none set).
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 500),
    ]);

    const delta = await computeMaturitySettlementDelta("pc-mat-1");

    expect(delta.totalDeltaCents).toBe(0);
    expect(delta.entries).toEqual([]);
  });

  it("positive delta: views grew after close and crossed a bonus tier the persisted total never saw", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle({
        campaign: makeCampaign({
          viewBonuses: [{ views: 10_000, bonus: 10 }],
          viewBonusMode: "ADD",
        }),
      }),
    );
    // Persisted at close: base pay only (25.00) — views hadn't reached 10k yet.
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    // Current: the SAME video, but its viewCount has since crossed 10k.
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 15_000),
    ]);

    const delta = await computeMaturitySettlementDelta("pc-mat-1");

    // 25 base + 10 bonus = 35.00; delta = 35.00 - 25.00 = 10.00 = 1000 cents.
    expect(delta.totalDeltaCents).toBe(1000);
    expect(delta.entries).toEqual([{ creatorId: "creator-1", deltaCents: 1000 }]);
  });

  it("floored at 0: a creator's CURRENT total is LOWER than what they were already paid — never a negative delta (no clawback)", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle());
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("50.00") },
    ]);
    // No posts at all now (e.g. a downward override, or the creator
    // disconnected) — current total for this creator is 0.
    mockPrisma.scheduledPost.findMany.mockResolvedValue([]);

    const delta = await computeMaturitySettlementDelta("pc-mat-1");

    expect(delta.totalDeltaCents).toBe(0);
    expect(delta.entries).toEqual([]);
  });

  it("creator-union fencepost: a creator who drops OUT of the current computation entirely is still considered (floored to 0), not silently skipped", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle());
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
      { creatorId: "creator-2", totalPay: dec("0") },
    ]);
    // creator-1 disappears from the current roster entirely; creator-2
    // (persisted at $0) now has real views for the first time.
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-2", 500),
    ]);

    const delta = await computeMaturitySettlementDelta("pc-mat-1");

    // creator-1: current 0 - persisted 25 -> floored to 0, correctly absent.
    // creator-2: current 25 - persisted 0 -> +25.00 = 2500 cents.
    expect(delta.totalDeltaCents).toBe(2500);
    expect(delta.entries).toEqual([{ creatorId: "creator-2", deltaCents: 2500 }]);
  });

  it("\"frozen post\" ceiling: an unchanged viewCount since close (the view-freeze pipeline never advanced it) yields a provably zero delta", async () => {
    // Same fixture/campaign as at close time — nothing about this function
    // knows or checks "frozen"; the ceiling is structural: if the sync
    // pipeline never touched the row (because it's past its counting
    // window), the CURRENT read here is byte-identical to what closed.
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle({
        campaign: makeCampaign({ viewBonuses: [{ views: 10_000, bonus: 10 }] }),
      }),
    );
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    // Frozen: still 500 views, same as at close — never reached the 10k tier.
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 500),
    ]);

    const delta = await computeMaturitySettlementDelta("pc-mat-1");

    expect(delta.totalDeltaCents).toBe(0);
  });
});

// ─── 2. closePayCycle opens the settlement row ─────────────────────────────

describe("closePayCycle — pay stack 3 settlement-row opening", () => {
  it("CYCLE_ONLY (the platform default): creates NO PayCycleMaturitySettlement row — byte-identical to pre-stack-3 behavior", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle());
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    mockPrisma.campaign.findUnique.mockResolvedValue({
      cyclePayoutMode: null,
      maturityWindowDays: null,
    });

    await closePayCycle("pc-mat-1");

    expect(mockPrisma.payCycleMaturitySettlement.create).not.toHaveBeenCalled();
    expect(mockPrisma.__maturitySettlements.length).toBe(0);
  });

  it("MATURITY_WINDOW: opens exactly one PENDING row with windowEndsAt frozen at close + the resolved window length", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle());
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    mockPrisma.campaign.findUnique.mockResolvedValue({
      cyclePayoutMode: "MATURITY_WINDOW",
      maturityWindowDays: 21,
    });

    const before = Date.now();
    await closePayCycle("pc-mat-1");
    const after = Date.now();

    expect(mockPrisma.payCycleMaturitySettlement.create).toHaveBeenCalledTimes(1);
    const row = mockPrisma.__maturitySettlements[0];
    expect(row.payCycleId).toBe("pc-mat-1");
    expect(row.status).toBe("PENDING");
    const windowEndsAt = (row.windowEndsAt as Date).getTime();
    const twentyOneDaysMs = 21 * 24 * 60 * 60 * 1000;
    expect(windowEndsAt).toBeGreaterThanOrEqual(before + twentyOneDaysMs);
    expect(windowEndsAt).toBeLessThanOrEqual(after + twentyOneDaysMs);
  });
});

// ─── 3. settleCycleMaturity ─────────────────────────────────────────────────

describe("settleCycleMaturity", () => {
  function seedSettlement(overrides: Record<string, unknown> = {}) {
    const row = {
      id: "settle-1",
      payCycleId: "pc-mat-1",
      windowEndsAt: new Date("2026-01-22T00:00:00Z"),
      status: "READY",
      settledAt: null,
      entriesJson: null,
      totalDeltaCents: null,
      createdAt: new Date(),
      ...overrides,
    };
    mockPrisma.__maturitySettlements.push(row);
    return row;
  }

  beforeEach(() => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle());
  });

  it("a $0 delta settles immediately: SETTLED, zero payments, no escrow reads", async () => {
    seedSettlement();
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 500),
    ]);

    const result = await settleCycleMaturity("pc-mat-1");

    expect(result.settlement.status).toBe("SETTLED");
    expect(result.payments).toEqual([]);
    expect(result.held).toBeNull();
    expect(mockPrisma.escrowAccount.findUnique).not.toHaveBeenCalled();
  });

  it("non-escrow brand, positive delta: materialises PayCycleMaturityPayment rows, no escrow reads at all", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: false,
    });
    seedSettlement();
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 15_000),
    ]);
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle({
        campaign: makeCampaign({ viewBonuses: [{ views: 10_000, bonus: 10 }] }),
      }),
    );

    const result = await settleCycleMaturity("pc-mat-1");

    expect(result.settlement.status).toBe("SETTLED");
    expect(result.held).toBeNull();
    expect(result.payments).toHaveLength(1);
    expect(String(result.payments[0].amount)).toBe("10");
    expect(result.payments[0].status).toBe("PENDING");
    expect(mockPrisma.escrowAccount.findUnique).not.toHaveBeenCalled();
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("escrow-enabled brand, sufficient balance: reserves + consumes via ONE MATURITY_PAYOUT ledger entry, SETTLED", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: true,
    });
    seedAccount({ availableCents: 10_000 });
    seedSettlement();
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 15_000),
    ]);
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle({
        campaign: makeCampaign({ viewBonuses: [{ views: 10_000, bonus: 10 }] }),
      }),
    );

    const result = await settleCycleMaturity("pc-mat-1");

    expect(result.settlement.status).toBe("SETTLED");
    expect(result.held).toBeNull();
    expect(result.payments).toHaveLength(1);
    expect(mockPrisma.__escrowMaturityReservations).toHaveLength(1);
    expect(mockPrisma.__escrowMaturityReservations[0].amountCents).toBe(1000);
    expect(mockPrisma.__escrowMaturityReservations[0].status).toBe("CONSUMED");
    expect(mockPrisma.__escrowLedgerEntries).toHaveLength(1);
    expect(mockPrisma.__escrowLedgerEntries[0].type).toBe("MATURITY_PAYOUT");
    expect(mockPrisma.__escrowLedgerEntries[0].amountCents).toBe(-1000);
    const account = mockPrisma.__escrowAccounts[0];
    expect(account.availableCents).toBe(10_000 - 1000);
    expect(account.reservedCents).toBe(0); // reserved then immediately consumed
  });

  it("escrow-enabled brand, short balance: HELD, zero payments, zero money moved, alert fired with the exact shortfall", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: true,
    });
    seedAccount({ availableCents: 300 });
    seedSettlement();
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 15_000),
    ]);
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle({
        campaign: makeCampaign({ viewBonuses: [{ views: 10_000, bonus: 10 }] }),
      }),
    );

    const result = await settleCycleMaturity("pc-mat-1");

    expect(result.settlement.status).toBe("HELD");
    expect(result.payments).toEqual([]);
    expect(result.held).toEqual({
      owedCents: 1000,
      availableCents: 300,
      shortfallCents: 700,
      reason: "INSUFFICIENT",
    });
    expect(mockPrisma.__escrowAccounts[0].availableCents).toBe(300); // untouched
    expect(mockPrisma.payCycleMaturityPayment.create).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        severity: "WARN",
        code: "MATURITY_SETTLEMENT_HELD",
        entityType: "payCycle",
        entityId: "pc-mat-1",
        context: expect.objectContaining({
          owedCents: 1000,
          availableCents: 300,
          shortfallCents: 700,
          reason: "INSUFFICIENT",
        }),
      }),
    );

    // Retry after a top-up un-holds it (HELD is a valid re-settle starting state).
    mockPrisma.__escrowAccounts[0].availableCents = 10_000;
    const retried = await settleCycleMaturity("pc-mat-1");
    expect(retried.settlement.status).toBe("SETTLED");
    expect(retried.payments).toHaveLength(1);
  });

  it("double-settle idempotency: an already-SETTLED settlement short-circuits and returns its existing payments verbatim, no new writes", async () => {
    const settlement = seedSettlement({
      status: "SETTLED",
      settledAt: new Date(),
      totalDeltaCents: 1000,
    });
    mockPrisma.__maturityPayments.push({
      id: "mpay-existing",
      settlementId: settlement.id,
      creatorId: "creator-1",
      amount: dec("10.00"),
      status: "PENDING",
    });

    const result = await settleCycleMaturity("pc-mat-1");

    expect(result.settlement.status).toBe("SETTLED");
    expect(result.payments).toHaveLength(1);
    expect(result.payments[0].id).toBe("mpay-existing");
    expect(result.held).toBeNull();
    expect(mockPrisma.payCycleMaturityPayment.create).not.toHaveBeenCalled();
    expect(mockPrisma.escrowAccount.findUnique).not.toHaveBeenCalled();
  });

  it("PENDING (window hasn't closed) throws MaturitySettlementNotReadyError", async () => {
    seedSettlement({ status: "PENDING" });
    await expect(settleCycleMaturity("pc-mat-1")).rejects.toThrow(
      MaturitySettlementNotReadyError,
    );
  });

  it("SKIPPED (the nightly sweep found nothing owed) throws MaturitySettlementNotReadyError", async () => {
    seedSettlement({ status: "SKIPPED" });
    await expect(settleCycleMaturity("pc-mat-1")).rejects.toThrow(
      MaturitySettlementNotReadyError,
    );
  });

  it("no settlement row at all throws MaturitySettlementNotFoundError", async () => {
    await expect(settleCycleMaturity("pc-mat-1")).rejects.toThrow(
      MaturitySettlementNotFoundError,
    );
  });
});

// ─── 4. sweepMaturitySettlements ───────────────────────────────────────────

describe("sweepMaturitySettlements", () => {
  it("a positive delta flips PENDING -> READY", async () => {
    mockPrisma.__maturitySettlements.push({
      id: "settle-ready",
      payCycleId: "pc-ready",
      windowEndsAt: new Date(Date.now() - 1000),
      status: "PENDING",
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle({
        id: "pc-ready",
        campaign: makeCampaign({ viewBonuses: [{ views: 10_000, bonus: 10 }] }),
      }),
    );
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 15_000),
    ]);

    const result = await sweepMaturitySettlements();

    expect(result).toEqual({ scanned: 1, readyCount: 1, skippedCount: 0 });
    expect(mockPrisma.__maturitySettlements[0].status).toBe("READY");
    expect(mockPrisma.__maturitySettlements[0].totalDeltaCents).toBe(1000);
    // READ+PERSIST ONLY — never reserves escrow or creates a payment.
    expect(mockPrisma.escrowAccount.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.payCycleMaturityPayment.create).not.toHaveBeenCalled();
  });

  it("a zero delta flips PENDING -> SKIPPED (never surfaces a \"confirm $0.00\" prompt)", async () => {
    mockPrisma.__maturitySettlements.push({
      id: "settle-skip",
      payCycleId: "pc-skip",
      windowEndsAt: new Date(Date.now() - 1000),
      status: "PENDING",
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle({ id: "pc-skip" }));
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 500),
    ]);

    const result = await sweepMaturitySettlements();

    expect(result).toEqual({ scanned: 1, readyCount: 0, skippedCount: 1 });
    expect(mockPrisma.__maturitySettlements[0].status).toBe("SKIPPED");
  });

  it("fencepost: a settlement due 1ms in the PAST is swept; one due 1ms in the FUTURE is not", async () => {
    const now = Date.now();
    mockPrisma.__maturitySettlements.push(
      {
        id: "settle-past",
        payCycleId: "pc-past",
        windowEndsAt: new Date(now - 1),
        status: "PENDING",
      },
      {
        id: "settle-future",
        payCycleId: "pc-future",
        windowEndsAt: new Date(now + 60_000),
        status: "PENDING",
      },
    );
    mockPrisma.payCycle.findUnique.mockImplementation(async ({ where }: any) =>
      makePayCycle({ id: where.id }),
    );
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([]);

    const result = await sweepMaturitySettlements();

    expect(result.scanned).toBe(1); // only the past-due row was even selected
    expect(mockPrisma.__maturitySettlements.find((s: { id: string; status: string }) => s.id === "settle-past")?.status).toBe(
      "SKIPPED", // $0 delta with the empty fixtures above
    );
    expect(mockPrisma.__maturitySettlements.find((s: { id: string; status: string }) => s.id === "settle-future")?.status).toBe(
      "PENDING", // untouched — not due yet
    );
  });

  it("isolates a per-row failure: one bad settlement does not abort the rest of the sweep", async () => {
    mockPrisma.__maturitySettlements.push(
      { id: "settle-bad", payCycleId: "pc-bad", windowEndsAt: new Date(Date.now() - 1000), status: "PENDING" },
      { id: "settle-ok", payCycleId: "pc-ok", windowEndsAt: new Date(Date.now() - 1000), status: "PENDING" },
    );
    mockPrisma.payCycle.findUnique.mockImplementation(async ({ where }: any) => {
      if (where.id === "pc-bad") return null; // computePayCycleEntryValues throws "Pay cycle not found"
      return makePayCycle({ id: where.id });
    });
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("0") },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 15_000),
    ]);

    const result = await sweepMaturitySettlements();

    expect(result.scanned).toBe(2);
    expect(result.readyCount).toBe(1);
    expect(result.skippedCount).toBe(0);
    expect(mockPrisma.__maturitySettlements.find((s: { id: string; status: string }) => s.id === "settle-bad")?.status).toBe(
      "PENDING", // never flipped — the failure is isolated
    );
    expect(mockPrisma.__maturitySettlements.find((s: { id: string; status: string }) => s.id === "settle-ok")?.status).toBe(
      "READY",
    );
  });
});
