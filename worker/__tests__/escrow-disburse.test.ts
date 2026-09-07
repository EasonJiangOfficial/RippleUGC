/**
 * Escrow epic (U4) — worker/escrow-disburse.ts tick tests.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindMany = vi.hoisted(() => vi.fn());
const mockKillSwitchFindUnique = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    escrowReservation: { findMany: (...a: unknown[]) => mockFindMany(...a) },
    // The REAL lib/escrow/kill-switch.ts runs; only its store read is mocked.
    escrowKillSwitch: { findUnique: (...a: unknown[]) => mockKillSwitchFindUnique(...a) },
  },
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
    resolveAlert: vi.fn().mockResolvedValue(0),
    resolveAlertClass: vi.fn().mockResolvedValue(0),
  }),
);

const mockDisburseEscrowCycle = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/disburse", () => ({
  disburseEscrowCycle: (...a: unknown[]) => mockDisburseEscrowCycle(...a),
}));

const mockCheckCoherence = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/treasury", () => ({
  checkPlatformCredentialModeCoherence: (...a: unknown[]) => mockCheckCoherence(...a),
}));

import { runEscrowDisburseTick } from "@/worker/escrow-disburse";
import { __resetEscrowKillSwitchStateForTests } from "@/lib/escrow/kill-switch";

beforeEach(() => {
  vi.clearAllMocks();
  mockCheckCoherence.mockReturnValue({ coherent: true });
  // Default: no kill-switch row — DISENGAGED, the normal production state.
  mockKillSwitchFindUnique.mockResolvedValue(null);
  __resetEscrowKillSwitchStateForTests();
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
      haltedByKillSwitch: false,
      // Added 2026-09-06 with the anti-starvation rotation: how many OPEN
      // reservations this tick deliberately stepped over because the current
      // pass had already tried them. It is process-lifetime state, so its
      // exact value depends on what earlier tests in this file left behind —
      // the assertion that matters is that the field exists and is a count.
      deferred: expect.any(Number),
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
      haltedByKillSwitch: false,
      deferred: expect.any(Number),
    });
    expect(mockFindMany).not.toHaveBeenCalled();
    expect(mockDisburseEscrowCycle).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "CRITICAL", code: "ESCROW_PAYOUT_HELD" }),
    );
  });
});

describe("runEscrowDisburseTick — kill switch tick-level early-out", () => {
  it("HALTS the whole tick without scanning a single reservation when engaged", async () => {
    mockKillSwitchFindUnique.mockResolvedValue({
      id: "default",
      engaged: true,
      reason: "incident 123",
      engagedBy: "eason",
      engagedAt: new Date("2026-07-24T12:00:00.000Z"),
      updatedAt: new Date("2026-07-24T12:00:00.000Z"),
    });

    const result = await runEscrowDisburseTick();

    expect(result).toMatchObject({ scanned: 0, processed: 0, haltedByKillSwitch: true });
    // Not even the reservation scan runs — that is the point of the early-out.
    expect(mockFindMany).not.toHaveBeenCalled();
    expect(mockDisburseEscrowCycle).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "CRITICAL", code: "ESCROW_KILL_SWITCH_ENGAGED" }),
    );
  });

  it("re-reads the switch on EVERY tick — no cached decision survives a disengage", async () => {
    mockKillSwitchFindUnique.mockResolvedValue({
      id: "default",
      engaged: true,
      reason: null,
      engagedBy: "eason",
      engagedAt: new Date("2026-07-24T12:00:00.000Z"),
      updatedAt: new Date("2026-07-24T12:00:00.000Z"),
    });
    expect(await runEscrowDisburseTick()).toMatchObject({ haltedByKillSwitch: true });

    mockKillSwitchFindUnique.mockResolvedValue(null);
    mockFindMany.mockResolvedValue([{ payCycleId: "cycle-1" }]);
    mockDisburseEscrowCycle.mockResolvedValue({
      payCycleId: "cycle-1",
      skipped: false,
      legs: [],
      unresolvedCount: 0,
    });

    const resumed = await runEscrowDisburseTick();
    expect(resumed).toMatchObject({ scanned: 1, processed: 1, haltedByKillSwitch: false });
  });

  it("does NOT halt the tick when the store is unreachable — fails open, alerts CRITICAL", async () => {
    mockKillSwitchFindUnique.mockRejectedValue(new Error("pool timeout"));
    mockFindMany.mockResolvedValue([{ payCycleId: "cycle-1" }]);
    mockDisburseEscrowCycle.mockResolvedValue({
      payCycleId: "cycle-1",
      skipped: false,
      legs: [],
      unresolvedCount: 0,
    });

    const result = await runEscrowDisburseTick();

    expect(result).toMatchObject({ scanned: 1, haltedByKillSwitch: false });
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "CRITICAL", code: "ESCROW_KILL_SWITCH_UNREADABLE" }),
    );
  });
});
