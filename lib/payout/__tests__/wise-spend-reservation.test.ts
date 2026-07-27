/**
 * Tests for lib/payout/wise-spend-reservation.ts — the durable per-brand Wise SPEND
 * reservation (spec 3.3/§5, G5). prisma + the brand advisory lock are mocked, so these
 * prove the RESERVATION LOGIC: the lock is taken first; the balance is compared against
 * every OTHER active reservation (manual rows included); unknown balance fails closed;
 * the cycle's own reservation is refreshed not double-counted; and commit/release move
 * exactly the intended states. Real cross-process serialization is a live-DB concern
 * (see the CONCERNS in the delivery report).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockAcquireLock = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => undefined));
vi.mock("@/lib/payout/wise-brand-lock", () => ({
  acquireWiseBrandSpendLock: (...a: unknown[]) => mockAcquireLock(...a),
}));

const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(),
  wiseSpendReservation: {
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  acquireBatchSpendReservation,
  acquireManualSpendReservation,
  commitReservation,
  releaseReservation,
} from "@/lib/payout/wise-spend-reservation";

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.$transaction.mockImplementation(
    async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
  );
  mockPrisma.wiseSpendReservation.findMany.mockResolvedValue([]);
  mockPrisma.wiseSpendReservation.create.mockResolvedValue({ id: "new-1" });
  mockPrisma.wiseSpendReservation.update.mockResolvedValue({});
  mockPrisma.wiseSpendReservation.updateMany.mockResolvedValue({ count: 1 });
});

describe("acquireBatchSpendReservation", () => {
  it("takes the per-brand advisory lock FIRST, then creates a PENDING reservation for the WHOLE batch when the balance covers it", async () => {
    const result = await acquireBatchSpendReservation({
      brandId: "brand-1",
      payCycleId: "cycle-1",
      amountCents: 4000,
      availableBalanceCents: 10000,
    });

    expect(mockAcquireLock).toHaveBeenCalledWith(mockPrisma, "brand-1");
    expect(mockPrisma.wiseSpendReservation.create).toHaveBeenCalledWith({
      data: {
        brandId: "brand-1",
        payCycleId: "cycle-1",
        amountCents: BigInt(4000),
        state: "PENDING",
      },
      select: { id: true },
    });
    expect(result).toEqual(
      expect.objectContaining({ ok: true, reservationId: "new-1", reservedByOthersCents: 0 }),
    );
  });

  it("INSUFFICIENT: balance below the batch total → ok:false, reason insufficient, NOTHING created", async () => {
    const result = await acquireBatchSpendReservation({
      brandId: "brand-1",
      payCycleId: "cycle-1",
      amountCents: 4000,
      availableBalanceCents: 3000,
    });

    expect(result).toEqual(
      expect.objectContaining({ ok: false, reason: "insufficient", requiredCents: 4000 }),
    );
    expect(mockPrisma.wiseSpendReservation.create).not.toHaveBeenCalled();
    expect(mockPrisma.wiseSpendReservation.update).not.toHaveBeenCalled();
  });

  it("UNKNOWN balance (null) fails CLOSED: ok:false, reason unknown_balance, NOTHING created", async () => {
    const result = await acquireBatchSpendReservation({
      brandId: "brand-1",
      payCycleId: "cycle-1",
      amountCents: 4000,
      availableBalanceCents: null,
    });

    expect(result).toEqual(
      expect.objectContaining({ ok: false, reason: "unknown_balance", availableCents: null }),
    );
    expect(mockPrisma.wiseSpendReservation.create).not.toHaveBeenCalled();
  });

  it("EXACT boundary: balance == batch total (no others) → reserves (proceeds)", async () => {
    const result = await acquireBatchSpendReservation({
      brandId: "brand-1",
      payCycleId: "cycle-1",
      amountCents: 5000,
      availableBalanceCents: 5000,
    });

    expect(result.ok).toBe(true);
    expect(mockPrisma.wiseSpendReservation.create).toHaveBeenCalled();
  });

  it("subtracts EVERY other active reservation — including a manual Pay-Now row (payCycleId null) — so the batch declines when the ledger already spends the balance", async () => {
    mockPrisma.wiseSpendReservation.findMany.mockResolvedValue([
      { id: "o1", payCycleId: "other-cycle", amountCents: BigInt(8000), state: "COMMITTED" },
      { id: "m1", payCycleId: null, amountCents: BigInt(1000), state: "PENDING" }, // manual Pay-Now
    ]);

    const result = await acquireBatchSpendReservation({
      brandId: "brand-1",
      payCycleId: "cycle-1",
      amountCents: 2000,
      availableBalanceCents: 10000, // 10000 - (8000 + 1000) = 1000 < 2000 → insufficient
    });

    expect(result).toEqual(
      expect.objectContaining({
        ok: false,
        reason: "insufficient",
        reservedByOthersCents: 9000,
      }),
    );
    expect(mockPrisma.wiseSpendReservation.create).not.toHaveBeenCalled();
  });

  it("AGGREGATE OVERFLOW: a batch total exceeding the 32-bit INT range is stored as BigInt and summed exactly against other reservations", async () => {
    // 30,000,000,00 cents ($30M) already reserved elsewhere; this batch wants another
    // 25,000,000,00 cents ($25M). Both exceed 2^31 (2,147,483,647) — the reservation must
    // stay in BigInt/integer-cent space with no precision loss.
    mockPrisma.wiseSpendReservation.findMany.mockResolvedValue([
      { id: "big", payCycleId: "other", amountCents: BigInt(3_000_000_000), state: "COMMITTED" },
    ]);

    const result = await acquireBatchSpendReservation({
      brandId: "brand-1",
      payCycleId: "cycle-1",
      amountCents: 2_500_000_000,
      availableBalanceCents: 6_000_000_000, // 6bn - 3bn = 3bn >= 2.5bn → sufficient
    });

    expect(result).toEqual(
      expect.objectContaining({
        ok: true,
        reservedByOthersCents: 3_000_000_000,
      }),
    );
    // The created reservation stores the whole-batch amount as a BigInt.
    expect(mockPrisma.wiseSpendReservation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ amountCents: BigInt(2_500_000_000) }),
      }),
    );
  });

  it("REFRESH: the cycle's OWN prior reservation is EXCLUDED from the others-sum and UPDATED in place (idempotent re-run, never a second row)", async () => {
    mockPrisma.wiseSpendReservation.findMany.mockResolvedValue([
      { id: "self", payCycleId: "cycle-1", amountCents: BigInt(3000), state: "PENDING" },
    ]);

    const result = await acquireBatchSpendReservation({
      brandId: "brand-1",
      payCycleId: "cycle-1",
      amountCents: 5000,
      availableBalanceCents: 10000, // own reservation excluded → effective 10000 >= 5000
    });

    expect(result).toEqual(
      expect.objectContaining({ ok: true, reservationId: "self", reservedByOthersCents: 0 }),
    );
    expect(mockPrisma.wiseSpendReservation.update).toHaveBeenCalledWith({
      where: { id: "self" },
      data: { amountCents: BigInt(5000), state: "PENDING", releasedAt: null },
    });
    expect(mockPrisma.wiseSpendReservation.create).not.toHaveBeenCalled();
  });
});

describe("acquireManualSpendReservation (G5 manual lane)", () => {
  it("takes the per-brand advisory lock FIRST, then creates a PENDING reservation keyed on paymentId (payCycleId null) when the balance covers it", async () => {
    const result = await acquireManualSpendReservation({
      brandId: "brand-1",
      paymentId: "pay-1",
      amountCents: 15000,
      availableBalanceCents: 50000,
    });

    expect(mockAcquireLock).toHaveBeenCalledWith(mockPrisma, "brand-1");
    expect(mockPrisma.wiseSpendReservation.create).toHaveBeenCalledWith({
      data: {
        brandId: "brand-1",
        paymentId: "pay-1",
        amountCents: BigInt(15000),
        state: "PENDING",
      },
      select: { id: true },
    });
    expect(result).toEqual(
      expect.objectContaining({
        ok: true,
        reservationId: "new-1",
        reservedByOthersCents: 0,
      }),
    );
  });

  it("INSUFFICIENT: balance below the single spend → ok:false, reason insufficient, NOTHING created", async () => {
    const result = await acquireManualSpendReservation({
      brandId: "brand-1",
      paymentId: "pay-1",
      amountCents: 15000,
      availableBalanceCents: 14999,
    });

    expect(result).toEqual(
      expect.objectContaining({
        ok: false,
        reason: "insufficient",
        requiredCents: 15000,
      }),
    );
    expect(mockPrisma.wiseSpendReservation.create).not.toHaveBeenCalled();
    expect(mockPrisma.wiseSpendReservation.update).not.toHaveBeenCalled();
  });

  it("UNKNOWN balance (null) fails CLOSED: ok:false, reason unknown_balance, NOTHING created", async () => {
    const result = await acquireManualSpendReservation({
      brandId: "brand-1",
      paymentId: "pay-1",
      amountCents: 15000,
      availableBalanceCents: null,
    });

    expect(result).toEqual(
      expect.objectContaining({
        ok: false,
        reason: "unknown_balance",
        availableCents: null,
      }),
    );
    expect(mockPrisma.wiseSpendReservation.create).not.toHaveBeenCalled();
  });

  it("subtracts EVERY other active reservation — a batch reservation (payCycleId set) AND another manual row — so the manual send declines when the ledger already spends the balance", async () => {
    mockPrisma.wiseSpendReservation.findMany.mockResolvedValue([
      { id: "b1", payCycleId: "cycle-9", paymentId: null, amountCents: BigInt(8000), state: "COMMITTED" },
      { id: "m2", payCycleId: null, paymentId: "pay-other", amountCents: BigInt(1000), state: "PENDING" },
    ]);

    const result = await acquireManualSpendReservation({
      brandId: "brand-1",
      paymentId: "pay-1",
      amountCents: 2000,
      availableBalanceCents: 10000, // 10000 - (8000 + 1000) = 1000 < 2000 → insufficient
    });

    expect(result).toEqual(
      expect.objectContaining({
        ok: false,
        reason: "insufficient",
        reservedByOthersCents: 9000,
      }),
    );
    expect(mockPrisma.wiseSpendReservation.create).not.toHaveBeenCalled();
  });

  it("REFRESH: THIS payment's own prior PENDING reservation is EXCLUDED from the others-sum and UPDATED in place (idempotent re-run, never a second row)", async () => {
    mockPrisma.wiseSpendReservation.findMany.mockResolvedValue([
      { id: "self", payCycleId: null, paymentId: "pay-1", amountCents: BigInt(3000), state: "PENDING" },
    ]);

    const result = await acquireManualSpendReservation({
      brandId: "brand-1",
      paymentId: "pay-1",
      amountCents: 5000,
      availableBalanceCents: 10000, // own reservation excluded → effective 10000 >= 5000
    });

    expect(result).toEqual(
      expect.objectContaining({ ok: true, reservationId: "self", reservedByOthersCents: 0 }),
    );
    expect(mockPrisma.wiseSpendReservation.update).toHaveBeenCalledWith({
      where: { id: "self" },
      data: { amountCents: BigInt(5000), state: "PENDING", releasedAt: null },
    });
    expect(mockPrisma.wiseSpendReservation.create).not.toHaveBeenCalled();
  });
});

describe("commitReservation", () => {
  it("transitions a still-PENDING reservation to COMMITTED (idempotent — guarded on PENDING)", async () => {
    await commitReservation("resv-1");

    expect(mockPrisma.wiseSpendReservation.updateMany).toHaveBeenCalledWith({
      where: { id: "resv-1", state: "PENDING" },
      data: { state: "COMMITTED" },
    });
  });
});

describe("releaseReservation", () => {
  it("releases an active (PENDING|COMMITTED) reservation, stamping releasedAt", async () => {
    await releaseReservation("resv-1");

    const call = mockPrisma.wiseSpendReservation.updateMany.mock.calls[0][0] as {
      where: { id: string; state: { in: string[] } };
      data: { state: string; releasedAt: Date };
    };
    expect(call.where).toEqual({ id: "resv-1", state: { in: ["PENDING", "COMMITTED"] } });
    expect(call.data.state).toBe("RELEASED");
    expect(call.data.releasedAt).toBeInstanceOf(Date);
  });
});
