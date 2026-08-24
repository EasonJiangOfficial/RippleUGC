/**
 * Escrow epic (U4, round 2 — H9) — worker/escrow-wise-reconcile.ts tick tests.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockReconcile = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/wise-reconcile", () => ({
  reconcileEscrowWiseAmbiguousPayouts: (...a: unknown[]) => mockReconcile(...a),
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
  }),
);

import { runEscrowWiseReconcileTick } from "@/worker/escrow-wise-reconcile";

beforeEach(() => vi.clearAllMocks());

describe("runEscrowWiseReconcileTick", () => {
  it("returns the reconciler's result on success", async () => {
    const expected = { scanned: 3, confirmed: 1, failed: 1, stillPending: 1, skippedNotConfigured: false };
    mockReconcile.mockResolvedValue(expected);
    const result = await runEscrowWiseReconcileTick();
    expect(result).toEqual(expected);
  });

  it("never throws — alerts and returns a zeroed result if the reconciler itself throws", async () => {
    mockReconcile.mockRejectedValue(new Error("db down"));
    const result = await runEscrowWiseReconcileTick();
    expect(result).toEqual({
      scanned: 0,
      confirmed: 0,
      failed: 0,
      stillPending: 0,
      strandedNoProviderId: 0,
      skippedNotConfigured: false,
    });
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "ERROR", code: "WORKER_UNHANDLED_ERROR" }),
    );
  });
});
