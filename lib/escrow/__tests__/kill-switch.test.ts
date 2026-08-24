/**
 * Escrow payout EMERGENCY STOP — the switch module itself.
 *
 * Covers the decision surface: engaged/disengaged, the attribution carried
 * into the refusal and the alert, the CRITICAL alert on engage AND disengage,
 * and — the part that is a real design decision rather than a mechanism —
 * what happens when the STORE IS UNREACHABLE, in both the default (fail-open)
 * and latched (fail-closed) directions.
 *
 * Rail-level enforcement (all three disburse rails + resumability) lives in
 * disburse.test.ts, which drives the real router.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindUnique = vi.hoisted(() => vi.fn());
const mockUpsert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    escrowKillSwitch: {
      findUnique: (...a: unknown[]) => mockFindUnique(...a),
      upsert: (...a: unknown[]) => mockUpsert(...a),
    },
  },
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());
const mockResolveAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
    resolveAlert: (...a: unknown[]) => mockResolveAlert(...a),
    resolveAlertClass: vi.fn().mockResolvedValue(0),
  }),
);

import {
  checkEscrowKillSwitch,
  readEscrowKillSwitch,
  setEscrowKillSwitch,
  __resetEscrowKillSwitchStateForTests,
} from "@/lib/escrow/kill-switch";

const ENGAGED_AT = new Date("2026-07-24T12:00:00.000Z");

function engagedRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "default",
    engaged: true,
    reason: "PayPal double-send suspected",
    engagedBy: "eason",
    engagedAt: ENGAGED_AT,
    updatedAt: ENGAGED_AT,
    ...overrides,
  };
}

const CTX = { rail: "CONNECT", entityType: "payCycle", entityId: "cycle-1" };

beforeEach(() => {
  vi.clearAllMocks();
  __resetEscrowKillSwitchStateForTests();
  mockRecordAlert.mockResolvedValue(undefined);
  // MUST resolve, not a bare vi.fn(): the disengage path chains .catch() onto
  // resolveAlert, and `undefined.catch` is a TypeError.
  mockResolveAlert.mockResolvedValue(1);
});

describe("readEscrowKillSwitch", () => {
  it("an ABSENT row means NOT ENGAGED — shipping the feature cannot halt payouts", async () => {
    mockFindUnique.mockResolvedValue(null);
    expect(await readEscrowKillSwitch()).toMatchObject({ engaged: false });
  });

  it("reads the singleton row by its fixed id", async () => {
    mockFindUnique.mockResolvedValue(engagedRow());
    const state = await readEscrowKillSwitch();
    expect(mockFindUnique).toHaveBeenCalledWith({ where: { id: "default" } });
    expect(state).toMatchObject({
      engaged: true,
      engagedBy: "eason",
      reason: "PayPal double-send suspected",
    });
  });
});

describe("checkEscrowKillSwitch — the dispatch gate", () => {
  it("returns null (may send) when disengaged", async () => {
    mockFindUnique.mockResolvedValue(engagedRow({ engaged: false }));
    expect(await checkEscrowKillSwitch(CTX)).toBeNull();
  });

  it("REFUSES when engaged, and carries who/why into the refusal reason", async () => {
    mockFindUnique.mockResolvedValue(engagedRow());
    const refusal = await checkEscrowKillSwitch(CTX);

    expect(refusal).not.toBeNull();
    expect(refusal!.latched).toBe(false);
    expect(refusal!.reason).toContain("kill switch is ENGAGED");
    expect(refusal!.reason).toContain("eason");
    expect(refusal!.reason).toContain("PayPal double-send suspected");
  });

  it("raises a CRITICAL alert naming who engaged it and when", async () => {
    mockFindUnique.mockResolvedValue(engagedRow());
    await checkEscrowKillSwitch(CTX);

    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    const alert = mockRecordAlert.mock.calls[0][0];
    expect(alert.severity).toBe("CRITICAL");
    expect(alert.code).toBe("ESCROW_KILL_SWITCH_ENGAGED");
    expect(alert.message).toContain("eason");
    expect(alert.context).toMatchObject({
      engagedBy: "eason",
      engagedAt: ENGAGED_AT.toISOString(),
      rail: "CONNECT",
    });
  });

  it("re-reads the store on EVERY call — no caching, so a flip lands within one payment", async () => {
    mockFindUnique.mockResolvedValue(engagedRow({ engaged: false }));
    await checkEscrowKillSwitch(CTX);
    await checkEscrowKillSwitch(CTX);
    await checkEscrowKillSwitch(CTX);
    expect(mockFindUnique).toHaveBeenCalledTimes(3);
  });

  it("stops refusing the moment a successful read reports disengaged", async () => {
    mockFindUnique.mockResolvedValue(engagedRow());
    expect(await checkEscrowKillSwitch(CTX)).not.toBeNull();

    mockFindUnique.mockResolvedValue(engagedRow({ engaged: false }));
    expect(await checkEscrowKillSwitch(CTX)).toBeNull();
  });

  it("does not flood: one engagement produces ONE alert per process, not one per payment", async () => {
    mockFindUnique.mockResolvedValue(engagedRow());
    await checkEscrowKillSwitch(CTX);
    await checkEscrowKillSwitch(CTX);
    await checkEscrowKillSwitch(CTX);
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
  });

  it("a NEW engagement (different engagedAt) alerts again", async () => {
    mockFindUnique.mockResolvedValue(engagedRow());
    await checkEscrowKillSwitch(CTX);

    mockFindUnique.mockResolvedValue(
      engagedRow({ engagedAt: new Date("2026-07-25T09:00:00.000Z") }),
    );
    await checkEscrowKillSwitch(CTX);

    expect(mockRecordAlert).toHaveBeenCalledTimes(2);
  });
});

describe("checkEscrowKillSwitch — STORE UNREACHABLE (the fail-safe decision)", () => {
  it("DEFAULT: fails OPEN — a store blip must not freeze every creator payment", async () => {
    mockFindUnique.mockRejectedValue(new Error("pool timeout"));
    expect(await checkEscrowKillSwitch(CTX)).toBeNull();
  });

  it("...but ALWAYS alerts CRITICAL — an unreadable brake is itself an incident", async () => {
    mockFindUnique.mockRejectedValue(new Error("pool timeout"));
    await checkEscrowKillSwitch(CTX);

    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    const alert = mockRecordAlert.mock.calls[0][0];
    expect(alert.severity).toBe("CRITICAL");
    expect(alert.code).toBe("ESCROW_KILL_SWITCH_UNREADABLE");
    expect(alert.message).toContain("pool timeout");
    expect(alert.message).toContain("FAILING OPEN");
    expect(alert.context).toMatchObject({ failingClosed: false });
  });

  it("LATCHED: once this process has SEEN it engaged, a later read failure keeps REFUSING", async () => {
    // The brake must not silently release mid-incident, which is exactly when
    // the database is most likely to be struggling.
    mockFindUnique.mockResolvedValue(engagedRow());
    expect(await checkEscrowKillSwitch(CTX)).not.toBeNull();

    mockFindUnique.mockRejectedValue(new Error("connection reset"));
    const refusal = await checkEscrowKillSwitch(CTX);

    expect(refusal).not.toBeNull();
    expect(refusal!.latched).toBe(true);
    expect(refusal!.storeError).toBe("connection reset");
  });

  it("the latched refusal alerts CRITICAL and says it is failing CLOSED", async () => {
    mockFindUnique.mockResolvedValue(engagedRow());
    await checkEscrowKillSwitch(CTX);
    mockRecordAlert.mockClear();

    mockFindUnique.mockRejectedValue(new Error("connection reset"));
    await checkEscrowKillSwitch(CTX);

    const alert = mockRecordAlert.mock.calls[0][0];
    expect(alert.code).toBe("ESCROW_KILL_SWITCH_UNREADABLE");
    expect(alert.message).toContain("FAILING CLOSED");
    expect(alert.context).toMatchObject({ failingClosed: true });
  });

  it("the latch is CLEARED by a successful disengaged read — disengage still needs no deploy", async () => {
    mockFindUnique.mockResolvedValue(engagedRow());
    await checkEscrowKillSwitch(CTX);
    mockFindUnique.mockRejectedValue(new Error("blip"));
    expect(await checkEscrowKillSwitch(CTX)).not.toBeNull(); // latched

    mockFindUnique.mockResolvedValue(engagedRow({ engaged: false }));
    expect(await checkEscrowKillSwitch(CTX)).toBeNull(); // cleared

    // And a LATER store failure now fails OPEN again, not closed.
    mockFindUnique.mockRejectedValue(new Error("blip again"));
    expect(await checkEscrowKillSwitch(CTX)).toBeNull();
  });

  it("does not flood on a sustained outage: one alert per failure streak", async () => {
    mockFindUnique.mockRejectedValue(new Error("down"));
    await checkEscrowKillSwitch(CTX);
    await checkEscrowKillSwitch(CTX);
    await checkEscrowKillSwitch(CTX);
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
  });
});

describe("setEscrowKillSwitch — the operator surface", () => {
  it("ENGAGE records who/when/why and alerts CRITICAL", async () => {
    mockUpsert.mockResolvedValue(engagedRow());
    await setEscrowKillSwitch({ engaged: true, actor: "eason", reason: "incident 123" });

    const args = mockUpsert.mock.calls[0][0];
    expect(args.where).toEqual({ id: "default" });
    expect(args.update).toMatchObject({ engaged: true, engagedBy: "eason", reason: "incident 123" });
    expect(args.update.engagedAt).toBeInstanceOf(Date);

    const alert = mockRecordAlert.mock.calls[0][0];
    expect(alert.severity).toBe("CRITICAL");
    expect(alert.code).toBe("ESCROW_KILL_SWITCH_ENGAGED");
    expect(alert.message).toContain("ENGAGED by eason");
  });

  it("DISENGAGE RESOLVES the CRITICAL the engage raised, and does NOT re-record it", async () => {
    mockUpsert.mockResolvedValue(engagedRow({ engaged: false }));
    await setEscrowKillSwitch({ engaged: false, actor: "eason" });

    // The bug this pins: recording on disengage lands on the SAME fingerprint
    // as the engage (sha256(source:code:entityType:entityId) carries no
    // direction), so it re-opened the CRITICAL instead of closing it and a
    // resumed platform showed a stuck CRITICAL forever.
    expect(mockRecordAlert).not.toHaveBeenCalled();
    expect(mockResolveAlert).toHaveBeenCalledTimes(1);
  });

  it("the resolve mirrors the engage's fingerprint tuple byte for byte", async () => {
    mockUpsert.mockResolvedValue(engagedRow());
    await setEscrowKillSwitch({ engaged: true, actor: "eason", reason: "incident 123" });
    const raised = mockRecordAlert.mock.calls[0][0];

    vi.clearAllMocks();
    mockResolveAlert.mockResolvedValue(1);
    mockUpsert.mockResolvedValue(engagedRow({ engaged: false }));
    await setEscrowKillSwitch({ engaged: false, actor: "eason" });
    const cleared = mockResolveAlert.mock.calls[0][0];

    expect({
      source: cleared.source,
      code: cleared.code,
      entityType: cleared.entityType,
      entityId: cleared.entityId,
    }).toEqual({
      source: raised.source,
      code: raised.code,
      entityType: raised.entityType,
      entityId: raised.entityId,
    });
    // Scoped to the singleton switch row, so it cannot reach the
    // per-(payCycle, rail) refusal rows alertEngaged raises at dispatch time.
    expect(cleared.entityType).toBe("escrowKillSwitch");
    expect(cleared.entityId).toBe("default");
  });

  it("stamps who restarted payouts (and why) onto the resolved row", async () => {
    mockUpsert.mockResolvedValue(engagedRow({ engaged: false }));
    await setEscrowKillSwitch({ engaged: false, actor: "eason", reason: "PayPal cleared" });
    expect(mockResolveAlert.mock.calls[0][0].resolvedBy).toBe(
      "disengaged by eason: PayPal cleared",
    );
  });

  it("a second disengage is a no-op, and disengaging when never engaged is harmless", async () => {
    mockUpsert.mockResolvedValue(engagedRow({ engaged: false }));
    // resolveAlert only flips rows that are currently open, so the second
    // call closes nothing. Neither call may record.
    mockResolveAlert.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    await setEscrowKillSwitch({ engaged: false, actor: "eason" });
    await setEscrowKillSwitch({ engaged: false, actor: "eason" });

    expect(mockResolveAlert).toHaveBeenCalledTimes(2);
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("a resolve FAILURE does not throw and does not roll back the switch", async () => {
    mockUpsert.mockResolvedValue(engagedRow({ engaged: false }));
    mockResolveAlert.mockRejectedValue(new Error("alerts db down"));

    const state = await setEscrowKillSwitch({ engaged: false, actor: "eason" });

    expect(state.engaged).toBe(false);
    // Alert hygiene runs AFTER the upsert and can never undo it.
    expect(mockUpsert).toHaveBeenCalledTimes(1);
  });

  it("ENGAGE never resolves — only disengage closes the row", async () => {
    mockUpsert.mockResolvedValue(engagedRow());
    await setEscrowKillSwitch({ engaged: true, actor: "eason" });
    expect(mockResolveAlert).not.toHaveBeenCalled();
  });

  it("DISENGAGE preserves engagedAt as the last-engaged audit marker", async () => {
    mockUpsert.mockResolvedValue(engagedRow({ engaged: false }));
    await setEscrowKillSwitch({ engaged: false, actor: "eason" });
    expect(mockUpsert.mock.calls[0][0].update).not.toHaveProperty("engagedAt");
  });
});
