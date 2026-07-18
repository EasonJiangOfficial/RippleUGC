/**
 * lib/usage/meter.ts — meterUsage atomic upsert-increment + fail-open
 * contract. Prisma mocked so we assert exact upsert shapes without a DB.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    usageMonthly: {
      upsert: vi.fn(),
    },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  meterUsage,
  monthStartUtc,
  getMeterHealth,
  resetMeterHealth,
} from "@/lib/usage/meter";

beforeEach(() => {
  vi.clearAllMocks();
  resetMeterHealth();
});

describe("monthStartUtc", () => {
  it("truncates any day/time within a month to first-of-month UTC midnight", () => {
    const d = new Date(Date.UTC(2026, 6, 17, 23, 59, 59)); // 2026-07-17T23:59:59Z
    expect(monthStartUtc(d).toISOString()).toBe("2026-07-01T00:00:00.000Z");
  });

  it("a call at the exact month boundary (00:00:00.000 on the 1st) stays in that month", () => {
    const d = new Date(Date.UTC(2026, 7, 1, 0, 0, 0, 0)); // 2026-08-01T00:00:00.000Z
    expect(monthStartUtc(d).toISOString()).toBe("2026-08-01T00:00:00.000Z");
  });

  it("a call one millisecond before the boundary stays in the PRIOR month", () => {
    const d = new Date(Date.UTC(2026, 7, 1, 0, 0, 0, 0) - 1); // 2026-07-31T23:59:59.999Z
    expect(monthStartUtc(d).toISOString()).toBe("2026-07-01T00:00:00.000Z");
  });
});

describe("meterUsage — happy path (atomic upsert-increment)", () => {
  it("upserts on the full composite unique key with quantity as a BigInt increment", async () => {
    prismaMock.usageMonthly.upsert.mockResolvedValueOnce({});
    const occurredAt = new Date(Date.UTC(2026, 6, 17, 12, 0, 0));

    const result = await meterUsage({
      attributionKey: "user:abc",
      userId: "abc",
      occurredAt,
      provider: "openai",
      operation: "chat",
      model: "gpt-4o-mini",
      unit: "input_token",
      quantity: 250,
    });

    expect(result).toEqual({ ok: true });
    expect(prismaMock.usageMonthly.upsert).toHaveBeenCalledWith({
      where: {
        attributionKey_month_provider_operation_model_unit: {
          attributionKey: "user:abc",
          month: new Date(Date.UTC(2026, 6, 1)),
          provider: "openai",
          operation: "chat",
          model: "gpt-4o-mini",
          unit: "input_token",
        },
      },
      create: {
        attributionKey: "user:abc",
        userId: "abc",
        month: new Date(Date.UTC(2026, 6, 1)),
        provider: "openai",
        operation: "chat",
        model: "gpt-4o-mini",
        unit: "input_token",
        quantity: BigInt(250),
        estimatedQty: false,
      },
      update: {
        // INCREMENT, never a bare set/overwrite — this is the whole point of
        // the atomic-upsert contract (concurrent callers must both land).
        quantity: { increment: BigInt(250) },
      },
    });
  });

  it("defaults model to '' when omitted (unit-priced ops like ASR/email/actor-run)", async () => {
    prismaMock.usageMonthly.upsert.mockResolvedValueOnce({});

    await meterUsage({
      attributionKey: "system:fb-metrics",
      occurredAt: new Date(),
      provider: "apify",
      operation: "actor-run",
      unit: "run",
      quantity: 1,
    });

    const call = prismaMock.usageMonthly.upsert.mock.calls[0][0];
    expect(call.create.model).toBe("");
    expect(call.create.userId).toBeNull();
  });

  it("estimatedQty:true on the create sets it; a later estimated increment OR's it onto an existing update", async () => {
    prismaMock.usageMonthly.upsert.mockResolvedValueOnce({});
    await meterUsage({
      attributionKey: "user:x",
      occurredAt: new Date(),
      provider: "groq",
      operation: "asr",
      model: "whisper-large-v3-turbo",
      unit: "audio_second",
      quantity: 10,
      estimatedQty: true,
    });
    const call = prismaMock.usageMonthly.upsert.mock.calls[0][0];
    expect(call.create.estimatedQty).toBe(true);
    expect(call.update.estimatedQty).toBe(true);
  });

  it("a NON-estimated call's update does NOT include estimatedQty — never clears a prior estimate flag back to false", async () => {
    prismaMock.usageMonthly.upsert.mockResolvedValueOnce({});
    await meterUsage({
      attributionKey: "user:x",
      occurredAt: new Date(),
      provider: "groq",
      operation: "asr",
      model: "whisper-large-v3-turbo",
      unit: "audio_second",
      quantity: 10,
      estimatedQty: false,
    });
    const call = prismaMock.usageMonthly.upsert.mock.calls[0][0];
    expect(call.update).not.toHaveProperty("estimatedQty");
  });

  it("accepts a bigint quantity directly (e.g. a huge token count)", async () => {
    prismaMock.usageMonthly.upsert.mockResolvedValueOnce({});
    await meterUsage({
      attributionKey: "user:x",
      occurredAt: new Date(),
      provider: "openai",
      operation: "chat",
      unit: "input_token",
      quantity: BigInt("9007199254740993"), // > Number.MAX_SAFE_INTEGER
    });
    const call = prismaMock.usageMonthly.upsert.mock.calls[0][0];
    expect(call.create.quantity).toBe(BigInt("9007199254740993"));
  });
});

describe("meterUsage — fail-open contract (NEVER throws into the caller)", () => {
  it("a DB error is caught, logged to the health counter, and resolves {ok:false} — never rejects", async () => {
    prismaMock.usageMonthly.upsert.mockRejectedValueOnce(new Error("connection refused"));

    await expect(
      meterUsage({
        attributionKey: "user:x",
        occurredAt: new Date(),
        provider: "openai",
        operation: "chat",
        unit: "input_token",
        quantity: 1,
      }),
    ).resolves.toEqual({ ok: false, error: "connection refused" });

    const health = getMeterHealth();
    expect(health.failureCount).toBe(1);
    expect(health.lastError).toBe("connection refused");
    expect(health.lastFailureAt).toBeInstanceOf(Date);
  });

  it("accumulates failureCount across multiple failures", async () => {
    prismaMock.usageMonthly.upsert.mockRejectedValue(new Error("boom"));
    await meterUsage({
      attributionKey: "user:x",
      occurredAt: new Date(),
      provider: "openai",
      operation: "chat",
      unit: "input_token",
      quantity: 1,
    });
    await meterUsage({
      attributionKey: "user:x",
      occurredAt: new Date(),
      provider: "openai",
      operation: "chat",
      unit: "input_token",
      quantity: 1,
    });
    expect(getMeterHealth().failureCount).toBe(2);
  });

  it("a negative quantity is rejected WITHOUT ever calling upsert, and never throws", async () => {
    const result = await meterUsage({
      attributionKey: "user:x",
      occurredAt: new Date(),
      provider: "openai",
      operation: "chat",
      unit: "input_token",
      quantity: -5,
    });
    expect(result.ok).toBe(false);
    expect(prismaMock.usageMonthly.upsert).not.toHaveBeenCalled();
    expect(getMeterHealth().failureCount).toBe(1);
  });

  it("a NEGATIVE BIGINT quantity (-1n) is rejected WITHOUT calling upsert, health++ (S2 regression: the bigint branch used to compare -1n against itself, always false, so it booked increment:-1n)", async () => {
    const result = await meterUsage({
      attributionKey: "user:x",
      occurredAt: new Date(),
      provider: "openai",
      operation: "chat",
      unit: "input_token",
      quantity: BigInt(-1),
    });
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toBe("quantity must be non-negative");
    expect(prismaMock.usageMonthly.upsert).not.toHaveBeenCalled();
    expect(getMeterHealth().failureCount).toBe(1);
  });

  it("a large negative bigint (well beyond -MAX_SAFE_INTEGER) is also rejected without calling upsert", async () => {
    const result = await meterUsage({
      attributionKey: "user:x",
      occurredAt: new Date(),
      provider: "openai",
      operation: "chat",
      unit: "input_token",
      quantity: BigInt("-9007199254740993"),
    });
    expect(result.ok).toBe(false);
    expect(prismaMock.usageMonthly.upsert).not.toHaveBeenCalled();
  });

  it("a ZERO bigint (0n) is ALLOWED as a no-op and books increment:0n (non-negative contract permits 0)", async () => {
    prismaMock.usageMonthly.upsert.mockResolvedValueOnce({});
    const result = await meterUsage({
      attributionKey: "user:x",
      occurredAt: new Date(Date.UTC(2026, 6, 17)),
      provider: "openai",
      operation: "chat",
      model: "gpt-4o-mini",
      unit: "input_token",
      quantity: BigInt(0),
    });
    expect(result).toEqual({ ok: true });
    const call = prismaMock.usageMonthly.upsert.mock.calls[0][0];
    expect(call.create.quantity).toBe(BigInt(0));
    expect(call.update.quantity).toEqual({ increment: BigInt(0) });
    expect(getMeterHealth().failureCount).toBe(0);
  });

  it("a non-integer quantity is rejected without calling upsert", async () => {
    const result = await meterUsage({
      attributionKey: "user:x",
      occurredAt: new Date(),
      provider: "openai",
      operation: "chat",
      unit: "input_token",
      quantity: 1.5,
    });
    expect(result.ok).toBe(false);
    expect(prismaMock.usageMonthly.upsert).not.toHaveBeenCalled();
  });

  it("an invalid occurredAt (not a Date / NaN) is rejected without calling upsert", async () => {
    const result = await meterUsage({
      attributionKey: "user:x",
      occurredAt: new Date(NaN),
      provider: "openai",
      operation: "chat",
      unit: "input_token",
      quantity: 1,
    });
    expect(result.ok).toBe(false);
    expect(prismaMock.usageMonthly.upsert).not.toHaveBeenCalled();
  });

  it("a missing required string field (empty attributionKey) is rejected without calling upsert", async () => {
    const result = await meterUsage({
      attributionKey: "",
      occurredAt: new Date(),
      provider: "openai",
      operation: "chat",
      unit: "input_token",
      quantity: 1,
    });
    expect(result.ok).toBe(false);
    expect(prismaMock.usageMonthly.upsert).not.toHaveBeenCalled();
  });
});

describe("getMeterHealth / resetMeterHealth", () => {
  it("starts at zero failures", () => {
    expect(getMeterHealth()).toEqual({ failureCount: 0, lastError: null, lastFailureAt: null });
  });

  it("resetMeterHealth clears accumulated failures (test isolation)", async () => {
    prismaMock.usageMonthly.upsert.mockRejectedValueOnce(new Error("x"));
    await meterUsage({
      attributionKey: "user:x",
      occurredAt: new Date(),
      provider: "openai",
      operation: "chat",
      unit: "input_token",
      quantity: 1,
    });
    expect(getMeterHealth().failureCount).toBe(1);
    resetMeterHealth();
    expect(getMeterHealth().failureCount).toBe(0);
  });

  it("returns a snapshot copy, not a live reference (mutating the return value doesn't corrupt internal state)", () => {
    const snapshot = getMeterHealth() as { failureCount: number };
    snapshot.failureCount = 999;
    expect(getMeterHealth().failureCount).toBe(0);
  });
});
