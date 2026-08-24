/**
 * Tests for lib/transcribe-budget.ts — the ASR daily-budget GATE wrapper
 * around lib/inspiration/asr-budget.ts's shared reserveDailyAsrBudget.
 *
 * Covers:
 *   - reserveTranscriptionBudget never reserves 0 seconds (NOMINAL_ASR_SEC
 *     when no/invalid duration is given);
 *   - on exhaustion: throws the typed AsrBudgetExhaustedError (distinct from
 *     ANY generic Error), isAsrBudgetExhausted() recognizes it, and it is
 *     NEVER the same shape as a generic failure;
 *   - the once-per-UTC-day CRITICAL alert via recordAlert, deduped through
 *     Redis SET NX EX;
 *   - alerting is fire-and-forget and never delays/breaks the throw;
 *   - the reservation handle's release()/reconcile() pass through to the
 *     underlying asr-budget reservation.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { reserveDailyAsrBudgetMock, nextAsrBudgetResetAtMock, redisMock, recordAlertMock } =
  vi.hoisted(() => ({
    reserveDailyAsrBudgetMock: vi.fn(),
    nextAsrBudgetResetAtMock: vi.fn(),
    redisMock: { set: vi.fn(), zrange: vi.fn() },
    recordAlertMock: vi.fn(),
  }));

vi.mock("@/lib/inspiration/asr-budget", async () => {
  const actual = await vi.importActual<typeof import("@/lib/inspiration/asr-budget")>(
    "@/lib/inspiration/asr-budget",
  );
  return {
    ...actual,
    reserveDailyAsrBudget: reserveDailyAsrBudgetMock,
    nextAsrBudgetResetAt: nextAsrBudgetResetAtMock,
    resolvedDailyLimitMinutes: vi.fn().mockReturnValue(500),
    currentAsrMinutesSpent: vi.fn().mockResolvedValue(500),
  };
});
vi.mock("@/lib/redis-pubsub", () => ({ getPublisher: () => redisMock }));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: recordAlertMock,
    resolveAlert: vi.fn().mockResolvedValue(0),
  }),
);

import {
  reserveTranscriptionBudget,
  AsrBudgetExhaustedError,
  isAsrBudgetExhausted,
} from "@/lib/transcribe-budget";
import { NOMINAL_ASR_SEC } from "@/lib/inspiration/asr-budget";

const RETRY_AT = new Date("2026-07-25T00:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  nextAsrBudgetResetAtMock.mockReturnValue(RETRY_AT);
  redisMock.set.mockResolvedValue("OK");
  redisMock.zrange.mockResolvedValue(["m", "500"]);
  recordAlertMock.mockResolvedValue(undefined);
});

describe("reserveTranscriptionBudget — reservation sizing", () => {
  it("reserves NOMINAL_ASR_SEC when no duration is given", async () => {
    reserveDailyAsrBudgetMock.mockResolvedValue({
      allowed: true,
      release: vi.fn(),
      reconcile: vi.fn(),
    });
    await reserveTranscriptionBudget();
    expect(reserveDailyAsrBudgetMock).toHaveBeenCalledWith(NOMINAL_ASR_SEC);
  });

  it("reserves the caller's known positive duration", async () => {
    reserveDailyAsrBudgetMock.mockResolvedValue({
      allowed: true,
      release: vi.fn(),
      reconcile: vi.fn(),
    });
    await reserveTranscriptionBudget(120);
    expect(reserveDailyAsrBudgetMock).toHaveBeenCalledWith(120);
  });

  it("NEVER reserves 0 — a zero/negative durationSec falls back to NOMINAL_ASR_SEC", async () => {
    reserveDailyAsrBudgetMock.mockResolvedValue({
      allowed: true,
      release: vi.fn(),
      reconcile: vi.fn(),
    });
    await reserveTranscriptionBudget(0);
    expect(reserveDailyAsrBudgetMock).toHaveBeenCalledWith(NOMINAL_ASR_SEC);
    reserveDailyAsrBudgetMock.mockClear();
    await reserveTranscriptionBudget(-5);
    expect(reserveDailyAsrBudgetMock).toHaveBeenCalledWith(NOMINAL_ASR_SEC);
  });

  it("returns a handle whose release/reconcile pass through to the underlying reservation", async () => {
    const release = vi.fn().mockResolvedValue(undefined);
    const reconcile = vi.fn().mockResolvedValue(undefined);
    reserveDailyAsrBudgetMock.mockResolvedValue({ allowed: true, release, reconcile });
    const handle = await reserveTranscriptionBudget(45);
    await handle.reconcile(30);
    await handle.release();
    expect(reconcile).toHaveBeenCalledWith(30);
    expect(release).toHaveBeenCalledTimes(1);
  });
});

describe("reserveTranscriptionBudget — exhaustion", () => {
  beforeEach(() => {
    reserveDailyAsrBudgetMock.mockResolvedValue({
      allowed: false,
      release: vi.fn(),
      reconcile: vi.fn(),
    });
  });

  it("throws AsrBudgetExhaustedError with the retryAt from nextAsrBudgetResetAt", async () => {
    const err = await reserveTranscriptionBudget().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AsrBudgetExhaustedError);
    const typed = err as AsrBudgetExhaustedError;
    expect(typed.retryAt).toBe(RETRY_AT);
    expect(typed.kind).toBe("asr-budget-exhausted");
  });

  it("isAsrBudgetExhausted recognizes it and rejects a generic Error", async () => {
    const err = await reserveTranscriptionBudget().catch((e: unknown) => e);
    expect(isAsrBudgetExhausted(err)).toBe(true);
    expect(isAsrBudgetExhausted(new Error("some other failure"))).toBe(false);
    expect(isAsrBudgetExhausted(null)).toBe(false);
    expect(isAsrBudgetExhausted(undefined)).toBe(false);
  });

  it("the error is NOT confusable with a generic Error by shape (has the kind discriminant a plain Error lacks)", async () => {
    const err = await reserveTranscriptionBudget().catch((e: unknown) => e);
    const genericErr = new Error("Transcription failed: some ASR provider error");
    expect((err as AsrBudgetExhaustedError).kind).toBe("asr-budget-exhausted");
    expect((genericErr as { kind?: unknown }).kind).toBeUndefined();
  });

  it("fires the CRITICAL alert exactly once via recordAlert with the right source/code", async () => {
    await reserveTranscriptionBudget().catch(() => {});
    await vi.waitFor(() => expect(recordAlertMock).toHaveBeenCalledTimes(1));
    const [call] = recordAlertMock.mock.calls[0];
    expect(call.severity).toBe("CRITICAL");
    expect(call.source).toBe("api/transcribe");
    expect(call.code).toBe("ASR_BUDGET_EXHAUSTED");
    expect(call.context).toEqual(
      expect.objectContaining({ retryAt: RETRY_AT.toISOString() }),
    );
  });

  it("dedupes the alert via Redis SET NX EX (48h), key transcribe:asr-budget-alert:<UTC day>", async () => {
    await reserveTranscriptionBudget().catch(() => {});
    await vi.waitFor(() => expect(redisMock.set).toHaveBeenCalledTimes(1));
    expect(redisMock.set).toHaveBeenCalledWith(
      expect.stringMatching(/^transcribe:asr-budget-alert:\d{4}-\d{2}-\d{2}$/),
      "1",
      "EX",
      48 * 60 * 60,
      "NX",
    );
  });

  it("does NOT alert again when the dedupe key is already claimed (second exhaustion, same UTC day)", async () => {
    redisMock.set.mockResolvedValue(null); // NX lost — someone already alerted today
    await reserveTranscriptionBudget().catch(() => {});
    await new Promise((r) => setTimeout(r, 0));
    expect(recordAlertMock).not.toHaveBeenCalled();
  });

  it("still throws the typed error even when the alert path itself fails", async () => {
    redisMock.set.mockRejectedValue(new Error("redis write down"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = await reserveTranscriptionBudget().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AsrBudgetExhaustedError);
    await new Promise((r) => setTimeout(r, 0));
    warnSpy.mockRestore();
  });

  it("the throw is NOT delayed by the alert — resolves before waiting on recordAlert", async () => {
    // Make recordAlert hang; the throw must still happen promptly (the
    // alert is void-fired, not awaited).
    let resolveAlert: () => void = () => {};
    recordAlertMock.mockImplementation(
      () => new Promise<void>((resolve) => (resolveAlert = resolve)),
    );
    const start = Date.now();
    const err = await reserveTranscriptionBudget().catch((e: unknown) => e);
    expect(Date.now() - start).toBeLessThan(500);
    expect(err).toBeInstanceOf(AsrBudgetExhaustedError);
    resolveAlert();
  });
});
