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
            amountCents?: number;
            consumedCents?: number;
            releasedCents?: number;
          };
          data: Record<string, unknown>;
        }) => {
          const row = escrowMaturityReservations.find((r) => r.id === where.id);
          if (!row) return { count: 0 };
          if (where.status && row.status !== where.status) return { count: 0 };
          // Grow CAS guards on the running amountCents the write's math used.
          if (
            typeof where.amountCents === "number" &&
            row.amountCents !== where.amountCents
          ) {
            return { count: 0 };
          }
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
      // Wave counter — settleCycleMaturity derives the next wave number from the
      // count of this settlement's prior MATURITY_PAYOUT ledger keys.
      count: vi.fn(
        async ({
          where,
        }: {
          where: { escrowAccountId?: string; idempotencyKey?: { startsWith?: string } };
        }) =>
          escrowLedgerEntries.filter((e) => {
            if (where.escrowAccountId && e.escrowAccountId !== where.escrowAccountId) {
              return false;
            }
            if (where.idempotencyKey?.startsWith) {
              return (
                typeof e.idempotencyKey === "string" &&
                (e.idempotencyKey as string).startsWith(where.idempotencyKey.startsWith)
              );
            }
            return true;
          }).length,
      ),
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
          orderBy,
        }: {
          where?: {
            status?: string | { in?: string[] };
            windowEndsAt?: { lte?: Date };
            payCycleId?: { not?: string; in?: string[] };
            payCycle?: { campaignId?: string };
          };
          orderBy?: { createdAt?: "asc" | "desc" };
        } = {}) => {
          let list = [...maturitySettlements];
          if (where?.status !== undefined) {
            if (typeof where.status === "string") {
              list = list.filter((s) => s.status === where.status);
            } else if (Array.isArray(where.status.in)) {
              const allowed = where.status.in;
              list = list.filter((s) => allowed.includes(s.status as string));
            }
          }
          if (where?.windowEndsAt?.lte) {
            const cutoff = where.windowEndsAt.lte as Date;
            list = list.filter((s) => (s.windowEndsAt as Date).getTime() <= cutoff.getTime());
          }
          if (where?.payCycleId?.not !== undefined) {
            const excluded = where.payCycleId.not;
            list = list.filter((s) => s.payCycleId !== excluded);
          }
          if (Array.isArray(where?.payCycleId?.in)) {
            const ids = where!.payCycleId!.in!;
            list = list.filter((s) => ids.includes(s.payCycleId as string));
          }
          if (where?.payCycle?.campaignId !== undefined) {
            // Relation filter — the real DB joins to PayCycle; a seeded
            // settlement fixture denormalises its origin cycle's campaignId so
            // the mock can honour `where: { payCycle: { campaignId } }`.
            const campaignId = where.payCycle.campaignId;
            list = list.filter((s) => s.campaignId === campaignId);
          }
          if (orderBy?.createdAt) {
            const dir = orderBy.createdAt === "desc" ? -1 : 1;
            list = [...list].sort(
              (a, b) =>
                dir *
                ((a.createdAt as Date).getTime() - (b.createdAt as Date).getTime()),
            );
          }
          // `payCycle.campaignId` is the relation the sweep selects for its
          // per-row boundary-lock key (round 4, MAJOR-1); the seeded fixtures
          // denormalise it onto the settlement row, same as the relation
          // FILTER above does.
          return list.map((s) => ({
            id: s.id,
            payCycleId: s.payCycleId,
            payCycle: { campaignId: s.campaignId },
          }));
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
      findMany: vi.fn(
        async ({
          where,
        }: {
          where: {
            settlementId: string | { in?: string[] };
            status?: string | { not?: string; in?: string[] };
          };
        }) => {
          let list =
            typeof where.settlementId === "string"
              ? maturityPayments.filter((p) => p.settlementId === where.settlementId)
              : maturityPayments.filter((p) =>
                  (where.settlementId as { in: string[] }).in.includes(p.settlementId as string),
                );
          if (where.status !== undefined) {
            if (typeof where.status === "string") {
              list = list.filter((p) => p.status === where.status);
            } else if (where.status.not !== undefined) {
              const excluded = (where.status as { not: string }).not;
              list = list.filter((p) => p.status !== excluded);
            } else if (Array.isArray(where.status.in)) {
              const allowed = where.status.in;
              list = list.filter((p) => allowed.includes(p.status as string));
            }
          }
          return list;
        },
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
// resolveAlert is the raise's counterpart (#1419 follow-up: the HELD alerts
// never auto-cleared). Spied, not stubbed away, so the success-path tests can
// assert the EXACT fingerprint tuple it closes.
const mockResolveAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
    resolveAlert: (...args: unknown[]) => mockResolveAlert(...args),
  }),
);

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
  settleMaturityOnClose,
  sumMaturityPaidCentsBySettlement,
  sweepMaturitySettlements,
  MaturityFinalWaveNotConsentedError,
  MaturitySettlementNotFoundError,
  MaturitySettlementNotReadyError,
} from "@/lib/pay-cycle-service";
import { DuplicateMaturityLedgerEntryError } from "@/lib/escrow/maturity-reservation";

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
  // The call site is `await resolveAlert({...}).catch(...)`, so the spy has to
  // return a PROMISE — a bare vi.fn() returns undefined and the `.catch` blows
  // up inside production code. Re-armed every test because the rejecting-path
  // test below consumes a mockRejectedValueOnce.
  mockResolveAlert.mockResolvedValue(1);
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

  it("rolling escrow: a SECOND wave GROWS the single settlement reservation and consumes under a wave-scoped ledger key", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: true,
    });
    // State AFTER wave 1: brand started at $100, wave 1 already consumed $10.
    seedAccount({ availableCents: 9_000, reservedCents: 0, version: 0 });
    // Window still OPEN → this wave stays PARTIAL (non-terminal).
    seedSettlement({
      id: "settle-1",
      status: "PARTIAL",
      windowEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    // Wave-1 artifacts: a fully-CONSUMED $10 reservation and its ledger entry.
    mockPrisma.__escrowMaturityReservations.push({
      id: "mresv_1",
      escrowAccountId: "acct-mat-1",
      brandId: "brand-mat-1",
      settlementId: "settle-1",
      amountCents: 1_000,
      consumedCents: 1_000,
      releasedCents: 0,
      status: "CONSUMED",
      resolvedAt: new Date(),
      createdAt: new Date(),
    });
    mockPrisma.__escrowLedgerEntries.push({
      id: "ledger_seed_1",
      escrowAccountId: "acct-mat-1",
      type: "MATURITY_PAYOUT",
      amountCents: -1_000,
      idempotencyKey: "maturity-settle:settle-1:1",
      createdAt: new Date(),
    });
    // Wave-1 already paid $10 to creator-1 (non-FAILED → nets out of the baseline).
    mockPrisma.__maturityPayments.push({
      id: "mpay-wave1",
      settlementId: "settle-1",
      creatorId: "creator-1",
      amount: dec("10.00"),
      status: "PENDING",
    });
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    // Views grew further and crossed a $30 tier — current total 55.00.
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 15_000),
    ]);
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle({
        campaign: makeCampaign({ viewBonuses: [{ views: 10_000, bonus: 30 }] }),
      }),
    );

    const result = await settleCycleMaturity("pc-mat-1");

    // baseline = persisted 25 + already-paid 10 = 35; current 55 → wave-2 delta 20.
    expect(result.settlement.status).toBe("PARTIAL");
    expect(result.payments).toHaveLength(1);
    expect(String(result.payments[0].amount)).toBe("20");
    expect(result.payments[0].escrowBacked).toBe(true);

    // The SAME reservation grew 1000 → 3000, fully consumed again.
    expect(mockPrisma.__escrowMaturityReservations).toHaveLength(1);
    const reservation = mockPrisma.__escrowMaturityReservations[0];
    expect(reservation.amountCents).toBe(3_000);
    expect(reservation.consumedCents).toBe(3_000);
    expect(reservation.status).toBe("CONSUMED");

    // Wave 2 draws under its own key; wave-1 entry untouched.
    expect(mockPrisma.__escrowLedgerEntries).toHaveLength(2);
    const wave2 = mockPrisma.__escrowLedgerEntries.find(
      (e: Record<string, unknown>) => e.idempotencyKey === "maturity-settle:settle-1:2",
    );
    expect(wave2).toBeTruthy();
    expect(wave2!.amountCents).toBe(-2_000);
    expect(wave2!.type).toBe("MATURITY_PAYOUT");

    // Grow reserved 2000 out of available (9000→7000), then consumed it (→0).
    const account = mockPrisma.__escrowAccounts[0];
    expect(account.availableCents).toBe(7_000);
    expect(account.reservedCents).toBe(0);
  });

  it("rolling escrow: a wave whose owed FITS the reservation's un-consumed remainder does NOT grow it (topUpCents === 0)", async () => {
    // COVERAGE GAP (verifier F2): every other rolling fixture seeds a FULLY
    // consumed reservation (consumedCents === amountCents), so `remaining` is
    // always 0, `topUpCents` is always positive, and cycle-close.ts's early
    // `topUpCents === 0 → PROCEED without growing` branch never executed. The
    // ONLY way remaining > 0 arises in production is the one this whole change
    // is about: a dispatch failure posted a MATURITY_PAYOUT_REVERSAL that handed
    // a payment's cents back into the reservation. So seed exactly that state.
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: true,
    });
    // Wave 1 reserved $10 out of $100 and consumed it; the payout then FAILED and
    // its reversal credited the $10 back — so the cents sit RESERVED and OPEN.
    seedAccount({ availableCents: 9_000, reservedCents: 1_000, version: 0 });
    seedSettlement({
      id: "settle-1",
      status: "PARTIAL",
      windowEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    mockPrisma.__escrowMaturityReservations.push({
      id: "mresv_1",
      escrowAccountId: "acct-mat-1",
      brandId: "brand-mat-1",
      settlementId: "settle-1",
      amountCents: 1_000,
      consumedCents: 0, // ← reversed back out. remaining = 1000.
      releasedCents: 0,
      status: "OPEN",
      resolvedAt: null,
      createdAt: new Date(),
    });
    mockPrisma.__escrowLedgerEntries.push({
      id: "ledger_seed_1",
      escrowAccountId: "acct-mat-1",
      type: "MATURITY_PAYOUT",
      amountCents: -1_000,
      idempotencyKey: "maturity-settle:settle-1:1",
      createdAt: new Date(),
    });
    // Wave 1's payment is FAILED → excluded from the baseline by design, so the
    // baseline is the persisted $25 alone.
    mockPrisma.__maturityPayments.push({
      id: "mpay-wave1",
      settlementId: "settle-1",
      creatorId: "creator-1",
      amount: dec("10.00"),
      status: "FAILED",
    });
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 15_000),
    ]);
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle({
        campaign: makeCampaign({ viewBonuses: [{ views: 10_000, bonus: 7 }] }),
      }),
    );

    const result = await settleCycleMaturity("pc-mat-1");

    // baseline 25, current 25 + 7 = 32 → this wave owes $7 (700c) ≤ remaining 1000.
    expect(result.settlement.status).toBe("PARTIAL");
    expect(String(result.payments[0].amount)).toBe("7");

    // NOT grown — the reservation's ceiling is untouched…
    const reservation = mockPrisma.__escrowMaturityReservations[0];
    expect(reservation.amountCents).toBe(1_000);
    // …and the wave drew from what was already there. THIS is the bug's
    // mechanism, asserted as behaviour: the 700c consumed here are literally the
    // cents the FAILED payment's reversal gave back.
    expect(reservation.consumedCents).toBe(700);
    expect(reservation.status).toBe("OPEN"); // 300c still un-consumed

    // No reserve happened, so free balance is untouched; reserved falls by the
    // consumed 700 alone.
    const account = mockPrisma.__escrowAccounts[0];
    expect(account.availableCents).toBe(9_000);
    expect(account.reservedCents).toBe(300);

    // Still a wave-scoped consume, under wave 2.
    const wave2 = mockPrisma.__escrowLedgerEntries.find(
      (e: Record<string, unknown>) => e.idempotencyKey === "maturity-settle:settle-1:2",
    );
    expect(wave2).toBeTruthy();
    expect(wave2!.amountCents).toBe(-700);
  });

  it("rolling escrow: a wave that EXCEEDS the un-consumed remainder tops up only the SHORTFALL", async () => {
    // The other half of the same branch: remaining > 0 but not enough, so the
    // grow is `owed - remaining`, not `owed`. Reversal-re-opened cents are being
    // spent by a later wave here — a partial-absorption version of the blocker.
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: true,
    });
    seedAccount({ availableCents: 9_000, reservedCents: 1_000, version: 0 });
    seedSettlement({
      id: "settle-1",
      status: "PARTIAL",
      windowEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    mockPrisma.__escrowMaturityReservations.push({
      id: "mresv_1",
      escrowAccountId: "acct-mat-1",
      brandId: "brand-mat-1",
      settlementId: "settle-1",
      amountCents: 1_000,
      consumedCents: 0, // remaining = 1000
      releasedCents: 0,
      status: "OPEN",
      resolvedAt: null,
      createdAt: new Date(),
    });
    mockPrisma.__escrowLedgerEntries.push({
      id: "ledger_seed_1",
      escrowAccountId: "acct-mat-1",
      type: "MATURITY_PAYOUT",
      amountCents: -1_000,
      idempotencyKey: "maturity-settle:settle-1:1",
      createdAt: new Date(),
    });
    mockPrisma.__maturityPayments.push({
      id: "mpay-wave1",
      settlementId: "settle-1",
      creatorId: "creator-1",
      amount: dec("10.00"),
      status: "FAILED",
    });
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 15_000),
    ]);
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle({
        campaign: makeCampaign({ viewBonuses: [{ views: 10_000, bonus: 20 }] }),
      }),
    );

    const result = await settleCycleMaturity("pc-mat-1");

    // baseline 25, current 45 → owed $20 (2000c); remaining 1000 → top up 1000.
    expect(result.settlement.status).toBe("PARTIAL");
    expect(String(result.payments[0].amount)).toBe("20");

    const reservation = mockPrisma.__escrowMaturityReservations[0];
    expect(reservation.amountCents).toBe(2_000); // grown by the SHORTFALL only
    expect(reservation.consumedCents).toBe(2_000);
    expect(reservation.status).toBe("CONSUMED");

    // Only the 1000c top-up came out of free balance (9000 → 8000); the other
    // 1000c was already reserved. Everything is then consumed.
    const account = mockPrisma.__escrowAccounts[0];
    expect(account.availableCents).toBe(8_000);
    expect(account.reservedCents).toBe(0);

    const wave2 = mockPrisma.__escrowLedgerEntries.find(
      (e: Record<string, unknown>) => e.idempotencyKey === "maturity-settle:settle-1:2",
    );
    expect(wave2!.amountCents).toBe(-2_000);
  });

  it("rolling escrow HELD: a GROW wave the balance can't fund → HELD with COHERENT numbers (available + shortfall == owed)", async () => {
    // Round 1 (M2): the grow test above, but the account is now too thin to fund
    // the SECOND wave's growth. The wave gate's HELD branch reports availableCents
    // as the total USABLE toward this wave (un-consumed remaining + free balance),
    // so the reported figures must reconcile: availableCents + shortfallCents ==
    // owedCents. A grow-wave HELD that mis-derived either half (e.g. summing the
    // WHOLE reservation instead of only its un-consumed remainder) would leave the
    // owner staring at an incoherent shortfall and — worse — could mis-size the
    // top-up they need to un-hold it.
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: true,
    });
    // Wave 1 fully consumed its $10 reservation; only $5.00 free balance is left —
    // far short of wave 2's $20 growth.
    seedAccount({ availableCents: 500, reservedCents: 0, version: 0 });
    seedSettlement({
      id: "settle-1",
      status: "PARTIAL",
      windowEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    mockPrisma.__escrowMaturityReservations.push({
      id: "mresv_1",
      escrowAccountId: "acct-mat-1",
      brandId: "brand-mat-1",
      settlementId: "settle-1",
      amountCents: 1_000,
      consumedCents: 1_000, // fully consumed by wave 1 → remaining 0
      releasedCents: 0,
      status: "CONSUMED",
      resolvedAt: new Date(),
      createdAt: new Date(),
    });
    mockPrisma.__escrowLedgerEntries.push({
      id: "ledger_seed_1",
      escrowAccountId: "acct-mat-1",
      type: "MATURITY_PAYOUT",
      amountCents: -1_000,
      idempotencyKey: "maturity-settle:settle-1:1",
      createdAt: new Date(),
    });
    mockPrisma.__maturityPayments.push({
      id: "mpay-wave1",
      settlementId: "settle-1",
      creatorId: "creator-1",
      amount: dec("10.00"),
      status: "PENDING",
    });
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 15_000),
    ]);
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle({
        campaign: makeCampaign({ viewBonuses: [{ views: 10_000, bonus: 30 }] }),
      }),
    );

    const result = await settleCycleMaturity("pc-mat-1");

    // baseline = persisted 25 + already-paid 10 = 35; current 55 → wave-2 owed 20
    // ($2000c). remaining reservation 0 + $5.00 free = $5.00 usable → short $15.00.
    expect(result.settlement.status).toBe("HELD");
    expect(result.payments).toEqual([]);
    expect(result.held).toEqual({
      owedCents: 2_000,
      availableCents: 500,
      shortfallCents: 1_500,
      reason: "INSUFFICIENT",
    });
    // The coherence invariant this test exists for — reported halves reconcile to
    // the wave's owed, by construction of evaluateMaturityWaveGate's HELD branch.
    expect(result.held!.availableCents + result.held!.shortfallCents).toBe(
      result.held!.owedCents,
    );

    // Zero money moved: the grow CAS throws BEFORE touching the account or the
    // reservation, so both are byte-identical to their pre-wave state.
    expect(mockPrisma.__escrowAccounts[0].availableCents).toBe(500);
    expect(mockPrisma.__escrowAccounts[0].reservedCents).toBe(0);
    expect(mockPrisma.__escrowMaturityReservations[0].amountCents).toBe(1_000);
    expect(mockPrisma.__escrowMaturityReservations[0].status).toBe("CONSUMED");
    expect(mockPrisma.__escrowLedgerEntries).toHaveLength(1); // no wave-2 draw
    expect(mockPrisma.payCycleMaturityPayment.create).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        // ERROR, not WARN — same reason as ESCROW_CYCLE_HELD: held money that
        // no tick clears on its own must reach the digest email.
        severity: "ERROR",
        code: "MATURITY_SETTLEMENT_HELD",
        entityId: "pc-mat-1",
        context: expect.objectContaining({
          owedCents: 2_000,
          availableCents: 500,
          shortfallCents: 1_500,
          reason: "INSUFFICIENT",
        }),
      }),
    );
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
        // ERROR, not WARN — same reason as ESCROW_CYCLE_HELD: held money that
        // no tick clears on its own must reach the digest email.
        severity: "ERROR",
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

    // PROVENANCE is persisted ON THE ROW, not just in the transient alert —
    // otherwise a queue of holds cannot be triaged (an INSUFFICIENT hold that
    // wants a brand top-up is indistinguishable from a FROZEN one that wants an
    // owner unfreeze).
    expect(result.settlement.heldReason).toBe("INSUFFICIENT");
    expect(result.settlement.heldAt).toBeInstanceOf(Date);

    // Retry after a top-up un-holds it (HELD is a valid re-settle starting state).
    mockPrisma.__escrowAccounts[0].availableCents = 10_000;
    const retried = await settleCycleMaturity("pc-mat-1");
    expect(retried.settlement.status).toBe("SETTLED");
    expect(retried.payments).toHaveLength(1);
    // ...and the provenance is CLEARED on the way out, so a stale reason can
    // never outlive the hold it explained.
    expect(retried.settlement.heldReason).toBeNull();
    expect(retried.settlement.heldAt).toBeNull();
  });

  it("a FROZEN account records heldReason FROZEN — distinguishable from an unfunded hold", async () => {
    // The triage case the row could not previously express: this hold needs an
    // OWNER UNFREEZE, and no brand top-up will ever release it. Before
    // provenance both wrote a bare `status: "HELD"`.
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: true,
    });
    seedAccount({ availableCents: 100_000, status: "FROZEN" });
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
    expect(result.held?.reason).toBe("FROZEN");
    expect(result.settlement.heldReason).toBe("FROZEN");
    // The distinction is the entire point — a FROZEN hold must not be
    // recorded the same way an unfunded one is.
    expect(result.settlement.heldReason).not.toBe("INSUFFICIENT");
    expect(mockPrisma.payCycleMaturityPayment.create).not.toHaveBeenCalled();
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

  it("PENDING with the window still OPEN pays a PARTIAL wave (rolling settlement — NOT a terminal reject anymore)", async () => {
    // Explicit non-escrow brand — a prior escrow test's mockResolvedValue would
    // otherwise leak (clearAllMocks resets call history, not implementations).
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: false,
    });
    seedSettlement({
      status: "PENDING",
      windowEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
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

    // Window open → non-terminal PARTIAL, settledAt stays null, top-up paid NOW.
    expect(result.settlement.status).toBe("PARTIAL");
    expect(result.settlement.settledAt).toBeNull();
    expect(result.payments).toHaveLength(1);
    expect(String(result.payments[0].amount)).toBe("10");
    expect(result.held).toBeNull();
  });

  it("a zero-delta wave on an OPEN window is a pure no-op: no payment, no status change, no write", async () => {
    const settlement = seedSettlement({
      status: "PARTIAL",
      windowEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    // Nothing crossed a bonus/CPM tier since the last wave — current == persisted.
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 500),
    ]);

    const result = await settleCycleMaturity("pc-mat-1");

    expect(result.settlement.status).toBe("PARTIAL"); // unchanged
    expect(result.payments).toEqual([]);
    expect(mockPrisma.payCycleMaturityPayment.create).not.toHaveBeenCalled();
    expect(settlement.status).toBe("PARTIAL");
    // "No write" has to be asserted DIRECTLY. Reading the status back cannot
    // prove it: the fall-through path recomputes `nextStatus` as PARTIAL for an
    // open window, so deleting the early return above leaves the status
    // assertion green while `entriesJson` and `totalDeltaCents` are silently
    // overwritten with this no-op wave's empty snapshot. (Round 5 vacuity
    // spot-check: deleting `if (owedCents === 0 && !isFinal) return …` used to
    // pass this whole file.)
    expect(mockPrisma.payCycleMaturitySettlement.update).not.toHaveBeenCalled();
    expect(settlement.entriesJson).toBeNull();
    expect(settlement.totalDeltaCents).toBeNull();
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

  // ── Round 6: the consent gate applies to the DIRECT path too ──────────────
  // The close driver is not the only way in — the brand's own POST route calls
  // this function. The payments page renders no button for an ended-window
  // PENDING/PARTIAL settlement, so a POST in that state is a blind confirm of a
  // figure the brand was never shown, which is what READY exists to prevent.
  // Gating here rather than in the caller means no entry point can route around
  // it, including the human-driven ones.
  for (const startStatus of ["PENDING", "PARTIAL"] as const) {
    it(`refuses a FINAL wave on a ${startStatus} settlement even when called directly, and moves no money`, async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        brandPayoutMethod: "STRIPE_CONNECT",
        escrowEnabled: true,
      });
      const account = seedAccount({ availableCents: 10_000, reservedCents: 0, version: 0 });
      const settlement = seedSettlement({
        status: startStatus,
        windowEndsAt: new Date(Date.now() - 1000),
      });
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

      await expect(settleCycleMaturity("pc-mat-1")).rejects.toThrow(
        MaturityFinalWaveNotConsentedError,
      );

      expect(settlement.status).toBe(startStatus);
      expect(mockPrisma.__maturityPayments).toEqual([]);
      expect(account.availableCents).toBe(10_000);
      expect(mockPrisma.__escrowLedgerEntries).toEqual([]);
    });
  }

  // ── Round 6, finding #6: the settle-wave duplicate-throw site ─────────────
  //
  // `settleCycleMaturity` derives its wave number from a LIVE count of this
  // settlement's prior `maturity-settle:<id>:` keys and then writes the key that
  // count implies, so a duplicate is unreachable while those two agree — which
  // is precisely why swallowing the flag would be dangerous rather than
  // harmless. The FIRST time the key space and its counter diverged, a swallowed
  // duplicate would return "success" from a post that debited NOTHING, and the
  // wave would go on to mint payment rows and flip the settlement SETTLED
  // against a draw that never happened: payouts with no escrow debit behind
  // them. This forces exactly that divergence (a stale counter reading 0 while
  // wave 1's key is already spent) and pins the fail-closed behaviour.
  //
  // The happy path — count and key agreeing, so wave 2 mints `:2` and no
  // duplicate arises — is covered by "rolling escrow: a SECOND wave GROWS the
  // single settlement reservation and consumes under a wave-scoped ledger key".
  it("a settle wave whose ledger key is already spent RAISES rather than settling against a draw that never happened", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: true,
    });
    const account = seedAccount({ availableCents: 10_000, reservedCents: 0, version: 0 });
    const settlement = seedSettlement({
      status: "READY", // consented — this test is about the ledger, not consent
      windowEndsAt: new Date(Date.now() - 1000),
    });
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

    // Wave 1's key is ALREADY SPENT on this account…
    mockPrisma.__escrowLedgerEntries.push({
      id: "ledger-preexisting",
      escrowAccountId: account.id,
      idempotencyKey: `maturity-settle:${settlement.id}:1`,
      type: "MATURITY_PAYOUT",
      amountCents: 1_000,
    });
    // …but the counter this wave derives its key from does not see it. This is
    // the divergence the guard exists for, and the only way to reach the site.
    mockPrisma.escrowLedgerEntry.count.mockResolvedValueOnce(0);

    // ONE call only: the forced divergence is single-shot, and a second call
    // would see the first's side effects and settle normally — asserting twice
    // would silently be asserting about a different scenario.
    const raised = await settleCycleMaturity("pc-mat-1").then(
      (ok) => ok as never,
      (err: unknown) => err,
    );
    expect(raised).toBeInstanceOf(DuplicateMaturityLedgerEntryError);
    expect((raised as Error).message).toContain(
      `maturity-settle:${settlement.id}:1`,
    );

    // The settlement was NOT terminalised: the status flip is downstream of the
    // throw, so the books never recorded a settled window behind a phantom draw.
    expect(settlement.status).toBe("READY");
    expect(settlement.settledAt ?? null).toBeNull();
    // And no SECOND ledger entry was appended — the pre-seeded one is all there
    // is, i.e. nothing was posted as if it had drawn.
    expect(mockPrisma.__escrowLedgerEntries).toHaveLength(1);
    // NOTE: this mock's `$transaction` runs the callback WITHOUT rollback, so
    // rows written before the throw (the reservation, the payment rows) survive
    // here in a way they never would against Postgres. The assertions above are
    // deliberately confined to what the throw itself guarantees — that the wave
    // never reached its terminal write — rather than to rollback, which is the
    // database's job and is asserted in the integration suites.
  });
});

// ─── 4. sweepMaturitySettlements ───────────────────────────────────────────

describe("sweepMaturitySettlements", () => {
  it("a positive delta flips PENDING -> READY", async () => {
    mockPrisma.__maturitySettlements.push({
      id: "settle-ready",
      payCycleId: "pc-ready",
      campaignId: "camp-mat-1",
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

    expect(result).toEqual({ scanned: 1, readyCount: 1, skippedCount: 0, settledCount: 0 });
    expect(mockPrisma.__maturitySettlements[0].status).toBe("READY");
    expect(mockPrisma.__maturitySettlements[0].totalDeltaCents).toBe(1000);
    // Round 4 (MAJOR-2): READY is NON-terminal, so the owed ceiling must NOT be
    // frozen — a later wave can still mint against this settlement, and a frozen
    // ceiling here would cap money the engine is still going to owe.
    expect(mockPrisma.__maturitySettlements[0].settledOwedByCreatorJson).toBeUndefined();
    // Never reserves escrow or creates a payment.
    expect(mockPrisma.escrowAccount.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.payCycleMaturityPayment.create).not.toHaveBeenCalled();
  });

  it("a zero delta flips PENDING -> SKIPPED (never surfaces a \"confirm $0.00\" prompt)", async () => {
    mockPrisma.__maturitySettlements.push({
      id: "settle-skip",
      payCycleId: "pc-skip",
      campaignId: "camp-mat-1",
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

    expect(result).toEqual({ scanned: 1, readyCount: 0, skippedCount: 1, settledCount: 0 });
    expect(mockPrisma.__maturitySettlements[0].status).toBe("SKIPPED");
    // Round 4 (MAJOR-2): SKIPPED is TERMINAL, so the sweep must freeze the
    // per-creator owed ceiling here too. Nothing was ever owed, so the correct
    // snapshot is PRESENT-AND-EMPTY — NOT null/undefined. The distinction is
    // load-bearing: `computeMaturitySettlementOwedCentsForCreator` reads `{}` as
    // "every creator on this settlement is owed 0" (a verified zero) and a
    // MISSING snapshot as the legacy fail-closed case. If this write regressed,
    // every sweep-terminalized settlement would reach the PATCH re-arm guard
    // through the legacy branch and refuse LEGITIMATE re-arms forever.
    expect(mockPrisma.__maturitySettlements[0].settledOwedByCreatorJson).toEqual({});
    expect(mockPrisma.__maturitySettlements[0].settledOwedByCreatorJson).not.toBeNull();
    expect(mockPrisma.__maturitySettlements[0].settledOwedByCreatorJson).not.toBeUndefined();
  });

  it("rolling: a PARTIAL whose window ENDED with a residual delta flips PARTIAL -> READY (final wave to confirm)", async () => {
    mockPrisma.__maturitySettlements.push({
      id: "settle-partial-ready",
      payCycleId: "pc-partial-ready",
      campaignId: "camp-mat-1",
      windowEndsAt: new Date(Date.now() - 1000),
      status: "PARTIAL",
    });
    // Wave(s) already paid $10; the post kept earning past the window end.
    mockPrisma.__maturityPayments.push({
      id: "mpay-prior",
      settlementId: "settle-partial-ready",
      creatorId: "creator-1",
      amount: dec("10.00"),
      status: "PENDING",
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle({
        id: "pc-partial-ready",
        campaign: makeCampaign({ viewBonuses: [{ views: 10_000, bonus: 30 }] }),
      }),
    );
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 15_000),
    ]);

    const result = await sweepMaturitySettlements();

    // baseline 25 + paid 10 = 35; current 55 → residual 20 remains → READY.
    expect(result).toEqual({ scanned: 1, readyCount: 1, skippedCount: 0, settledCount: 0 });
    expect(mockPrisma.__maturitySettlements[0].status).toBe("READY");
    expect(mockPrisma.__maturitySettlements[0].totalDeltaCents).toBe(2000);
  });

  it("rolling: a PARTIAL whose window ENDED fully covered by prior waves flips PARTIAL -> SETTLED (not a $0 READY)", async () => {
    mockPrisma.__maturitySettlements.push({
      id: "settle-partial-settled",
      payCycleId: "pc-partial-settled",
      campaignId: "camp-mat-1",
      windowEndsAt: new Date(Date.now() - 1000),
      status: "PARTIAL",
    });
    // A prior wave paid the full $10 that ever accrued — nothing left to owe.
    mockPrisma.__maturityPayments.push({
      id: "mpay-prior-2",
      settlementId: "settle-partial-settled",
      creatorId: "creator-1",
      amount: dec("10.00"),
      status: "PENDING",
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle({
        id: "pc-partial-settled",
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

    // baseline 25 + paid 10 = 35; current 35 → residual 0, but a wave DID pay →
    // terminal SETTLED, never a "confirm $0.00" READY prompt.
    expect(result).toEqual({ scanned: 1, readyCount: 0, skippedCount: 0, settledCount: 1 });
    expect(mockPrisma.__maturitySettlements[0].status).toBe("SETTLED");
    expect(mockPrisma.__maturitySettlements[0].settledAt).toBeTruthy();
    // Round 4 (MAJOR-2): SETTLED is TERMINAL, so the CUMULATIVE per-creator owed
    // is frozen here — the ceiling the PATCH re-arm guard reads from now on.
    // CUMULATIVE, not the incremental delta: `totalDeltaCents` is 0 on this
    // final pass (the prior $10 wave covered everything), while the frozen owed
    // is the full max(0, current 35 − closeBaseline 25) = $10.00.
    expect(mockPrisma.__maturitySettlements[0].settledOwedByCreatorJson).toEqual({
      "creator-1": 1000,
    });
    expect(mockPrisma.__maturitySettlements[0].totalDeltaCents).toBe(0);
  });

  it("fencepost: a settlement due 1ms in the PAST is swept; one due 1ms in the FUTURE is not", async () => {
    const now = Date.now();
    mockPrisma.__maturitySettlements.push(
      {
        id: "settle-past",
        payCycleId: "pc-past",
        campaignId: "camp-mat-1",
        windowEndsAt: new Date(now - 1),
        status: "PENDING",
      },
      {
        id: "settle-future",
        payCycleId: "pc-future",
        campaignId: "camp-mat-1",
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
      { id: "settle-bad", payCycleId: "pc-bad", campaignId: "camp-mat-1", windowEndsAt: new Date(Date.now() - 1000), status: "PENDING" },
      { id: "settle-ok", payCycleId: "pc-ok", campaignId: "camp-mat-1", windowEndsAt: new Date(Date.now() - 1000), status: "PENDING" },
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

// ─── 5. computeMaturitySettlementDelta — rolling baseline (prior waves) ──────

describe("computeMaturitySettlementDelta — rolling baseline (already-paid waves net out)", () => {
  function seedSettlementRow(id = "settle-roll") {
    const row = {
      id,
      payCycleId: "pc-mat-1",
      status: "PARTIAL",
      windowEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      createdAt: new Date(),
    };
    mockPrisma.__maturitySettlements.push(row);
    return row;
  }

  it("subtracts every NON-FAILED prior top-up from the baseline (no double-pay across waves)", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle({ campaign: makeCampaign({ viewBonuses: [{ views: 10_000, bonus: 30 }] }) }),
    );
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 15_000), // current 55.00
    ]);
    const s = seedSettlementRow();
    mockPrisma.__maturityPayments.push({
      id: "mp-1",
      settlementId: s.id,
      creatorId: "creator-1",
      amount: dec("10.00"),
      status: "PENDING",
    });

    const delta = await computeMaturitySettlementDelta("pc-mat-1");

    // 55 - (25 persisted + 10 already paid) = 20.00 = 2000 cents.
    expect(delta.totalDeltaCents).toBe(2000);
    expect(delta.entries).toEqual([{ creatorId: "creator-1", deltaCents: 2000 }]);
  });

  it("a FAILED (reversed) prior top-up RE-ENTERS the payable delta — its amount is NOT in the baseline", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle({ campaign: makeCampaign({ viewBonuses: [{ views: 10_000, bonus: 15 }] }) }),
    );
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 15_000), // current 40.00
    ]);
    const s = seedSettlementRow();
    // This $10 wave FAILED (was reversed) — it must NOT reduce the baseline.
    mockPrisma.__maturityPayments.push({
      id: "mp-failed",
      settlementId: s.id,
      creatorId: "creator-1",
      amount: dec("10.00"),
      status: "FAILED",
    });

    const delta = await computeMaturitySettlementDelta("pc-mat-1");

    // baseline = 25 only (FAILED excluded); current 40 → 15.00 = 1500 cents.
    // If the FAILED $10 were wrongly counted, this would be 500.
    expect(delta.totalDeltaCents).toBe(1500);
  });

  it("cross-wave idempotency: a creator whose current total exactly equals persisted + already-paid contributes 0", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle({ campaign: makeCampaign({ viewBonuses: [{ views: 10_000, bonus: 10 }] }) }),
    );
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 15_000), // current 35.00
    ]);
    const s = seedSettlementRow();
    mockPrisma.__maturityPayments.push({
      id: "mp-2",
      settlementId: s.id,
      creatorId: "creator-1",
      amount: dec("10.00"),
      status: "PENDING",
    });

    const delta = await computeMaturitySettlementDelta("pc-mat-1");

    // 35 - (25 + 10) = 0 → no new wave.
    expect(delta.totalDeltaCents).toBe(0);
    expect(delta.entries).toEqual([]);
  });

  it("floors at 0 even with prior payments (an over-paid creator never claws back)", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle());
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 500), // current 25.00 (base only)
    ]);
    const s = seedSettlementRow();
    mockPrisma.__maturityPayments.push({
      id: "mp-3",
      settlementId: s.id,
      creatorId: "creator-1",
      amount: dec("20.00"),
      status: "PENDING",
    });

    const delta = await computeMaturitySettlementDelta("pc-mat-1");

    // 25 - (25 + 20) = -20 → floored to 0.
    expect(delta.totalDeltaCents).toBe(0);
  });
});

// ─── 6. settleMaturityOnClose — close-triggered rolling wave driver ──────────

describe("settleMaturityOnClose", () => {
  beforeEach(() => {
    // Non-escrow brand; each prior settlement computes a deterministic +$10 wave.
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: false,
    });
    mockPrisma.payCycle.findUnique.mockImplementation(async ({ where }: any) =>
      makePayCycle({
        id: where.id,
        campaign: makeCampaign({ viewBonuses: [{ views: 10_000, bonus: 10 }] }),
      }),
    );
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 15_000),
    ]);
  });

  function seedPriorSettlement(over: Record<string, unknown>) {
    const row = {
      id: `settle-${over.payCycleId}`,
      status: "PENDING",
      totalDeltaCents: null,
      entriesJson: null,
      settledAt: null,
      createdAt: new Date(),
      ...over,
    };
    mockPrisma.__maturitySettlements.push(row);
    return row;
  }

  it("settles every prior non-terminal settlement of the SAME campaign: OPEN windows PARTIAL, ended-but-unconsented windows DEFERRED; excludes the just-closed cycle, other campaigns, and terminals", async () => {
    const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const past = new Date(Date.now() - 1000);
    // Prior, same campaign, window OPEN → PARTIAL wave.
    seedPriorSettlement({
      payCycleId: "pc-open",
      campaignId: "camp-X",
      windowEndsAt: future,
      status: "PENDING",
      createdAt: new Date(1),
    });
    // Prior, same campaign, window ENDED and still PENDING → a wave here would be
    // FINAL against a settlement the brand has never confirmed. REFUSED (round 6);
    // the nightly sweep publishes it as READY first. This assertion previously
    // read `SETTLED` and was the blocker.
    seedPriorSettlement({
      payCycleId: "pc-ended",
      campaignId: "camp-X",
      windowEndsAt: past,
      status: "PENDING",
      createdAt: new Date(2),
    });
    // Different campaign — excluded by the relation filter.
    const other = seedPriorSettlement({
      payCycleId: "pc-otherC",
      campaignId: "camp-Y",
      windowEndsAt: future,
      status: "PENDING",
    });
    // The just-closed cycle's OWN fresh settlement — excluded by payCycleId.
    const own = seedPriorSettlement({
      payCycleId: "pc-closing",
      campaignId: "camp-X",
      windowEndsAt: future,
      status: "PENDING",
    });
    // Terminal — excluded by status.
    const done = seedPriorSettlement({
      payCycleId: "pc-done",
      campaignId: "camp-X",
      windowEndsAt: past,
      status: "SETTLED",
    });

    const result = await settleMaturityOnClose("camp-X", "pc-closing");

    expect(result.attempted).toEqual(["pc-open", "pc-ended"]); // createdAt asc
    expect(result.paid).toEqual(["pc-open"]);
    expect(result.held).toEqual([]);
    expect(result.deferred).toEqual(["pc-ended"]);

    const open = mockPrisma.__maturitySettlements.find(
      (s: Record<string, unknown>) => s.payCycleId === "pc-open",
    );
    const ended = mockPrisma.__maturitySettlements.find(
      (s: Record<string, unknown>) => s.payCycleId === "pc-ended",
    );
    expect(open!.status).toBe("PARTIAL"); // window open → keeps rolling
    expect(ended!.status).toBe("PENDING"); // window ended, unconsented → untouched
    expect(
      mockPrisma.__maturityPayments.filter(
        (p: Record<string, unknown>) => p.settlementId === "settle-pc-ended",
      ),
    ).toEqual([]); // and nothing minted against it
    // Untouched:
    expect(other.status).toBe("PENDING");
    expect(own.status).toBe("PENDING");
    expect(done.status).toBe("SETTLED");
  });

  it("isolates a per-origin failure: one bad prior settlement never blocks the others (or the close)", async () => {
    const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    seedPriorSettlement({
      payCycleId: "pc-bad",
      campaignId: "camp-X",
      windowEndsAt: future,
      status: "PENDING",
      createdAt: new Date(1),
    });
    seedPriorSettlement({
      payCycleId: "pc-good",
      campaignId: "camp-X",
      windowEndsAt: future,
      status: "PENDING",
      createdAt: new Date(2),
    });
    mockPrisma.payCycle.findUnique.mockImplementation(async ({ where }: any) => {
      if (where.id === "pc-bad") return null; // settleCycleMaturity throws "Pay cycle not found"
      return makePayCycle({
        id: where.id,
        campaign: makeCampaign({ viewBonuses: [{ views: 10_000, bonus: 10 }] }),
      });
    });

    const result = await settleMaturityOnClose("camp-X", "pc-closing");

    expect(result.attempted).toEqual(["pc-bad", "pc-good"]);
    expect(result.paid).toEqual(["pc-good"]);
    const good = mockPrisma.__maturitySettlements.find(
      (s: Record<string, unknown>) => s.payCycleId === "pc-good",
    );
    expect(good!.status).toBe("PARTIAL");
    const bad = mockPrisma.__maturitySettlements.find(
      (s: Record<string, unknown>) => s.payCycleId === "pc-bad",
    );
    expect(bad!.status).toBe("PENDING"); // never flipped
  });

  // ── Round 6 blocker: the consent gate is WINDOW-shaped, not STATUS-shaped ──
  //
  // The status filter (`PENDING`/`PARTIAL`/`HELD`, excluding `READY`) reads like
  // a consent gate but is not one, because finality is decided by the WINDOW.
  // A settlement whose window has ENDED but which the nightly sweep has not yet
  // visited is still PENDING/PARTIAL, so it passed the filter, was computed as
  // `isFinal`, and was driven straight to SETTLED — minting payment rows and
  // drawing escrow with zero brand consent, never passing through READY. Whether
  // consent was required at all came down to which job won the race.
  //
  // These assert on the ESCROW BALANCE and the MINTED-PAYMENT SET, not just on
  // status: the original reproduction showed a settlement can be left looking
  // untouched by one measure while 1,000c has already left the account.
  // `escrowEnabled: true` throughout, so "not a cent moved" is a real assertion
  // and not an artifact of a non-escrow fixture.
  for (const startStatus of ["PENDING", "PARTIAL"] as const) {
    it(`an ENDED window still ${startStatus} is REFUSED on close: no SETTLED, no payment rows, not a cent of escrow drawn`, async () => {
      mockPrisma.user.findUnique.mockResolvedValue({
        brandPayoutMethod: "STRIPE_CONNECT",
        escrowEnabled: true,
      });
      const account = seedAccount({ availableCents: 10_000, reservedCents: 0, version: 0 });

      const ended = seedPriorSettlement({
        payCycleId: "pc-ended-unconsented",
        campaignId: "camp-X",
        windowEndsAt: new Date(Date.now() - 1000), // window CLOSED
        status: startStatus,
        totalDeltaCents: 1_000,
        createdAt: new Date(1),
      });

      const result = await settleMaturityOnClose("camp-X", "pc-closing");

      // It IS a candidate (the status filter cannot see the window) — and is
      // then refused by the gate rather than paid.
      expect(result.attempted).toEqual(["pc-ended-unconsented"]);
      expect(result.paid).toEqual([]);
      expect(result.held).toEqual([]);
      expect(result.deferred).toEqual(["pc-ended-unconsented"]);

      // Status: never terminalised, and never silently advanced either.
      expect(ended.status).toBe(startStatus);
      expect(ended.settledAt ?? null).toBeNull();
      // `settledOwedByCreatorJson` is a money-guard input the PATCH re-arm route
      // reads; freezing it is part of terminalising and must not have happened.
      expect(
        (ended as Record<string, unknown>).settledOwedByCreatorJson ?? null,
      ).toBeNull();

      // Minted-payment set: EMPTY. The probe that found this bug showed
      // `paymentsMinted: ["10"]` here.
      expect(
        mockPrisma.__maturityPayments.filter(
          (p: Record<string, unknown>) => p.settlementId === ended.id,
        ),
      ).toEqual([]);

      // Escrow: untouched. The probe showed 10000 -> 9000 on a settlement the
      // brand never approved.
      expect(account.availableCents).toBe(10_000);
      expect(account.reservedCents).toBe(0);
      expect(account.lifetimePaidOutCents).toBe(BigInt(0));
      expect(mockPrisma.__escrowLedgerEntries).toEqual([]);
      expect(mockPrisma.__escrowMaturityReservations).toEqual([]);
    });
  }

  it("the refusal is DEFERRAL, not failure: the sweep then publishes the same row as READY for the brand to confirm", async () => {
    // Proves the gate is self-healing rather than a dead end — the money is not
    // stranded, it is routed through the consent step it was meant to pass.
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: true,
    });
    seedAccount({ availableCents: 10_000, reservedCents: 0, version: 0 });
    const ended = seedPriorSettlement({
      payCycleId: "pc-ended-unconsented",
      campaignId: "camp-X",
      windowEndsAt: new Date(Date.now() - 1000),
      status: "PENDING",
      createdAt: new Date(1),
    });

    const onClose = await settleMaturityOnClose("camp-X", "pc-closing");
    expect(onClose.deferred).toEqual(["pc-ended-unconsented"]);
    expect(ended.status).toBe("PENDING");

    const sweep = await sweepMaturitySettlements();

    expect(sweep.readyCount).toBe(1);
    expect(ended.status).toBe("READY"); // now awaiting the brand's click
    // Still nothing minted and nothing drawn — READY is an authorization state.
    expect(mockPrisma.__maturityPayments).toEqual([]);
    expect(mockPrisma.__escrowAccounts[0].availableCents).toBe(10_000);
  });

  it("a wave whose window is still OPEN is unaffected by the gate — PARTIAL top-ups keep auto-paying", async () => {
    // Guards against over-correcting: consent is required for the FINAL wave
    // only. Open-window waves auto-pay by owner ruling, escrow included.
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: true,
    });
    const account = seedAccount({ availableCents: 10_000, reservedCents: 0, version: 0 });
    const open = seedPriorSettlement({
      payCycleId: "pc-open-partial",
      campaignId: "camp-X",
      windowEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      status: "PARTIAL",
      createdAt: new Date(1),
    });

    const result = await settleMaturityOnClose("camp-X", "pc-closing");

    expect(result.paid).toEqual(["pc-open-partial"]);
    expect(result.deferred).toEqual([]);
    expect(open.status).toBe("PARTIAL");
    expect(
      mockPrisma.__maturityPayments.filter(
        (p: Record<string, unknown>) => p.settlementId === open.id,
      ),
    ).toHaveLength(1);
    expect(account.availableCents).toBe(9_000); // the draw DID happen here
  });

  it("READY is INERT on close — no wave, no payments, no escrow movement; HELD IS retried (round 5, FIX 1)", async () => {
    // Escrow-enabled ON PURPOSE. On a non-escrow brand the ledger/reservation
    // assertions below would be vacuously empty for BOTH settlements; with
    // escrow on, the HELD retry provably moves money, so "READY moved none" is
    // a real distinction and not an artifact of the fixture.
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: true,
    });
    seedAccount({ availableCents: 10_000, reservedCents: 0, version: 0 });

    const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    // READY = the sweep found money owed and is WAITING for the brand to press
    // "Confirm top-up". It is an AUTHORIZATION state; a later cycle closing is
    // not the brand's consent.
    const ready = seedPriorSettlement({
      payCycleId: "pc-ready",
      campaignId: "camp-X",
      windowEndsAt: future,
      status: "READY",
      totalDeltaCents: 1_000,
      createdAt: new Date(1),
    });
    // HELD = the brand ALREADY consented; the wave only failed for want of
    // funds. Retrying it is finishing an authorized instruction, not starting
    // an unauthorized one — so it stays in the close-triggered candidate set.
    const held = seedPriorSettlement({
      payCycleId: "pc-held",
      campaignId: "camp-X",
      windowEndsAt: future,
      status: "HELD",
      totalDeltaCents: 1_000,
      createdAt: new Date(2),
    });

    const result = await settleMaturityOnClose("camp-X", "pc-closing");

    // READY never even enters the candidate set — it is filtered at the query.
    expect(result.attempted).toEqual(["pc-held"]);
    expect(result.paid).toEqual(["pc-held"]);
    expect(result.held).toEqual([]);

    // ── READY: completely untouched ──
    expect(ready.status).toBe("READY"); // still awaiting the brand's click
    expect(
      mockPrisma.__maturityPayments.filter(
        (p: Record<string, unknown>) => p.settlementId === ready.id,
      ),
    ).toEqual([]); // no payment rows minted
    expect(
      mockPrisma.__escrowMaturityReservations.filter(
        (r: Record<string, unknown>) => r.settlementId === ready.id,
      ),
    ).toEqual([]); // no reservation opened
    expect(
      mockPrisma.__escrowLedgerEntries.filter(
        (e: Record<string, unknown>) =>
          typeof e.idempotencyKey === "string" &&
          (e.idempotencyKey as string).startsWith(`maturity-settle:${ready.id}:`),
      ),
    ).toEqual([]); // not a cent drawn

    // ── HELD: genuinely retried, and it really did move money ──
    expect(held.status).toBe("PARTIAL"); // window still open → non-terminal
    const heldPayments = mockPrisma.__maturityPayments.filter(
      (p: Record<string, unknown>) => p.settlementId === held.id,
    );
    expect(heldPayments).toHaveLength(1);
    expect(String(heldPayments[0].amount)).toBe("10");
    expect(mockPrisma.__escrowLedgerEntries).toHaveLength(1);
    expect(mockPrisma.__escrowLedgerEntries[0].idempotencyKey).toBe(
      `maturity-settle:${held.id}:1`,
    );
    // Exactly ONE $10 draw total — the READY settlement contributed nothing.
    expect(mockPrisma.__escrowAccounts[0].availableCents).toBe(9_000);
  });
});

// ─── 6. sumMaturityPaidCentsBySettlement — the SETTLED summary figure ───────
//
// Round 5, FIX 2. `totalDeltaCents` is the LAST WAVE's incremental delta, so a
// settlement that paid across several waves terminalises with 0 there and any
// summary reading it announced "$0.00" for a window that moved real money.

describe("sumMaturityPaidCentsBySettlement (round 5, FIX 2)", () => {
  it("a two-wave settlement that terminalises with a 0 delta reports $80 CUMULATIVE, not the $0 last delta", async () => {
    // Wave 1 paid $50, wave 2 paid $30. Both rows are minted and non-FAILED.
    mockPrisma.__maturityPayments.push(
      {
        id: "mpay-w1",
        settlementId: "settle-cum",
        creatorId: "creator-1",
        amount: dec("50.00"),
        status: "PENDING",
      },
      {
        id: "mpay-w2",
        settlementId: "settle-cum",
        creatorId: "creator-1",
        amount: dec("30.00"),
        status: "SENT",
      },
    );
    // Window has ENDED → the next wave is FINAL and terminalises the row. READY
    // (not PARTIAL) because a FINAL wave may only run against a settlement the
    // brand has consented to — the sweep publishes the ended window as READY and
    // the brand's confirm click is what reaches here. See
    // CONSENTED_FINAL_MATURITY_WAVE_STATUSES.
    mockPrisma.__maturitySettlements.push({
      id: "settle-cum",
      payCycleId: "pc-mat-1",
      status: "READY",
      windowEndsAt: new Date(Date.now() - 1000),
      settledAt: null,
      entriesJson: null,
      totalDeltaCents: 3_000, // what wave 2 wrote
      createdAt: new Date(),
    });
    // Persisted at close: $25. Current: $25 base + an $80 bonus tier = $105.
    // Baseline = 25 persisted + 80 already paid = 105 → this final wave owes 0.
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 15_000),
    ]);
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle({
        campaign: makeCampaign({ viewBonuses: [{ views: 10_000, bonus: 80 }] }),
      }),
    );

    const result = await settleCycleMaturity("pc-mat-1");

    // The final wave is a genuine no-op payment-wise, and it terminalises…
    expect(result.settlement.status).toBe("SETTLED");
    expect(result.payments).toEqual([]);
    // …writing 0 into totalDeltaCents. THIS is the number the old SETTLED
    // summary rendered, and it is why it said "$0.00" after paying $80.
    expect(result.settlement.totalDeltaCents).toBe(0);

    // The cumulative figure the summary now renders instead. $50 of it is still
    // PENDING (nobody dispatched it) and $30 was actually SENT — the split is
    // the point, see the disbursement-state test below.
    const paid = await sumMaturityPaidCentsBySettlement(["settle-cum"]);
    expect(paid.get("settle-cum")).toEqual({
      paidOutCents: 3_000,
      reconcilingCents: 0,
      awaitingPayoutCents: 5_000,
      failedCents: 0,
    });
  });

  // ── Round 6, finding #3 ──────────────────────────────────────────────────
  // This used to return ONE number counting every non-FAILED row, which the
  // payments page rendered as "Maturity top-up settled: $X". Every maturity
  // payment row is born PENDING (settleCycleMaturity mints them all PENDING and
  // dispatch is a separate, brand-initiated action), so that figure reported
  // money as paid before a cent had moved. The split below is what makes the
  // label honest — and what lets the UI tell "nothing owed" apart from "owed,
  // but every payout failed".
  it("splits by disbursement state: SENT/CONFIRMED are paid out, PENDING/APPROVED only committed, FAILED still owed", async () => {
    mockPrisma.__maturityPayments.push(
      { id: "a1", settlementId: "s-a", creatorId: "c1", amount: dec("12.34"), status: "SENT" },
      { id: "a1b", settlementId: "s-a", creatorId: "c5", amount: dec("1.00"), status: "CONFIRMED" },
      // Minted, owed, NOT dispatched — must never be labelled "paid".
      { id: "a2", settlementId: "s-a", creatorId: "c2", amount: dec("0.66"), status: "PENDING" },
      { id: "a2b", settlementId: "s-a", creatorId: "c6", amount: dec("2.00"), status: "APPROVED" },
      // Reversed — the money never left, but the creator is STILL OWED it.
      { id: "a3", settlementId: "s-a", creatorId: "c3", amount: dec("99.00"), status: "FAILED" },
      { id: "b1", settlementId: "s-b", creatorId: "c1", amount: dec("5.00"), status: "SENT" },
      // Belongs to a settlement nobody asked about.
      { id: "z1", settlementId: "s-z", creatorId: "c1", amount: dec("7.00"), status: "SENT" },
    );

    const paid = await sumMaturityPaidCentsBySettlement(["s-a", "s-b", "s-none"]);

    expect(paid.get("s-a")).toEqual({
      paidOutCents: 1_334, // 12.34 SENT + 1.00 CONFIRMED, per-row rounded
      reconcilingCents: 0, // no unfunded provider marker on any of these
      awaitingPayoutCents: 266, // 0.66 PENDING + 2.00 APPROVED — committed, not paid
      failedCents: 9_900, // reversed, still owed
    });
    expect(paid.get("s-b")).toEqual({
      paidOutCents: 500,
      reconcilingCents: 0,
      awaitingPayoutCents: 0,
      failedCents: 0,
    });
    expect(paid.has("s-none")).toBe(false); // absent, so the caller's ?? default applies
    expect(paid.has("s-z")).toBe(false);
  });

  it("a settlement whose payouts ALL FAILED reports $0 paid AND $0 committed — the zero that must not read as \"nothing owed\"", async () => {
    mockPrisma.__maturityPayments.push(
      { id: "f1", settlementId: "s-f", creatorId: "c1", amount: dec("40.00"), status: "FAILED" },
      { id: "f2", settlementId: "s-f", creatorId: "c2", amount: dec("40.00"), status: "FAILED" },
    );

    const paid = await sumMaturityPaidCentsBySettlement(["s-f"]);

    // Both "money figures" are 0 — which is exactly why the old single number
    // could not distinguish this from a window that never owed anything. Only
    // `failedCents` separates them.
    expect(paid.get("s-f")).toEqual({
      paidOutCents: 0,
      reconcilingCents: 0,
      awaitingPayoutCents: 0,
      failedCents: 8_000,
    });
  });

  it("short-circuits on an empty id list without touching the database", async () => {
    const paid = await sumMaturityPaidCentsBySettlement([]);
    expect(paid.size).toBe(0);
    expect(mockPrisma.payCycleMaturityPayment.findMany).not.toHaveBeenCalled();
  });

  // ── C10: an unfunded SENT row is NOT "paid out" ───────────────────────────
  //
  // Two paths deliberately leave a maturity top-up SENT with NO money proven to
  // have moved: an AMBIGUOUS Wise/PayPal funding outcome (the routes stamp
  // `providerStatus: FUNDING_INDETERMINATE` and return 202 `reconciling: true`)
  // and the emergency stop halting a transfer before funding
  // (`HALTED_BEFORE_FUND`). Nothing read that column on this table, so the
  // markers were inert and the row was reported as paid on `status` alone.
  //
  // Reporting money as paid when it may not have moved is the most dangerous
  // error class in this file, and no downstream surface corrects it.

  it("C10: a SENT row with FUNDING_INDETERMINATE is RECONCILING, never paidOut", async () => {
    mockPrisma.__maturityPayments.push(
      {
        id: "u1",
        settlementId: "s-u",
        creatorId: "c1",
        amount: dec("30.00"),
        status: "SENT",
        transaction: { providerStatus: "FUNDING_INDETERMINATE" },
      },
      // A normal, genuinely-funded send for contrast.
      {
        id: "u2",
        settlementId: "s-u",
        creatorId: "c2",
        amount: dec("10.00"),
        status: "SENT",
        transaction: { providerStatus: "SENT" },
      },
    );

    const paid = await sumMaturityPaidCentsBySettlement(["s-u"]);

    expect(paid.get("s-u")).toEqual({
      paidOutCents: 1_000, // ONLY the funded one
      reconcilingCents: 3_000, // the indeterminate one — outcome unknown
      awaitingPayoutCents: 0,
      failedCents: 0,
    });
  });

  it("C10: HALTED_BEFORE_FUND (emergency stop) is reconciling too, on SENT and CONFIRMED alike", async () => {
    mockPrisma.__maturityPayments.push(
      {
        id: "h1",
        settlementId: "s-h",
        creatorId: "c1",
        amount: dec("20.00"),
        status: "SENT",
        transaction: { providerStatus: "HALTED_BEFORE_FUND" },
      },
      {
        id: "h2",
        settlementId: "s-h",
        creatorId: "c2",
        amount: dec("5.00"),
        status: "CONFIRMED",
        transaction: { providerStatus: "HALTED_BEFORE_FUND" },
      },
    );

    const paid = await sumMaturityPaidCentsBySettlement(["s-h"]);

    expect(paid.get("s-h")).toEqual({
      paidOutCents: 0,
      reconcilingCents: 2_500,
      awaitingPayoutCents: 0,
      failedCents: 0,
    });
  });

  it("C10: a MISSING transaction row, or an unrecognised providerStatus, still counts as paid (fail-open for legacy/normal sends)", async () => {
    // Deliberately narrow: `CREATED` is the escrow lane's TERMINAL success
    // marker, so demoting unknown values would strip "Paid" from genuine
    // payouts. Only the two explicit unfunded markers demote.
    mockPrisma.__maturityPayments.push(
      { id: "n1", settlementId: "s-n", creatorId: "c1", amount: dec("7.00"), status: "SENT" },
      {
        id: "n2",
        settlementId: "s-n",
        creatorId: "c2",
        amount: dec("3.00"),
        status: "SENT",
        transaction: { providerStatus: "CREATED" },
      },
    );

    const paid = await sumMaturityPaidCentsBySettlement(["s-n"]);

    expect(paid.get("s-n")).toEqual({
      paidOutCents: 1_000,
      reconcilingCents: 0,
      awaitingPayoutCents: 0,
      failedCents: 0,
    });
  });

  it("C10: a FAILED row with an unfunded marker stays in failedCents (reversal wins)", async () => {
    mockPrisma.__maturityPayments.push({
      id: "fx",
      settlementId: "s-fx",
      creatorId: "c1",
      amount: dec("15.00"),
      status: "FAILED",
      transaction: { providerStatus: "FUNDING_INDETERMINATE" },
    });

    const paid = await sumMaturityPaidCentsBySettlement(["s-fx"]);

    expect(paid.get("s-fx")).toEqual({
      paidOutCents: 0,
      reconcilingCents: 0,
      awaitingPayoutCents: 0,
      failedCents: 1_500,
    });
  });
});

// ─── MATURITY_SETTLEMENT_HELD auto-resolve (#1419 follow-up) ─────────────────
//
// The raise is pinned above. Nothing ever closed the row, so a brand that
// topped up and retried kept getting the same ERROR every 6 hours.
//
// resolveAlert's OWN primitives (entity scoping, cross-entity isolation, the
// idempotent no-op, never throwing) live in lib/alerts/__tests__/resolve.test.ts.
// What is pinned HERE is the CALL SITE, and above all its GUARD: the resolve
// fires on `!result.held && result.settlement.heldAt === null`, and the second
// half of that conjunction is load-bearing.
describe("settleCycleMaturity — resolving MATURITY_SETTLEMENT_HELD once the hold is over", () => {
  function seedSettlement(overrides: Record<string, unknown> = {}) {
    const row = {
      id: "settle-res-1",
      payCycleId: "pc-mat-1",
      windowEndsAt: new Date("2026-01-22T00:00:00Z"),
      status: "READY",
      settledAt: null,
      entriesJson: null,
      totalDeltaCents: null,
      heldReason: null,
      heldAt: null,
      createdAt: new Date(),
      ...overrides,
    };
    mockPrisma.__maturitySettlements.push(row);
    return row;
  }

  beforeEach(() => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle());
  });

  it("a wave that actually settles resolves EXACTLY this cycle's fingerprint, once", async () => {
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
    expect(result.settlement.heldAt).toBeNull();
    // Exact four-key tuple, not objectContaining: the fingerprint is
    // sha256(source:code:entityType:entityId) and a wrong entityId would clear
    // a DIFFERENT cycle's still-stuck hold.
    expect(mockResolveAlert).toHaveBeenCalledExactlyOnceWith({
      source: "pay-cycle/maturity-settle",
      code: "MATURITY_SETTLEMENT_HELD",
      entityType: "payCycle",
      entityId: "pc-mat-1",
    });
  });

  it("a PARTIAL wave on a still-open window also resolves — the hold really did clear", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: false,
    });
    seedSettlement({
      status: "PARTIAL",
      windowEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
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

    expect(result.settlement.status).toBe("PARTIAL");
    expect(result.settlement.heldAt).toBeNull();
    expect(mockResolveAlert).toHaveBeenCalledExactlyOnceWith({
      source: "pay-cycle/maturity-settle",
      code: "MATURITY_SETTLEMENT_HELD",
      entityType: "payCycle",
      entityId: "pc-mat-1",
    });
  });

  it("a HELD settle does NOT resolve — the money is still stuck", async () => {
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
    expect(result.held).not.toBeNull();
    expect(mockResolveAlert).not.toHaveBeenCalled();
  });

  it("the zero-delta NO-OP on a still-HELD settlement does NOT resolve (the heldAt half of the guard)", async () => {
    // THE branch this guard exists for. `owedCents === 0 && !isFinal` returns
    // `held: null` WITHOUT writing anything — the settlement is handed back
    // exactly as it was read, still HELD, still carrying its heldAt. So
    // `!result.held` ALONE is true here, and on its own it would clear an alert
    // about money that is still stuck. Only `heldAt === null` stops it.
    //
    // Vacuity note: deleting the `&& result.settlement.heldAt === null` half of
    // the guard in lib/pay-cycle-service.ts must fail THIS test and no other.
    const settlement = seedSettlement({
      status: "HELD",
      heldReason: "INSUFFICIENT",
      heldAt: new Date("2026-01-15T00:00:00Z"),
      windowEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("25.00") },
    ]);
    // Nothing crossed a tier since the last wave — current equals persisted.
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      scheduledPostFixture("creator-1", 500),
    ]);

    const result = await settleCycleMaturity("pc-mat-1");

    // Precondition: this really is the no-op early return, not a settle.
    expect(result.held).toBeNull();
    expect(result.payments).toEqual([]);
    expect(mockPrisma.payCycleMaturitySettlement.update).not.toHaveBeenCalled();
    expect(settlement.status).toBe("HELD");
    expect(result.settlement.heldAt).toBeInstanceOf(Date);

    expect(mockResolveAlert).not.toHaveBeenCalled();
  });

  it("a resolveAlert that REJECTS never fails a settle that already paid", async () => {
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
    mockResolveAlert.mockRejectedValueOnce(new Error("db down"));

    const result = await settleCycleMaturity("pc-mat-1");

    expect(mockResolveAlert).toHaveBeenCalledTimes(1);
    expect(result.settlement.status).toBe("SETTLED");
    expect(result.payments).toHaveLength(1);
  });
});
