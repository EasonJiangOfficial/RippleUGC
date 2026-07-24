/**
 * Escrow epic (U4) — worker/escrow-disburse.ts tick tests.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { escrowReservation: { findMany: (...a: unknown[]) => mockFindMany(...a) } },
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", () => ({ recordAlert: (...a: unknown[]) => mockRecordAlert(...a) }));

const mockDisburseEscrowCycle = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/disburse", () => ({
  disburseEscrowCycle: (...a: unknown[]) => mockDisburseEscrowCycle(...a),
}));

const mockCheckCoherence = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/treasury", () => ({
  checkPlatformCredentialModeCoherence: (...a: unknown[]) => mockCheckCoherence(...a),
}));

import { runEscrowDisburseTick } from "@/worker/escrow-disburse";

beforeEach(() => {
  vi.clearAllMocks();
  mockCheckCoherence.mockReturnValue({ coherent: true });
});

describe("runEscrowDisburseTick", () => {
  it("scans OPEN reservations and disburses each cycle", async () => {
    mockFindMany.mockResolvedValue([{ payCycleId: "cycle-1" }, { payCycleId: "cycle-2" }]);
    mockDisburseEscrowCycle.mockResolvedValue({ payCycleId: "x", skipped: false, legs: [], unresolvedCount: 0 });

    const result = await runEscrowDisburseTick();

    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: "OPEN" } }),
    );
    expect(mockDisburseEscrowCycle).toHaveBeenCalledWith("cycle-1");
    expect(mockDisburseEscrowCycle).toHaveBeenCalledWith("cycle-2");
    expect(result).toMatchObject({ scanned: 2, processed: 2 });
  });

  it("isolates a per-cycle throw — one bad cycle never stops the rest of the tick", async () => {
    mockFindMany.mockResolvedValue([{ payCycleId: "cycle-bad" }, { payCycleId: "cycle-good" }]);
    mockDisburseEscrowCycle
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({ payCycleId: "cycle-good", skipped: false, legs: [], unresolvedCount: 0 });

    const result = await runEscrowDisburseTick();

    expect(result.scanned).toBe(2);
    expect(result.processed).toBe(1); // only the good cycle's result is collected
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "ERROR", entityId: "cycle-bad" }),
    );
  });

  it("returns cleanly with zero work when no reservations are OPEN", async () => {
    mockFindMany.mockResolvedValue([]);
    const result = await runEscrowDisburseTick();
    expect(result).toEqual({
      scanned: 0,
      processed: 0,
      results: [],
      haltedByCoherenceCheck: false,
    });
    expect(mockDisburseEscrowCycle).not.toHaveBeenCalled();
  });

  it("H11/M16: refuses the WHOLE tick on an incoherent live/sandbox platform-credential config", async () => {
    mockCheckCoherence.mockReturnValue({
      coherent: false,
      rail: "PAYPAL",
      appMode: "live",
      platformMode: "sandbox",
    });
    const result = await runEscrowDisburseTick();
    expect(result).toEqual({
      scanned: 0,
      processed: 0,
      results: [],
      haltedByCoherenceCheck: true,
    });
    expect(mockFindMany).not.toHaveBeenCalled();
    expect(mockDisburseEscrowCycle).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "CRITICAL", code: "ESCROW_PAYOUT_HELD" }),
    );
  });
});
