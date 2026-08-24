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

// computePayoutDestinationDigest (H13) needs a real (dummy-is-fine)
// ENCRYPTION_KEY whenever a test seeds real CreatorPayoutInfo details.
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
  const escrowReservations: Array<Record<string, unknown>> = [];
  const escrowReservationReleaseEvents: Array<Record<string, unknown>> = [];

  const mp: any = {
    user: {
      findUnique: vi.fn(async () => ({
        brandPayoutMethod: "STRIPE_CONNECT",
        escrowEnabled: false,
      })),
    },
    paymentIntegration: { findFirst: vi.fn(async () => null) },
    payCycle: { findUnique: vi.fn(), update: vi.fn() },
    // Pay stack 3: closePayCycle reads the campaign's cyclePayoutMode/
    // maturityWindowDays override under the boundary lock. null/null here
    // inherits the site default (CYCLE_ONLY, mocked above) — every existing
    // test in this file stays byte-identical (no settlement row created).
    campaign: {
      findUnique: vi.fn(async () => ({ cyclePayoutMode: null, maturityWindowDays: null })),
    },
    // Round 2 (C2): read unconditionally by the era-mutual-exclusion check —
    // default null (no legacy funding on this cycle) so every pre-existing
    // (round-1) test's escrow branch is unaffected.
    payCycleFunding: { findUnique: vi.fn(async () => null) },
    payCycleEntry: {
      findMany: vi.fn(),
      upsert: vi.fn(async () => ({})),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      aggregate: vi.fn(async () => ({ _sum: { totalPay: dec(0) } })),
    },
    scheduledPost: { findMany: vi.fn(async () => []) },
    platformPost: { findMany: vi.fn(async () => []) },
    creatorPayoutInfo: {
      findUnique: vi.fn(async () => null),
      // Round 2 (H13): read by computePayoutDestinationDigest for
      // Wise/PayPal-lane creators.
      findMany: vi.fn(async () => []),
    },
    // Round 2 (H13): Connect-lane destination lookup.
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
          // Round 2 (U1 M1): `status` joins `version` in the CAS predicate.
          if (where.status && acct.status !== where.status) return { count: 0 };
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
      findUniqueOrThrow: vi.fn(async (args: { where: { id?: string; payCycleId?: string } }) => {
        const row =
          (args.where.id && escrowReservations.find((r) => r.id === args.where.id)) ||
          (args.where.payCycleId &&
            escrowReservations.find((r) => r.payCycleId === args.where.payCycleId));
        if (!row) throw new Error("fake escrowReservation.findUniqueOrThrow: not found");
        return row;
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
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string; status?: string; consumedCents?: number; releasedCents?: number };
          data: Record<string, unknown>;
        }) => {
          const row = escrowReservations.find((r) => r.id === where.id);
          if (!row) return { count: 0 };
          if (where.status && row.status !== where.status) return { count: 0 };
          // Round 2 (U1 M1): exact-value guard on the running totals too.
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
    // Round 2 (U1 M2): release's own idempotency ledger (no ledger line to
    // dedupe against otherwise).
    escrowReservationReleaseEvent: {
      findUnique: vi.fn(
        async ({ where }: { where: { idempotencyKey?: string } }) =>
          escrowReservationReleaseEvents.find(
            (e) => e.idempotencyKey === where.idempotencyKey,
          ) ?? null,
      ),
      create: vi.fn(
        async ({
          data,
        }: {
          data: { reservationId: string; idempotencyKey: string; amountCents: number };
        }) => {
          if (
            escrowReservationReleaseEvents.some(
              (e) => e.idempotencyKey === data.idempotencyKey,
            )
          ) {
            throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
              code: "P2002",
              clientVersion: "test",
            });
          }
          const row = { createdAt: new Date(), ...data };
          escrowReservationReleaseEvents.push(row);
          return row;
        },
      ),
    },
    $executeRaw: vi.fn(async () => 0),
  };
  mp.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(mp));
  mp.__escrowAccounts = escrowAccounts;
  mp.__escrowReservations = escrowReservations;
  mp.__escrowReservationReleaseEvents = escrowReservationReleaseEvents;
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

// LEGACY (non-Connect, non-Wise-ready) route throughout — the escrow gate
// fires BEFORE rail resolution, so the specific downstream rail is
// irrelevant to these tests; keep it off to minimise unrelated mock surface.
vi.mock("@/lib/site-settings", () => ({
  getStripeConnectEnabled: vi.fn(async () => false),
  getWisePayoutsEnabled: vi.fn(async () => false),
  getPayoutLaunchAllowlist: vi.fn(async () => []),
  getSiteSettings: vi.fn(async () => ({ cyclePayoutMode: "CYCLE_ONLY", maturityWindowDays: 14 })),
  invalidateSettingsCache: vi.fn(),
}));

import { closePayCycle } from "@/lib/pay-cycle-service";
import { computePayoutDestinationDigest } from "@/lib/escrow/cycle-close";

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
  mockPrisma.__escrowReservationReleaseEvents.length = 0;
  mockPrisma.payCycle.update.mockResolvedValue({ id: "pc-escrow-1", entries: [] });
  // vi.clearAllMocks() clears call history but NOT a prior test's
  // .mockResolvedValue() override (that's mockReset(), not mockClear()) —
  // explicitly reset every override-prone default here so no test's setup
  // can leak into a LATER test via file order.
  mockPrisma.payCycleFunding.findUnique.mockResolvedValue(null);
  mockPrisma.creatorPayoutInfo.findMany.mockResolvedValue([]);
  mockPrisma.connectedPayoutAccount.findMany.mockResolvedValue([]);
  // The call site is `await resolveAlert({...}).catch(...)`, so the spy has to
  // return a PROMISE — a bare vi.fn() returns undefined and the `.catch` blows
  // up inside production code. Re-armed every test because the rejecting-path
  // test below consumes a mockRejectedValueOnce.
  mockResolveAlert.mockResolvedValue(1);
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
        // ERROR, not WARN: a HELD cycle is stuck money with no self-healing
        // path, and WARN alerts are excluded from the health digest email.
        severity: "ERROR",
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
        severity: "ERROR",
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

describe("closePayCycle — round 2, C2 (CRITICAL): era mutual exclusion", () => {
  it("Guard A — a cycle with an existing PayCycleFunding row skips the escrow branch entirely, even though escrowEnabled is true", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: true,
    });
    // This cycle already went through the LEGACY Connect funding flow.
    mockPrisma.payCycleFunding.findUnique.mockResolvedValue({
      id: "funding-1",
      achFeeCents: 40,
    });
    seedAccount({ availableCents: 10_000 });
    setupClose([{ creatorId: "creator-1", totalPay: dec("42.50") }]);

    await closePayCycle("pc-escrow-1");

    // No escrow reservation was ever attempted — the cycle stays on its
    // legacy-funded era, exactly like a non-escrow brand.
    expect(mockPrisma.escrowReservation.create).not.toHaveBeenCalled();
    expect(mockPrisma.escrowAccount.updateMany).not.toHaveBeenCalled();
    // The account balance is untouched.
    expect(mockPrisma.__escrowAccounts[0].availableCents).toBe(10_000);
    // Normal Payment materialisation still proceeds (this cycle closes on
    // the legacy path exactly as it would have pre-escrow).
    expect(mockPrisma.payment.create).toHaveBeenCalledTimes(1);
    const closedUpdate = mockPrisma.payCycle.update.mock.calls.find(
      (c: any[]) => c[0].data?.status === "CLOSED",
    );
    expect(closedUpdate).toBeDefined();
  });

  it("Guard B — an OPEN reservation with escrowEnabled now OFF refuses the legacy close path (EscrowEraMismatchError)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: false,
    });
    mockPrisma.__escrowReservations.push({
      id: "resv-1",
      escrowAccountId: "acct-1",
      brandId: "brand-escrow-1",
      payCycleId: "pc-escrow-1",
      amountCents: 4250,
      status: "OPEN",
      consumedCents: 0,
      releasedCents: 0,
    });
    setupClose([{ creatorId: "creator-1", totalPay: dec("42.50") }]);

    const { EscrowEraMismatchError } = await import("@/lib/escrow/cycle-close");
    await expect(closePayCycle("pc-escrow-1")).rejects.toThrow(EscrowEraMismatchError);

    // Zero side effects — the throw rolls the whole tx back.
    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
    expect(
      mockPrisma.payCycle.update.mock.calls.some((c: any[]) => c[0].data?.status),
    ).toBe(false);
  });

  it("Guard B does NOT fire for a RELEASED reservation (the era commitment was explicitly reversed) — legacy close proceeds", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: false,
    });
    mockPrisma.__escrowReservations.push({
      id: "resv-1",
      escrowAccountId: "acct-1",
      brandId: "brand-escrow-1",
      payCycleId: "pc-escrow-1",
      amountCents: 4250,
      status: "RELEASED",
      consumedCents: 0,
      releasedCents: 4250,
    });
    setupClose([{ creatorId: "creator-1", totalPay: dec("42.50") }]);

    await closePayCycle("pc-escrow-1");

    expect(mockPrisma.payment.create).toHaveBeenCalledTimes(1);
    const closedUpdate = mockPrisma.payCycle.update.mock.calls.find(
      (c: any[]) => c[0].data?.status === "CLOSED",
    );
    expect(closedUpdate).toBeDefined();
  });

  it("an escrow-reserved close forced onto a normally-auto-dispatching route (CONNECT) still writes ZERO PayoutDispatch rows", async () => {
    // Non-escrow CONNECT/WISE_BATCH closes writing exactly one PayoutDispatch
    // row is already covered by pay-cycle-service-dispatch-outbox.test.ts —
    // this test isolates the escrow-specific SUPPRESSION on top of that
    // already-proven baseline: force a route that would otherwise dispatch,
    // on an escrow-active cycle, and confirm nothing fires.
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: true,
    });
    seedAccount({ availableCents: 10_000 });
    // computeFundingPlan (invoked because forcedRoute="CONNECT" makes the
    // Connect lane "active") reads payCycle.entries directly when a
    // forcedRoute is set (no entriesOverride) — include it on the mocked row.
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle({ entries: [{ creatorId: "creator-1", totalPay: dec("42.50") }] }),
    );
    mockPrisma.payCycleEntry.findMany.mockResolvedValue([
      { creatorId: "creator-1", totalPay: dec("42.50") },
    ]);

    const result = await closePayCycle("pc-escrow-1", { route: "CONNECT" });

    expect(mockPrisma.payoutDispatch.create).not.toHaveBeenCalled();
    expect(result.dispatchPending).toBe(false);
    const closedUpdate = mockPrisma.payCycle.update.mock.calls.find(
      (c: any[]) => c[0].data?.status === "CLOSED",
    );
    expect(closedUpdate).toBeDefined();
  });
});

describe("closePayCycle — round 2, H13: frozen payout-destination digest", () => {
  beforeEach(() => {
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: true,
    });
  });

  it("persists a non-null escrowDestinationDigest on a successful (PROCEED) escrow close", async () => {
    seedAccount({ availableCents: 10_000 });
    setupClose([{ creatorId: "creator-1", totalPay: dec("42.50") }]);

    await closePayCycle("pc-escrow-1");

    const closedUpdate = mockPrisma.payCycle.update.mock.calls.find(
      (c: any[]) => c[0].data?.status === "CLOSED",
    );
    expect(closedUpdate?.[0].data.escrowDestinationDigest).toEqual(
      expect.any(String),
    );
  });

  // ── C9: close and disburse must agree on what "Connect lane" means ────────
  //
  // The digest is a verify-by-recompute freeze: close stamps it, and
  // `disburseEscrowCycle` recomputes it from current state and refuses to pay
  // on a mismatch. Close used to source the Connect lane from
  // `partitionCreatorsByRail` — membership only (rail override + auto-payout
  // toggle), which never reads ConnectedPayoutAccount — while disburse sourced
  // it from `resolveConnectLaneCreatorIds` (CreatorPayoutInfo WISE/PAYPAL with
  // a usable email wins, else a READY ConnectedPayoutAccount).
  //
  // For a Connect-onboarded creator with NO rail override the two disagree, the
  // digest lines differ (`C:CONNECT:sha256(...)` vs `C:NONE:NONE`), the hashes
  // can never match, and every disburse tick skips the WHOLE cycle with
  // DESTINATION_DRIFT. Deterministic ⇒ permanent.

  it("C9: the frozen digest matches the one disburse will RECOMPUTE for a READY-Connect creator with no rail override", async () => {
    seedAccount({ availableCents: 10_000 });
    setupClose([{ creatorId: "creator-1", totalPay: dec("42.50") }]);
    // No BrandMembership rail override (brandMembership.findMany → []), so
    // partitionCreatorsByRail puts creator-1 in `unset` and its `connect` lane
    // is EMPTY. The creator nonetheless has a READY Connect account.
    mockPrisma.creatorPayoutInfo.findMany.mockResolvedValue([]);
    mockPrisma.connectedPayoutAccount.findMany.mockImplementation(
      async (args: any) =>
        args?.where?.status && args.where.status !== "READY"
          ? []
          : [{ userId: "creator-1", stripeAccountId: "acct_c1", status: "READY" }],
    );

    await closePayCycle("pc-escrow-1");

    const closedUpdate = mockPrisma.payCycle.update.mock.calls.find(
      (c: any[]) => c[0].data?.status === "CLOSED",
    );
    const frozen = closedUpdate?.[0].data.escrowDestinationDigest as string;
    expect(frozen).toEqual(expect.any(String));

    // What disburse recomputes: the escrow ROUTER's lane definition.
    const disburseTx = {
      connectedPayoutAccount: {
        findMany: async () => [{ userId: "creator-1", stripeAccountId: "acct_c1" }],
      },
      creatorPayoutInfo: { findMany: async () => [] },
    } as any;
    const recomputed = await computePayoutDestinationDigest(disburseTx, {
      brandId: "brand-escrow-1",
      creatorIds: ["creator-1"],
      connectLaneCreatorIds: new Set(["creator-1"]),
    });
    expect(frozen).toBe(recomputed);

    // …and it is NOT the digest the old membership-only lane produced. Without
    // this line the assertion above could pass on a digest that ignores the
    // lane entirely.
    const oldMembershipLaneDigest = await computePayoutDestinationDigest(
      disburseTx,
      {
        brandId: "brand-escrow-1",
        creatorIds: ["creator-1"],
        connectLaneCreatorIds: new Set(), // partitionCreatorsByRail's answer
      },
    );
    expect(frozen).not.toBe(oldMembershipLaneDigest);
  });

  it("does NOT set escrowDestinationDigest for a legacy (non-escrow) close", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: false,
    });
    setupClose([{ creatorId: "creator-1", totalPay: dec("42.50") }]);

    await closePayCycle("pc-escrow-1");

    const closedUpdate = mockPrisma.payCycle.update.mock.calls.find(
      (c: any[]) => c[0].data?.status === "CLOSED",
    );
    expect(closedUpdate?.[0].data.escrowDestinationDigest).toBeUndefined();
  });
});

describe("cancelHeldPayCycle — round 2, M13/M20/L3", () => {
  it("releases an OPEN reservation and moves the cycle to CANCELLED", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle({ status: "HELD" }),
    );
    seedAccount({ availableCents: 5750, reservedCents: 4250 });
    mockPrisma.__escrowReservations.push({
      id: "resv-1",
      escrowAccountId: "acct-1",
      brandId: "brand-escrow-1",
      payCycleId: "pc-escrow-1",
      amountCents: 4250,
      status: "OPEN",
      consumedCents: 0,
      releasedCents: 0,
    });
    mockPrisma.payCycle.update.mockResolvedValue({
      id: "pc-escrow-1",
      status: "CANCELLED",
    });

    const { cancelHeldPayCycle } = await import("@/lib/pay-cycle-service");
    const result = await cancelHeldPayCycle("pc-escrow-1");

    expect(result.status).toBe("CANCELLED");
    const account = mockPrisma.__escrowAccounts[0];
    expect(account.availableCents).toBe(10_000);
    expect(account.reservedCents).toBe(0);
    expect(mockPrisma.__escrowReservations[0].status).toBe("RELEASED");
    const cancelUpdate = mockPrisma.payCycle.update.mock.calls.find(
      (c: any[]) => c[0].data?.status === "CANCELLED",
    );
    expect(cancelUpdate).toBeDefined();
  });

  it("is a safe no-op release when the HELD cycle has no reservation at all (the common case)", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle({ status: "HELD" }),
    );
    mockPrisma.payCycle.update.mockResolvedValue({
      id: "pc-escrow-1",
      status: "CANCELLED",
    });

    const { cancelHeldPayCycle } = await import("@/lib/pay-cycle-service");
    const result = await cancelHeldPayCycle("pc-escrow-1");

    expect(result.status).toBe("CANCELLED");
  });

  it("refuses (PayCycleNotHeldError) to cancel a cycle that is not HELD", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle({ status: "OPEN" }),
    );

    const { cancelHeldPayCycle, PayCycleNotHeldError } = await import(
      "@/lib/pay-cycle-service"
    );
    await expect(cancelHeldPayCycle("pc-escrow-1")).rejects.toThrow(
      PayCycleNotHeldError,
    );
    expect(mockPrisma.payCycle.update).not.toHaveBeenCalled();
  });
});

// ─── ESCROW_CYCLE_HELD auto-resolve (#1419 follow-up) ────────────────────────
//
// The raise is pinned above. Without a matching resolve the row stays OPEN
// forever, so a brand that topped up and retried successfully kept getting the
// same CRITICAL every 6 hours until an owner cleared it by hand.
//
// resolveAlert's OWN primitives (entity scoping, cross-entity isolation, the
// idempotent no-op, never throwing) are covered in
// lib/alerts/__tests__/resolve.test.ts. What is pinned HERE is the CALL SITE:
// which evidence clears the row, and which fingerprint it clears.
describe("closePayCycle — resolving ESCROW_CYCLE_HELD once the hold is over", () => {
  beforeEach(() => {
    mockPrisma.user.findUnique.mockResolvedValue({
      brandPayoutMethod: "STRIPE_CONNECT",
      escrowEnabled: true,
    });
  });

  it("a funded close resolves EXACTLY this cycle's fingerprint, once", async () => {
    seedAccount({ availableCents: 10_000 });
    setupClose([{ creatorId: "creator-1", totalPay: dec("42.50") }]);

    await closePayCycle("pc-escrow-1");

    // The entityId is the whole point. A global source:code resolve would
    // silently clear a DIFFERENT brand's still-stuck cycle, so assert the
    // exact four-key tuple rather than objectContaining — the fingerprint is
    // sha256(source:code:entityType:entityId) and every part of it matters.
    expect(mockResolveAlert).toHaveBeenCalledExactlyOnceWith({
      source: "escrow/cycle-close",
      code: "ESCROW_CYCLE_HELD",
      entityType: "payCycle",
      entityId: "pc-escrow-1",
    });
  });

  it("a close on a DIFFERENT cycle id resolves that id, never the first one", async () => {
    seedAccount({ availableCents: 10_000 });
    mockPrisma.payCycle.update.mockResolvedValue({ id: "pc-escrow-2", entries: [] });
    setupClose([{ creatorId: "creator-1", totalPay: dec("42.50") }], {
      id: "pc-escrow-2",
    });

    await closePayCycle("pc-escrow-2");

    expect(mockResolveAlert).toHaveBeenCalledExactlyOnceWith({
      source: "escrow/cycle-close",
      code: "ESCROW_CYCLE_HELD",
      entityType: "payCycle",
      entityId: "pc-escrow-2",
    });
  });

  it("a HELD close does NOT resolve — the money is still stuck", async () => {
    // No account seeded at all: NO_ACCOUNT hold, which is exactly the state the
    // alert describes. Clearing it here would report stuck money as cleared.
    setupClose([{ creatorId: "creator-1", totalPay: dec("100.00") }]);

    await closePayCycle("pc-escrow-1");

    expect(
      mockPrisma.payCycle.update.mock.calls.some(
        (c: any[]) => c[0].data?.status === "HELD",
      ),
    ).toBe(true);
    expect(mockResolveAlert).not.toHaveBeenCalled();
  });

  it("a resolveAlert that REJECTS never fails a close that already moved money", async () => {
    seedAccount({ availableCents: 10_000 });
    setupClose([{ creatorId: "creator-1", totalPay: dec("42.50") }]);
    mockResolveAlert.mockRejectedValueOnce(new Error("db down"));

    const result = await closePayCycle("pc-escrow-1");

    expect(mockResolveAlert).toHaveBeenCalledTimes(1);
    // The reservation and the CLOSED flip both stand.
    expect(result.dispatchPending).toBe(false);
    expect(
      mockPrisma.payCycle.update.mock.calls.some(
        (c: any[]) => c[0].data?.status === "CLOSED",
      ),
    ).toBe(true);
    expect(mockPrisma.__escrowReservations).toHaveLength(1);
  });
});
