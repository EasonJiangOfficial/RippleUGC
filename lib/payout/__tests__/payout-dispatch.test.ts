/**
 * Tests for lib/payout/payout-dispatch.ts — the app-safe transactional-outbox dispatcher
 * (spec 3.2, G6; per-creator rails: one outbox row PER ACTIVE LANE). prisma (the
 * PayoutDispatch delegate), the Wise enqueue, and the Connect prep entry point are all
 * mocked, so these prove the CLAIM + DISPATCH LOGIC:
 *   - a PENDING/stale-CLAIMED row is CAS-claimed (attempts++) then marked DONE on success;
 *   - a dispatch failure resets the row to PENDING + records lastError and throws
 *     PayoutDispatchError AFTER every row was attempted (lane failure isolation);
 *   - a DONE row (or no rows) is an idempotent no-op — the dispatch never repeats;
 *   - a lost CAS (count:0) never dispatches;
 *   - a MIXED cycle's two rows are dispatched independently: one lane's failure never
 *     blocks the other lane's dispatch;
 *   - listPendingDispatchIds drains PENDING + stale-CLAIMED rows oldest-first, one id
 *     per cycle even when both lane rows are pending.
 * Real cross-process serialization is a live-DB concern (see the delivery CONCERNS).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockEnqueueWiseBatch = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => undefined));
vi.mock("@/lib/payout/wise-batch-queue", () => ({
  enqueueWiseBatchPayout: (...a: unknown[]) => mockEnqueueWiseBatch(...a),
  WISE_PAYMENT_PROVIDER: "WISE",
}));

const mockPrepareConnect = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => null));
vi.mock("@/lib/stripe/connect-payouts-worker", () => ({
  prepareStripeConnectPayoutsForCycle: (...a: unknown[]) => mockPrepareConnect(...a),
}));

const mockPrisma = vi.hoisted(() => ({
  payoutDispatch: {
    updateMany: vi.fn(),
    update: vi.fn(),
    findMany: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  dispatchPayoutIntent,
  listPendingDispatchIds,
  PayoutDispatchError,
} from "@/lib/payout/payout-dispatch";

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.payoutDispatch.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.payoutDispatch.update.mockResolvedValue({});
  mockPrisma.payoutDispatch.findMany.mockResolvedValue([]);
});

describe("dispatchPayoutIntent — WISE_BATCH", () => {
  it("CAS-claims a PENDING row (attempts++), enqueues the batch, marks it DONE", async () => {
    mockPrisma.payoutDispatch.findMany.mockResolvedValue([
      { id: "d-1", route: "WISE_BATCH", state: "PENDING" },
    ]);

    const result = await dispatchPayoutIntent("cycle-1");

    // CAS claim: only a PENDING/CLAIMED row transitions, and attempts is incremented.
    expect(mockPrisma.payoutDispatch.updateMany).toHaveBeenCalledWith({
      where: { id: "d-1", state: { in: ["PENDING", "CLAIMED"] } },
      data: { state: "CLAIMED", attempts: { increment: 1 } },
    });
    // The Wise rail is enqueued with the cycle id (deterministic jobId dedups double-add).
    expect(mockEnqueueWiseBatch).toHaveBeenCalledWith("cycle-1");
    expect(mockPrepareConnect).not.toHaveBeenCalled();
    // Terminal success → DONE, lastError cleared.
    expect(mockPrisma.payoutDispatch.update).toHaveBeenCalledWith({
      where: { id: "d-1" },
      data: { state: "DONE", lastError: null },
    });
    expect(result).toEqual({ dispatched: true, state: "DONE" });
  });

  it("enqueue THROW → resets the row to PENDING with lastError (attempts already ++) and throws PayoutDispatchError", async () => {
    mockPrisma.payoutDispatch.findMany.mockResolvedValue([
      { id: "d-1", route: "WISE_BATCH", state: "PENDING" },
    ]);
    mockEnqueueWiseBatch.mockRejectedValueOnce(new Error("redis unavailable"));

    await expect(dispatchPayoutIntent("cycle-1")).rejects.toThrow(
      "redis unavailable",
    );

    // Claim still incremented attempts...
    expect(mockPrisma.payoutDispatch.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { state: "CLAIMED", attempts: { increment: 1 } } }),
    );
    // ...and the failure resets state → PENDING (re-claimable) + records the cause.
    expect(mockPrisma.payoutDispatch.update).toHaveBeenCalledWith({
      where: { id: "d-1" },
      data: { state: "PENDING", lastError: "redis unavailable" },
    });
    // The DONE write never runs on failure.
    expect(mockPrisma.payoutDispatch.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ state: "DONE" }) }),
    );
  });

  it("the thrown PayoutDispatchError names the failed lane", async () => {
    mockPrisma.payoutDispatch.findMany.mockResolvedValue([
      { id: "d-1", route: "WISE_BATCH", state: "PENDING" },
    ]);
    mockEnqueueWiseBatch.mockRejectedValueOnce(new Error("redis unavailable"));

    const err = await dispatchPayoutIntent("cycle-1").catch((e) => e);
    expect(err).toBeInstanceOf(PayoutDispatchError);
    expect((err as PayoutDispatchError).failures.map((f) => f.route)).toEqual([
      "WISE_BATCH",
    ]);
  });
});

describe("dispatchPayoutIntent — CONNECT", () => {
  it("dispatches via the prep entry point (skipEnabledCheck) and marks DONE", async () => {
    mockPrisma.payoutDispatch.findMany.mockResolvedValue([
      { id: "d-2", route: "CONNECT", state: "PENDING" },
    ]);

    const result = await dispatchPayoutIntent("cycle-2");

    expect(mockPrepareConnect).toHaveBeenCalledWith("cycle-2", {
      skipEnabledCheck: true,
    });
    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
    expect(mockPrisma.payoutDispatch.update).toHaveBeenCalledWith({
      where: { id: "d-2" },
      data: { state: "DONE", lastError: null },
    });
    expect(result).toEqual({ dispatched: true, state: "DONE" });
  });
});

describe("dispatchPayoutIntent — MIXED cycle (two lane rows)", () => {
  const twoRows = [
    { id: "d-c", route: "CONNECT", state: "PENDING" },
    { id: "d-w", route: "WISE_BATCH", state: "PENDING" },
  ];

  it("dispatches BOTH lanes and marks both rows DONE", async () => {
    mockPrisma.payoutDispatch.findMany.mockResolvedValue(twoRows);

    const result = await dispatchPayoutIntent("cycle-m");

    expect(mockPrepareConnect).toHaveBeenCalledWith("cycle-m", {
      skipEnabledCheck: true,
    });
    expect(mockEnqueueWiseBatch).toHaveBeenCalledWith("cycle-m");
    expect(mockPrisma.payoutDispatch.update).toHaveBeenCalledWith({
      where: { id: "d-c" },
      data: { state: "DONE", lastError: null },
    });
    expect(mockPrisma.payoutDispatch.update).toHaveBeenCalledWith({
      where: { id: "d-w" },
      data: { state: "DONE", lastError: null },
    });
    expect(result).toEqual({ dispatched: true, state: "DONE" });
  });

  it("LANE ISOLATION: the Connect lane failing does NOT block the Wise lane — Wise still dispatches, error carries only CONNECT", async () => {
    mockPrisma.payoutDispatch.findMany.mockResolvedValue(twoRows);
    mockPrepareConnect.mockRejectedValueOnce(new Error("stripe down"));

    const err = await dispatchPayoutIntent("cycle-m").catch((e) => e);

    // The OTHER lane was still attempted and succeeded.
    expect(mockEnqueueWiseBatch).toHaveBeenCalledWith("cycle-m");
    expect(mockPrisma.payoutDispatch.update).toHaveBeenCalledWith({
      where: { id: "d-w" },
      data: { state: "DONE", lastError: null },
    });
    // The failed lane is reset PENDING with its cause.
    expect(mockPrisma.payoutDispatch.update).toHaveBeenCalledWith({
      where: { id: "d-c" },
      data: { state: "PENDING", lastError: "stripe down" },
    });
    expect(err).toBeInstanceOf(PayoutDispatchError);
    expect((err as PayoutDispatchError).failures.map((f) => f.route)).toEqual([
      "CONNECT",
    ]);
  });

  it("LANE ISOLATION: the Wise lane failing does NOT block the Connect lane", async () => {
    mockPrisma.payoutDispatch.findMany.mockResolvedValue(twoRows);
    mockEnqueueWiseBatch.mockRejectedValueOnce(new Error("redis down"));

    const err = await dispatchPayoutIntent("cycle-m").catch((e) => e);

    expect(mockPrepareConnect).toHaveBeenCalledWith("cycle-m", {
      skipEnabledCheck: true,
    });
    expect(mockPrisma.payoutDispatch.update).toHaveBeenCalledWith({
      where: { id: "d-c" },
      data: { state: "DONE", lastError: null },
    });
    expect((err as PayoutDispatchError).failures.map((f) => f.route)).toEqual([
      "WISE_BATCH",
    ]);
  });

  it("a DONE lane row is skipped while the other still dispatches (idempotent per lane)", async () => {
    mockPrisma.payoutDispatch.findMany.mockResolvedValue([
      { id: "d-c", route: "CONNECT", state: "DONE" },
      { id: "d-w", route: "WISE_BATCH", state: "PENDING" },
    ]);

    const result = await dispatchPayoutIntent("cycle-m");

    expect(mockPrepareConnect).not.toHaveBeenCalled();
    expect(mockEnqueueWiseBatch).toHaveBeenCalledWith("cycle-m");
    expect(result).toEqual({ dispatched: true, state: "DONE" });
  });
});

describe("dispatchPayoutIntent — idempotency + no-ops", () => {
  it("a DONE row is a no-op: no claim, no dispatch (second call after success)", async () => {
    mockPrisma.payoutDispatch.findMany.mockResolvedValue([
      { id: "d-1", route: "WISE_BATCH", state: "DONE" },
    ]);

    const result = await dispatchPayoutIntent("cycle-1");

    expect(mockPrisma.payoutDispatch.updateMany).not.toHaveBeenCalled();
    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
    expect(mockPrepareConnect).not.toHaveBeenCalled();
    expect(result).toEqual({ dispatched: false, state: "DONE" });
  });

  it("no outbox rows (LEGACY_MANUAL / swept) → no-op { state: 'NONE' }", async () => {
    mockPrisma.payoutDispatch.findMany.mockResolvedValue([]);

    const result = await dispatchPayoutIntent("cycle-legacy");

    expect(mockPrisma.payoutDispatch.updateMany).not.toHaveBeenCalled();
    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
    expect(result).toEqual({ dispatched: false, state: "NONE" });
  });

  it("a LOST CAS claim (count:0 — a concurrent worker won) never dispatches", async () => {
    mockPrisma.payoutDispatch.findMany.mockResolvedValue([
      { id: "d-1", route: "WISE_BATCH", state: "PENDING" },
    ]);
    mockPrisma.payoutDispatch.updateMany.mockResolvedValue({ count: 0 });

    const result = await dispatchPayoutIntent("cycle-1");

    expect(mockEnqueueWiseBatch).not.toHaveBeenCalled();
    expect(mockPrisma.payoutDispatch.update).not.toHaveBeenCalled();
    expect(result).toEqual({ dispatched: false, state: "CLAIMED" });
  });
});

describe("listPendingDispatchIds", () => {
  it("returns PENDING + stale-CLAIMED payCycleIds oldest-first", async () => {
    mockPrisma.payoutDispatch.findMany.mockResolvedValue([
      { payCycleId: "cycle-a" },
      { payCycleId: "cycle-b" },
    ]);

    const ids = await listPendingDispatchIds();

    expect(mockPrisma.payoutDispatch.findMany).toHaveBeenCalledWith({
      where: { state: { in: ["PENDING", "CLAIMED"] } },
      select: { payCycleId: true },
      orderBy: { createdAt: "asc" },
    });
    expect(ids).toEqual(["cycle-a", "cycle-b"]);
  });

  it("a MIXED cycle with BOTH lane rows pending is returned once", async () => {
    mockPrisma.payoutDispatch.findMany.mockResolvedValue([
      { payCycleId: "cycle-m" },
      { payCycleId: "cycle-m" },
      { payCycleId: "cycle-b" },
    ]);

    const ids = await listPendingDispatchIds();
    expect(ids).toEqual(["cycle-m", "cycle-b"]);
  });
});
