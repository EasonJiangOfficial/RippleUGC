import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { makeTestPrisma, truncate } from "./db";
import { createBrandUser } from "./fixtures";

/**
 * CP-A real-Postgres proof for lib/usage/meter.ts's atomic upsert-increment
 * contract (cost-dashboard design doc test plan: "concurrent meters both
 * land (CP-A real-PG harness)").
 *
 * `meterUsage` itself imports the `@/lib/prisma` app singleton (which binds
 * to whatever DATABASE_URL is in the ambient env at import time) — per this
 * repo's existing integration convention (see
 * pay-cycle-atomic-claim.integration.test.ts), this file does NOT import it
 * directly. Instead `atomicMeterUpsert` below reproduces meter.ts's EXACT
 * upsert shape (same unique key, same `{ increment }` update, same
 * estimatedQty OR-in-only-when-true rule) against a PrismaClient explicitly
 * bound to the disposable test DB via `makeTestPrisma()` — the same
 * discipline every other file in this directory uses so a real-DB test can
 * never accidentally touch prod. meter.ts's OWN validation / fail-open /
 * health-counter wrapper is covered by the mocked unit suite
 * (lib/usage/__tests__/meter.test.ts); this file's job is proving the
 * UNDERLYING upsert is genuinely concurrency-safe on real Postgres, which a
 * mocked Prisma client cannot prove (a mock can't serialize on a row lock).
 */

const prisma = makeTestPrisma();
const TABLES = ["UsageMonthly", "User"] as const;

interface MeterCall {
  attributionKey: string;
  userId: string | null;
  month: Date;
  provider: string;
  operation: string;
  model: string;
  unit: string;
  quantity: bigint;
  estimatedQty?: boolean;
}

/** Mirrors lib/usage/meter.ts's meterUsage upsert shape exactly. */
async function atomicMeterUpsert(client: PrismaClient, call: MeterCall): Promise<void> {
  await client.usageMonthly.upsert({
    where: {
      attributionKey_month_provider_operation_model_unit: {
        attributionKey: call.attributionKey,
        month: call.month,
        provider: call.provider,
        operation: call.operation,
        model: call.model,
        unit: call.unit,
      },
    },
    create: {
      attributionKey: call.attributionKey,
      userId: call.userId,
      month: call.month,
      provider: call.provider,
      operation: call.operation,
      model: call.model,
      unit: call.unit,
      quantity: call.quantity,
      estimatedQty: call.estimatedQty ?? false,
    },
    update: {
      quantity: { increment: call.quantity },
      ...(call.estimatedQty ? { estimatedQty: true } : {}),
    },
  });
}

/**
 * BROKEN comparison: read-then-write "overwrite" instead of an atomic
 * increment. Two concurrent callers both read the pre-write quantity, then
 * both write their own total back — the second write clobbers the first's
 * contribution. This is the exact mutation the design doc's mutation-smoke
 * gate targets ("break increment->overwrite -> suite RED").
 */
async function brokenOverwriteMeter(client: PrismaClient, call: MeterCall): Promise<void> {
  const existing = await client.usageMonthly.findUnique({
    where: {
      attributionKey_month_provider_operation_model_unit: {
        attributionKey: call.attributionKey,
        month: call.month,
        provider: call.provider,
        operation: call.operation,
        model: call.model,
        unit: call.unit,
      },
    },
  });
  const newQuantity = (existing?.quantity ?? BigInt(0)) + call.quantity;
  await client.usageMonthly.upsert({
    where: {
      attributionKey_month_provider_operation_model_unit: {
        attributionKey: call.attributionKey,
        month: call.month,
        provider: call.provider,
        operation: call.operation,
        model: call.model,
        unit: call.unit,
      },
    },
    create: {
      attributionKey: call.attributionKey,
      userId: call.userId,
      month: call.month,
      provider: call.provider,
      operation: call.operation,
      model: call.model,
      unit: call.unit,
      quantity: call.quantity,
      estimatedQty: call.estimatedQty ?? false,
    },
    // BROKEN: sets the read-then-computed total instead of an atomic
    // increment — a race window exists between the read above and this write.
    update: { quantity: newQuantity },
  });
}

describe("UsageMonthly atomic meter upsert (real Postgres)", () => {
  let userId = "";
  const MONTH = new Date(Date.UTC(2026, 6, 1));

  beforeAll(async () => {
    await truncate(prisma, TABLES);
  });

  afterAll(async () => {
    await truncate(prisma, TABLES);
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await truncate(prisma, TABLES);
    const user = await createBrandUser(prisma);
    userId = user.id;
  });

  it("first write CREATES the row at the reported quantity", async () => {
    await atomicMeterUpsert(prisma, {
      attributionKey: `user:${userId}`,
      userId,
      month: MONTH,
      provider: "openai",
      operation: "chat",
      model: "gpt-4o-mini",
      unit: "input_token",
      quantity: BigInt(100),
    });
    const rows = await prisma.usageMonthly.findMany({ where: { userId } });
    expect(rows).toHaveLength(1);
    expect(rows[0].quantity).toBe(BigInt(100));
  });

  it("a SECOND sequential write INCREMENTS, never overwrites", async () => {
    const call = (quantity: bigint): MeterCall => ({
      attributionKey: `user:${userId}`,
      userId,
      month: MONTH,
      provider: "openai",
      operation: "chat",
      model: "gpt-4o-mini",
      unit: "input_token",
      quantity,
    });
    await atomicMeterUpsert(prisma, call(BigInt(100)));
    await atomicMeterUpsert(prisma, call(BigInt(50)));
    const row = await prisma.usageMonthly.findFirstOrThrow({ where: { userId } });
    expect(row.quantity).toBe(BigInt(150));
  });

  it("TWO CONCURRENT meters for the SAME key BOTH land — the sum is exact, no lost update", async () => {
    const call = (quantity: bigint): MeterCall => ({
      attributionKey: `user:${userId}`,
      userId,
      month: MONTH,
      provider: "groq",
      operation: "asr",
      model: "whisper-large-v3-turbo",
      unit: "audio_second",
      quantity,
    });
    // Fire both truly concurrently (no await between them) so Postgres has to
    // serialize on the row lock rather than the test accidentally sequencing them.
    await Promise.all([
      atomicMeterUpsert(prisma, call(BigInt(30))),
      atomicMeterUpsert(prisma, call(BigInt(45))),
    ]);
    const row = await prisma.usageMonthly.findFirstOrThrow({ where: { userId } });
    expect(row.quantity).toBe(BigInt(75)); // 30 + 45, NEITHER contribution lost
  });

  it("20 concurrent +1 meters for the same key all land — sum is exactly 20 (no torn/lost writes under real contention)", async () => {
    const call: MeterCall = {
      attributionKey: `user:${userId}`,
      userId,
      month: MONTH,
      provider: "apify",
      operation: "actor-run",
      model: "",
      unit: "run",
      quantity: BigInt(1),
    };
    await Promise.all(Array.from({ length: 20 }, () => atomicMeterUpsert(prisma, call)));
    const row = await prisma.usageMonthly.findFirstOrThrow({ where: { userId } });
    expect(row.quantity).toBe(BigInt(20));
  });

  it("MUTATION-SMOKE COMPARISON: the broken read-then-write 'overwrite' LOSES an update under real concurrency (proves the atomic version is load-bearing)", async () => {
    const call = (quantity: bigint): MeterCall => ({
      attributionKey: `user:${userId}`,
      userId,
      month: MONTH,
      provider: "email",
      operation: "send",
      model: "",
      unit: "send",
      quantity,
    });
    await Promise.all([
      brokenOverwriteMeter(prisma, call(BigInt(1))),
      brokenOverwriteMeter(prisma, call(BigInt(1))),
    ]);
    const row = await prisma.usageMonthly.findFirstOrThrow({ where: { userId } });
    // Both racers read quantity=0 before either wrote, so one write clobbers
    // the other: total lands at 1, NOT the correct 2. If this ever asserts 2,
    // the broken helper stopped being broken and this test should be revisited.
    expect(row.quantity).toBe(BigInt(1));
  });

  it("different (provider, operation, model, unit) dimensions for the SAME attributionKey+month create SEPARATE rows (composite key correctness)", async () => {
    await atomicMeterUpsert(prisma, {
      attributionKey: `user:${userId}`,
      userId,
      month: MONTH,
      provider: "openai",
      operation: "chat",
      model: "gpt-4o-mini",
      unit: "input_token",
      quantity: BigInt(10),
    });
    await atomicMeterUpsert(prisma, {
      attributionKey: `user:${userId}`,
      userId,
      month: MONTH,
      provider: "openai",
      operation: "chat",
      model: "gpt-4o-mini",
      unit: "output_token", // different unit -> different row
      quantity: BigInt(5),
    });
    const rows = await prisma.usageMonthly.findMany({ where: { userId }, orderBy: { unit: "asc" } });
    expect(rows).toHaveLength(2);
  });

  it("a system:* attributionKey never carries a userId FK (attribution isolation)", async () => {
    await atomicMeterUpsert(prisma, {
      attributionKey: "system:inspiration-embeddings",
      userId: null,
      month: MONTH,
      provider: "openai",
      operation: "embedding",
      model: "text-embedding-3-small",
      unit: "input_token",
      quantity: BigInt(500),
    });
    const row = await prisma.usageMonthly.findFirstOrThrow({
      where: { attributionKey: "system:inspiration-embeddings" },
    });
    expect(row.userId).toBeNull();
  });

  it("deleting the User SetNulls userId but RETAINS the historical row (attributionKey intact)", async () => {
    await atomicMeterUpsert(prisma, {
      attributionKey: `user:${userId}`,
      userId,
      month: MONTH,
      provider: "openai",
      operation: "chat",
      model: "gpt-4o-mini",
      unit: "input_token",
      quantity: BigInt(42),
    });
    await prisma.user.delete({ where: { id: userId } });
    const row = await prisma.usageMonthly.findFirstOrThrow({
      where: { attributionKey: `user:${userId}` },
    });
    expect(row.userId).toBeNull(); // FK cleared
    expect(row.attributionKey).toBe(`user:${userId}`); // history retained
    expect(row.quantity).toBe(BigInt(42)); // quantity untouched by the delete
  });

  it("month-boundary: two calls with occurredAt truncated into different months book to SEPARATE rows, never merged", async () => {
    const july = new Date(Date.UTC(2026, 6, 1));
    const august = new Date(Date.UTC(2026, 7, 1));
    await atomicMeterUpsert(prisma, {
      attributionKey: `user:${userId}`,
      userId,
      month: july,
      provider: "groq",
      operation: "asr",
      model: "whisper-large-v3-turbo",
      unit: "audio_second",
      quantity: BigInt(60),
    });
    await atomicMeterUpsert(prisma, {
      attributionKey: `user:${userId}`,
      userId,
      month: august,
      provider: "groq",
      operation: "asr",
      model: "whisper-large-v3-turbo",
      unit: "audio_second",
      quantity: BigInt(90),
    });
    const rows = await prisma.usageMonthly.findMany({ where: { userId }, orderBy: { month: "asc" } });
    expect(rows).toHaveLength(2);
    expect(rows[0].quantity).toBe(BigInt(60));
    expect(rows[1].quantity).toBe(BigInt(90));
  });
});
