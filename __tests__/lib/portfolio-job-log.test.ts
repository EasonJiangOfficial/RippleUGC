/**
 * Unit tests for the batched portfolio job logger.
 *
 * Prisma is mocked so we can verify the batching contract without touching
 * the real database. Key invariants under test:
 *   1. Empty/whitespace lines are dropped (don't pollute the log table).
 *   2. Oversized messages are truncated, not silently dropped.
 *   3. A batch of >=25 rows triggers an immediate flush.
 *   4. `close()` always flushes the trailing buffer.
 *   5. A failing DB write is swallowed (logging never crashes the worker).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock the Prisma singleton — capture every createMany call.
const createManyMock = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    portfolioJobLog: {
      createMany: (args: unknown) => createManyMock(args),
    },
  },
}));

// Import AFTER the mock so the module picks up the stub.
import { createJobLogger } from "@/lib/portfolio/job-log";

describe("createJobLogger — write path", () => {
  beforeEach(() => {
    createManyMock.mockReset();
    createManyMock.mockResolvedValue({ count: 0 });
  });

  afterEach(() => {
    // Nothing — using real timers throughout; each test closes its own logger.
  });

  it("persists exactly one row per non-empty line", async () => {
    const logger = createJobLogger("job_test_1");
    logger.info("hello world");
    logger.stdout("npm install starting");
    await logger.close();

    expect(createManyMock).toHaveBeenCalled();
    const allRows: { level: string; message: string }[] =
      createManyMock.mock.calls.flatMap(
        (c: unknown[]) =>
          (c[0] as { data: { level: string; message: string }[] }).data,
      );
    expect(allRows.length).toBe(2);
    expect(allRows[0]).toMatchObject({
      portfolioJobId: "job_test_1",
      level: "INFO",
      message: "hello world",
    });
    expect(allRows[1]).toMatchObject({
      portfolioJobId: "job_test_1",
      level: "STDOUT",
      message: "npm install starting",
    });
  });

  it("drops empty / whitespace-only lines", async () => {
    const logger = createJobLogger("job_test_2");
    logger.stdout("");
    logger.stdout("   ");
    logger.stdout("\n");
    logger.stdout("real line");
    await logger.close();

    const allRows: { level: string; message: string }[] =
      createManyMock.mock.calls.flatMap(
        (c: unknown[]) =>
          (c[0] as { data: { level: string; message: string }[] }).data,
      );
    expect(allRows.length).toBe(1);
    expect(allRows[0].message).toBe("real line");
  });

  it("truncates oversized messages to ~8 KB with a marker", async () => {
    const logger = createJobLogger("job_test_3");
    logger.stdout("x".repeat(20 * 1024));
    await logger.close();

    const allRows: { level: string; message: string }[] =
      createManyMock.mock.calls.flatMap(
        (c: unknown[]) =>
          (c[0] as { data: { level: string; message: string }[] }).data,
      );
    expect(allRows.length).toBe(1);
    expect(allRows[0].message.endsWith("…[truncated]")).toBe(true);
    // Slightly larger than 8 KB because of the marker suffix.
    expect(allRows[0].message.length).toBeLessThan(8 * 1024 + 64);
  });

  it("respects the BYTE cap on multibyte UTF-8 input (not just char count)", async () => {
    const logger = createJobLogger("job_test_3b");
    // 4-byte emoji × 4096 ≈ 16 KB even though char length is 4096. The old
    // .slice(0, 8192) implementation would have let multibyte input slip
    // past — this test pins down the Buffer.byteLength fix.
    logger.stdout("🚀".repeat(4096));
    await logger.close();

    const allRows: { level: string; message: string }[] =
      createManyMock.mock.calls.flatMap(
        (c: unknown[]) =>
          (c[0] as { data: { level: string; message: string }[] }).data,
      );
    expect(allRows.length).toBe(1);
    // Final message bytes must be at or under the cap (plus the marker).
    const msg = allRows[0].message.replace(/…\[truncated]$/, "");
    expect(Buffer.byteLength(msg, "utf8")).toBeLessThanOrEqual(8 * 1024);
  });

  it("flushes immediately when the batch reaches 25 rows", async () => {
    const logger = createJobLogger("job_test_4");
    // 25 distinct lines should trigger an in-batch flush.
    for (let i = 0; i < 25; i++) logger.stdout(`line ${i}`);
    // Drain the pending flush chain — no fake timers needed because the
    // 25-row threshold schedules its own flush microtask immediately.
    await logger.flush();
    expect(createManyMock).toHaveBeenCalled();
    await logger.close();
    const allRows: { level: string; message: string }[] =
      createManyMock.mock.calls.flatMap(
        (c: unknown[]) =>
          (c[0] as { data: { level: string; message: string }[] }).data,
      );
    expect(allRows.length).toBe(25);
  });

  it("close() flushes a trailing partial batch", async () => {
    const logger = createJobLogger("job_test_5");
    logger.info("only line");
    await logger.close();
    const allRows: { level: string; message: string }[] =
      createManyMock.mock.calls.flatMap(
        (c: unknown[]) =>
          (c[0] as { data: { level: string; message: string }[] }).data,
      );
    expect(allRows.length).toBe(1);
  });

  it("swallows a DB write failure (logging is best-effort)", async () => {
    createManyMock.mockRejectedValueOnce(new Error("connection reset"));
    const logger = createJobLogger("job_test_6");
    logger.info("attempt 1");
    // Must not throw.
    await expect(logger.close()).resolves.toBeUndefined();
  });

  it("retries a transient flush failure before giving up", async () => {
    // First two calls fail, third succeeds — the logger should retry within
    // its FLUSH_RETRIES=2 budget instead of permanently dropping the batch.
    createManyMock
      .mockRejectedValueOnce(new Error("transient 1"))
      .mockRejectedValueOnce(new Error("transient 2"))
      .mockResolvedValueOnce({ count: 1 });
    const logger = createJobLogger("job_test_8");
    logger.info("must land");
    await logger.close();
    // 3 calls total: 2 failures + 1 successful retry.
    expect(createManyMock).toHaveBeenCalledTimes(3);
  });

  it("preserves all 6 supported levels", async () => {
    const logger = createJobLogger("job_test_7");
    logger.info("i");
    logger.warn("w");
    logger.error("e");
    logger.phase("p");
    logger.stdout("o");
    logger.stderr("r");
    await logger.close();

    const levels: string[] = createManyMock.mock.calls
      .flatMap(
        (c: unknown[]) => (c[0] as { data: { level: string }[] }).data,
      )
      .map((d) => d.level);
    expect(levels).toEqual([
      "INFO",
      "WARN",
      "ERROR",
      "PHASE",
      "STDOUT",
      "STDERR",
    ]);
  });
});
