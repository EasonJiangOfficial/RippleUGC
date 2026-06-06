/**
 * Edge-case + adversarial money tests for lib/pay-cycle-service.ts focused on
 * the two areas the existing suites do NOT cover with the REAL function:
 *
 *   1. closePayCycle — the Payment materialisation path: status guard,
 *      `totalPay.lte(0)` skip, CreatorPayoutInfo method fallback, idempotent
 *      re-close (update-not-duplicate), Decimal amount reconciliation, and the
 *      P2002 concurrent-insert race recovery.
 *   2. calculatePayCycleEntries — Decimal precision / rounding on fractional
 *      rates, Decimal override accumulation, stale-entry deleteMany targeting,
 *      and a null aggregate sum collapsing to 0.
 *
 * Prisma is fully mocked (no DB). Money values are asserted as Prisma.Decimal.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  payCycle: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  payCycleEntry: {
    findMany: vi.fn(),
    upsert: vi.fn(),
    deleteMany: vi.fn(),
    aggregate: vi.fn(),
  },
  scheduledPost: {
    findMany: vi.fn(),
  },
  platformPost: {
    findMany: vi.fn(),
  },
  creatorPayoutInfo: {
    findUnique: vi.fn(),
  },
  payment: {
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { closePayCycle, calculatePayCycleEntries } from "@/lib/pay-cycle-service";
import { Prisma } from "@prisma/client";

function dec(value: number | string): Prisma.Decimal {
  return new Prisma.Decimal(value);
}

function money(value: unknown): number {
  if (value instanceof Prisma.Decimal) return value.toNumber();
  if (typeof value === "number") return value;
  throw new Error(`Expected Decimal or number, got ${typeof value}`);
}

function makeCampaign(overrides: Record<string, unknown> = {}) {
  return {
    paymentPerVideo: 25,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: null,
    ...overrides,
  };
}

function makePayCycle(campaign: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  return {
    id: "pc-1",
    campaignId: "camp-1",
    brandId: "brand-1",
    status: "OPEN",
    periodStart: new Date("2026-01-01T00:00:00Z"),
    periodEnd: new Date("2026-01-08T00:00:00Z"),
    campaign,
    ...overrides,
  };
}

let _seq = 0;
function makePost(userId: string, viewCounts: (number | null)[]) {
  _seq += 1;
  return {
    id: `sp-${_seq}`,
    userId,
    targets: viewCounts.map((v) => ({
      viewCount: v,
      platformPostId: null,
      connectedAccountId: "acct-1",
    })),
  };
}

// ── calculatePayCycleEntries — Decimal / rounding edge cases ─────────────────

describe("calculatePayCycleEntries — Decimal precision & accumulation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const upserted = new Map<string, Prisma.Decimal>();
    mockPrisma.payCycleEntry.upsert.mockImplementation(
      async (args: { create?: { creatorId?: string; totalPay?: unknown } }) => {
        const c = args.create;
        if (c?.creatorId !== undefined) {
          upserted.set(c.creatorId, new Prisma.Decimal(money(c.totalPay ?? 0)));
        }
        return {};
      },
    );
    mockPrisma.payCycleEntry.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.payCycleEntry.aggregate.mockImplementation(async () => {
      let sum = new Prisma.Decimal(0);
      for (const v of upserted.values()) sum = sum.plus(v);
      return { _sum: { totalPay: sum } };
    });
    mockPrisma.payCycle.update.mockResolvedValue({});
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
  });

  it("fractional per-video rate ($33.33 x 3) accumulates EXACTLY in Decimal (no float drift)", async () => {
    // 33.33 * 3 = 99.99 — plain-float `0.3333*3` style math drifts; Decimal is exact.
    const campaign = makeCampaign({ paymentPerVideo: dec("33.33") });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      makePost("creator-1", [10]),
      makePost("creator-1", [10]),
      makePost("creator-1", [10]),
    ]);

    await calculatePayCycleEntries("pc-1");

    const call = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    expect(call.create.basePay).toBeInstanceOf(Prisma.Decimal);
    expect((call.create.basePay as Prisma.Decimal).toFixed(2)).toBe("99.99");
    expect((call.create.totalPay as Prisma.Decimal).toFixed(2)).toBe("99.99");
  });

  it("0.1 + 0.2 style rate sums to clean cents (Decimal, not 0.30000000000000004)", async () => {
    const campaign = makeCampaign({ paymentPerVideo: dec("0.1") });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      makePost("creator-1", [1]),
      makePost("creator-1", [1]),
      makePost("creator-1", [1]),
    ]);

    await calculatePayCycleEntries("pc-1");

    const call = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    expect((call.create.totalPay as Prisma.Decimal).toString()).toBe("0.3");
  });

  it("manual override is summed in Decimal and added to base pay exactly", async () => {
    // One override video ($12.34) + one base-pay video ($25) → 37.34, exact.
    const campaign = makeCampaign({ paymentPerVideo: 25 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      {
        id: "sp-ovr",
        userId: "creator-1",
        targets: [{ viewCount: 100, platformPostId: "ovr-0", connectedAccountId: "acct-1" }],
      },
      {
        id: "sp-base",
        userId: "creator-1",
        targets: [{ viewCount: 100, platformPostId: "base-0", connectedAccountId: "acct-1" }],
      },
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        connectedAccountId: "acct-1",
        platformPostId: "ovr-0",
        viewCount: 100,
        postedAt: new Date("2026-01-02"),
        excludeFromEarnings: false,
        paymentPerVideoSnapshot: 25,
        basePayMinViewsSnapshot: 0,
        viewBonusesSnapshot: null,
        viewBonusModeSnapshot: "REPLACE",
        manualEarningsOverride: dec("12.34"),
      },
      {
        connectedAccountId: "acct-1",
        platformPostId: "base-0",
        viewCount: 100,
        postedAt: new Date("2026-01-03"),
        excludeFromEarnings: false,
        paymentPerVideoSnapshot: 25,
        basePayMinViewsSnapshot: 0,
        viewBonusesSnapshot: null,
        viewBonusModeSnapshot: "REPLACE",
        manualEarningsOverride: null,
      },
    ]);

    await calculatePayCycleEntries("pc-1");

    const call = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    // basePay = base $25 + override $12.34 = 37.34 ; totalPay same (REPLACE base==total here)
    expect((call.create.basePay as Prisma.Decimal).toFixed(2)).toBe("37.34");
    expect((call.create.totalPay as Prisma.Decimal).toFixed(2)).toBe("37.34");
  });

  it("a $0 manual override IS honored (override !== null) — base pay is bypassed → $0 video", async () => {
    // override of exactly 0 is distinct from null: the video earns $0, NOT base pay.
    const campaign = makeCampaign({ paymentPerVideo: 50 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      {
        id: "sp-zero",
        userId: "creator-1",
        targets: [{ viewCount: 999, platformPostId: "z-0", connectedAccountId: "acct-1" }],
      },
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        connectedAccountId: "acct-1",
        platformPostId: "z-0",
        viewCount: 999,
        postedAt: new Date("2026-01-02"),
        excludeFromEarnings: false,
        paymentPerVideoSnapshot: 50,
        basePayMinViewsSnapshot: 0,
        viewBonusesSnapshot: null,
        viewBonusModeSnapshot: "REPLACE",
        manualEarningsOverride: dec("0"),
      },
    ]);

    await calculatePayCycleEntries("pc-1");

    const call = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    // Video counted, but pay is the $0 override — NOT the $50 base.
    expect(call.create.videoCount).toBe(1);
    expect(money(call.create.totalPay)).toBe(0);
    expect(money(call.create.basePay)).toBe(0);
  });

  it("deleteMany targets stale creators via notIn(activeCreatorIds); active set passed through", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 10 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      makePost("creator-A", [5]),
      makePost("creator-B", [5]),
    ]);

    await calculatePayCycleEntries("pc-1");

    expect(mockPrisma.payCycleEntry.deleteMany).toHaveBeenCalledTimes(1);
    const delArg = mockPrisma.payCycleEntry.deleteMany.mock.calls[0][0];
    expect(delArg.where.payCycleId).toBe("pc-1");
    const notIn = (delArg.where.creatorId as { notIn: string[] }).notIn;
    expect(notIn).toEqual(expect.arrayContaining(["creator-A", "creator-B"]));
    expect(notIn).toHaveLength(2);
  });

  it("with ZERO active creators, deleteMany uses the __none__ sentinel (deletes ALL cycle entries)", async () => {
    // No posts → no creator groups → the stale-row delete must scope to a
    // sentinel so `notIn: []` doesn't become a no-op that leaves orphan rows.
    const campaign = makeCampaign();
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.scheduledPost.findMany.mockResolvedValue([]);

    await calculatePayCycleEntries("pc-1");

    const delArg = mockPrisma.payCycleEntry.deleteMany.mock.calls[0][0];
    expect((delArg.where.creatorId as { notIn: string[] }).notIn).toEqual(["__none__"]);
  });

  it("null aggregate _sum.totalPay collapses to 0 on the brand-facing payCycle.totalAmount", async () => {
    const campaign = makeCampaign();
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
    // Simulate Postgres SUM over an empty set returning NULL.
    mockPrisma.payCycleEntry.aggregate.mockResolvedValue({ _sum: { totalPay: null } });

    await calculatePayCycleEntries("pc-1");

    const updateArg = mockPrisma.payCycle.update.mock.calls[0][0];
    expect(updateArg.data.totalAmount).toBe(0);
  });

  it("totalAmount is recomputed from the PERSISTED aggregate, not the in-memory loop", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 10 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.scheduledPost.findMany.mockResolvedValue([makePost("creator-1", [5])]);
    // Force the aggregate to a sentinel value the in-memory loop could never
    // produce, proving totalAmount sources the persisted aggregate.
    mockPrisma.payCycleEntry.aggregate.mockResolvedValue({
      _sum: { totalPay: dec("777.77") },
    });

    await calculatePayCycleEntries("pc-1");

    const updateArg = mockPrisma.payCycle.update.mock.calls[0][0];
    expect(money(updateArg.data.totalAmount)).toBe(777.77);
  });
});

// ── closePayCycle — Payment materialisation & idempotency ────────────────────

describe("closePayCycle — Payment materialisation, idempotency & races", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // calculatePayCycleEntries runs inside closePayCycle — stub its dependencies
    // so it completes as a no-op (no scheduled posts).
    mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockPrisma.payCycleEntry.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.payCycleEntry.upsert.mockResolvedValue({});
    mockPrisma.payCycleEntry.aggregate.mockResolvedValue({ _sum: { totalPay: dec(0) } });
    mockPrisma.payCycle.update.mockResolvedValue({ id: "pc-1", entries: [] });
    mockPrisma.payment.findFirst.mockResolvedValue(null);
    mockPrisma.payment.create.mockResolvedValue({});
    mockPrisma.payment.update.mockResolvedValue({});
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(null);
  });

  function setupClose(entries: Array<{ creatorId: string; totalPay: Prisma.Decimal }>) {
    // findUnique is called once at top of closePayCycle AND once inside
    // calculatePayCycleEntries — return the cycle both times.
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle(makeCampaign(), { status: "OPEN" }),
    );
    mockPrisma.payCycleEntry.findMany.mockResolvedValue(entries);
  }

  it("throws when the pay cycle does not exist", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(null);
    await expect(closePayCycle("missing")).rejects.toThrow("Pay cycle not found");
  });

  it("throws when the cycle is not OPEN (already CLOSED) — no double payout", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle(makeCampaign(), { status: "CLOSED" }),
    );
    await expect(closePayCycle("pc-1")).rejects.toThrow("Pay cycle is not open");
    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
  });

  it("skips $0 entries — no Payment row created (totalPay.lte(0))", async () => {
    setupClose([{ creatorId: "creator-zero", totalPay: dec("0") }]);
    await closePayCycle("pc-1");
    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
  });

  it("skips NEGATIVE entries — a negative totalPay never produces a Payment", async () => {
    // Defensive: a negative computed total must never become an outbound payout.
    setupClose([{ creatorId: "creator-neg", totalPay: dec("-5.00") }]);
    await closePayCycle("pc-1");
    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
  });

  it("creates a PENDING Payment for a positive entry with the creator's saved method", async () => {
    setupClose([{ creatorId: "creator-1", totalPay: dec("42.50") }]);
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue({ method: "WISE" });

    await closePayCycle("pc-1");

    expect(mockPrisma.payment.create).toHaveBeenCalledTimes(1);
    const data = mockPrisma.payment.create.mock.calls[0][0].data;
    expect(data.method).toBe("WISE");
    expect(data.status).toBe("PENDING");
    expect(data.currency).toBe("USD");
    expect(money(data.amount)).toBe(42.5);
    expect(data.brandId).toBe("brand-1");
    expect(data.creatorId).toBe("creator-1");
    expect(data.payCycleId).toBe("pc-1");
  });

  it("falls back to PAYPAL when the creator has no saved payout method", async () => {
    setupClose([{ creatorId: "creator-1", totalPay: dec("10.00") }]);
    mockPrisma.creatorPayoutInfo.findUnique.mockResolvedValue(null);

    await closePayCycle("pc-1");

    const data = mockPrisma.payment.create.mock.calls[0][0].data;
    expect(data.method).toBe("PAYPAL");
  });

  it("idempotent re-close: an existing PENDING Payment with the SAME amount is left untouched", async () => {
    setupClose([{ creatorId: "creator-1", totalPay: dec("42.50") }]);
    mockPrisma.payment.findFirst.mockResolvedValue({
      id: "existing-pay",
      amount: dec("42.50"),
    });

    await closePayCycle("pc-1");

    // No duplicate create, no needless update (amount is equal).
    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
  });

  it("re-close reconciles a DRIFTED amount via update (override edited since last close)", async () => {
    setupClose([{ creatorId: "creator-1", totalPay: dec("50.00") }]);
    mockPrisma.payment.findFirst.mockResolvedValue({
      id: "existing-pay",
      amount: dec("42.50"), // stale — total changed since last close
    });

    await closePayCycle("pc-1");

    expect(mockPrisma.payment.create).not.toHaveBeenCalled();
    expect(mockPrisma.payment.update).toHaveBeenCalledTimes(1);
    const upd = mockPrisma.payment.update.mock.calls[0][0];
    expect(upd.where.id).toBe("existing-pay");
    expect(money(upd.data.amount)).toBe(50);
  });

  it("Decimal equality uses value, not reference: 42.50 vs new Decimal(42.5) is NOT an update", async () => {
    setupClose([{ creatorId: "creator-1", totalPay: dec("42.5") }]);
    mockPrisma.payment.findFirst.mockResolvedValue({
      id: "existing-pay",
      amount: dec("42.50"), // value-equal but a different Decimal instance
    });

    await closePayCycle("pc-1");

    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
  });

  it("P2002 on concurrent create is recovered: re-reads the winner and reconciles amount if drifted", async () => {
    setupClose([{ creatorId: "creator-1", totalPay: dec("99.00") }]);
    // No existing PENDING/APPROVED at first check.
    mockPrisma.payment.findFirst
      .mockResolvedValueOnce(null) // existing-check before create
      .mockResolvedValueOnce({
        // the row another writer inserted, with a stale amount
        id: "dup-pay",
        amount: dec("80.00"),
        status: "PENDING",
      });
    const p2002 = new Prisma.PrismaClientKnownRequestError("dup", {
      code: "P2002",
      clientVersion: "x",
    });
    mockPrisma.payment.create.mockRejectedValue(p2002);

    await closePayCycle("pc-1");

    // The race is a no-op for money: it reconciles the winner's amount, not a 2nd row.
    expect(mockPrisma.payment.update).toHaveBeenCalledTimes(1);
    const upd = mockPrisma.payment.update.mock.calls[0][0];
    expect(upd.where.id).toBe("dup-pay");
    expect(money(upd.data.amount)).toBe(99);
  });

  it("P2002 race where the winner amount already matches → no update (pure no-op)", async () => {
    setupClose([{ creatorId: "creator-1", totalPay: dec("99.00") }]);
    mockPrisma.payment.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "dup-pay", amount: dec("99.00"), status: "PENDING" });
    const p2002 = new Prisma.PrismaClientKnownRequestError("dup", {
      code: "P2002",
      clientVersion: "x",
    });
    mockPrisma.payment.create.mockRejectedValue(p2002);

    await closePayCycle("pc-1");

    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
  });

  it("P2002 race where the winner is already CONFIRMED → does NOT downgrade its amount", async () => {
    // A confirmed payout must never be retro-edited by a losing concurrent close.
    setupClose([{ creatorId: "creator-1", totalPay: dec("120.00") }]);
    mockPrisma.payment.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "dup-pay", amount: dec("99.00"), status: "CONFIRMED" });
    const p2002 = new Prisma.PrismaClientKnownRequestError("dup", {
      code: "P2002",
      clientVersion: "x",
    });
    mockPrisma.payment.create.mockRejectedValue(p2002);

    await closePayCycle("pc-1");

    expect(mockPrisma.payment.update).not.toHaveBeenCalled();
  });

  it("a non-P2002 create error is rethrown (not silently swallowed)", async () => {
    setupClose([{ creatorId: "creator-1", totalPay: dec("10.00") }]);
    const other = new Prisma.PrismaClientKnownRequestError("boom", {
      code: "P2010",
      clientVersion: "x",
    });
    mockPrisma.payment.create.mockRejectedValue(other);

    await expect(closePayCycle("pc-1")).rejects.toBe(other);
  });

  it("marks the cycle CLOSED with a closedAt timestamp after materialising payments", async () => {
    setupClose([{ creatorId: "creator-1", totalPay: dec("10.00") }]);

    await closePayCycle("pc-1");

    const updateCall = mockPrisma.payCycle.update.mock.calls.find(
      (c: Array<{ data?: { status?: string } }>) => c[0]?.data?.status === "CLOSED",
    );
    expect(updateCall).toBeDefined();
    expect(updateCall![0].data.closedAt).toBeInstanceOf(Date);
  });

  it("multiple entries each get their own Payment; $0 ones are skipped within the same close", async () => {
    setupClose([
      { creatorId: "creator-pos-1", totalPay: dec("15.00") },
      { creatorId: "creator-zero", totalPay: dec("0") },
      { creatorId: "creator-pos-2", totalPay: dec("7.25") },
    ]);

    await closePayCycle("pc-1");

    expect(mockPrisma.payment.create).toHaveBeenCalledTimes(2);
    const createdCreators = mockPrisma.payment.create.mock.calls.map(
      (c: Array<{ data: { creatorId: string } }>) => c[0].data.creatorId,
    );
    expect(createdCreators).toEqual(
      expect.arrayContaining(["creator-pos-1", "creator-pos-2"]),
    );
    expect(createdCreators).not.toContain("creator-zero");
  });
});
