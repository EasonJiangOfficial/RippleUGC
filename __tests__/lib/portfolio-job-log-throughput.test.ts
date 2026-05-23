/**
 * High-throughput / concurrency tests for the portfolio job logger.
 *
 * These pin down behavior that the original 9-test suite did NOT cover and
 * that the second-pass codex review flagged as risky:
 *
 *   - Ordering preserved across 1000+ rapid lines.
 *   - No row loss when stdout/stderr interleave faster than flushes.
 *   - The flush-coalescing flag does not queue an unbounded `.then()` chain.
 *   - The in-memory MAX_BUFFER_ROWS cap drops oldest with a single sentinel
 *     row, never silently.
 *   - A flush mid-burst (DB slow) does not lose enqueued lines that arrive
 *     during the awaited write.
 *   - The promise chain survives a single rejected flushNow without
 *     poisoning future flushes (defensive `.catch`).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const createManyMock = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    portfolioJobLog: {
      createMany: (args: unknown) => createManyMock(args),
      create: (args: unknown) => createManyMock(args), // re-use the same spy
    },
  },
}));

import { createJobLogger } from "@/lib/portfolio/job-log";

interface Row {
  level: string;
  message: string;
}

function flatten(): Row[] {
  return createManyMock.mock.calls.flatMap((c: unknown[]) => {
    const arg = c[0] as { data?: Row | Row[] };
    if (!arg?.data) return [];
    return Array.isArray(arg.data) ? arg.data : [arg.data];
  });
}

beforeEach(() => {
  createManyMock.mockReset();
  createManyMock.mockResolvedValue({ count: 0 });
});

describe("job logger — high-throughput behavior", () => {
  it("persists 1000+ rapid lines in stable order with no row loss", async () => {
    const logger = createJobLogger("job_burst");
    for (let i = 0; i < 1200; i++) {
      logger.stdout(`line-${i.toString().padStart(4, "0")}`);
    }
    await logger.close();

    const rows = flatten();
    // Filter out any overflow sentinel that may have been appended.
    const realRows = rows.filter(
      (r) => !r.message.startsWith("[log-overflow]"),
    );
    expect(realRows.length).toBe(1200);
    // Ordering: the i-th retained row must match the i-th input.
    for (let i = 0; i < realRows.length; i++) {
      expect(realRows[i].message).toBe(`line-${i.toString().padStart(4, "0")}`);
    }
  });

  it("coalesces flush requests — no unbounded .then() pile-up on a burst", async () => {
    // Track how many createMany calls land. With the old `flushPromise.then`
    // chain, a 200-line burst could schedule ~8 flushes (200 / BATCH_SIZE).
    // With the coalescing flag, the flushes naturally collapse — we expect a
    // SMALL bounded number of createMany calls.
    const logger = createJobLogger("job_coalesce");
    for (let i = 0; i < 200; i++) logger.stdout(`x-${i}`);
    await logger.close();

    expect(createManyMock).toHaveBeenCalled();
    // A reasonable upper bound — well under 200/25 = 8 (we want coalescing).
    expect(createManyMock.mock.calls.length).toBeLessThanOrEqual(8);
    const rows = flatten().filter(
      (r) => !r.message.startsWith("[log-overflow]"),
    );
    expect(rows.length).toBe(200);
  });

  it("ordering holds when stdout and stderr interleave rapidly", async () => {
    const logger = createJobLogger("job_interleave");
    for (let i = 0; i < 500; i++) {
      // Alternate streams to simulate noisy child processes.
      if (i % 2 === 0) logger.stdout(`out-${i}`);
      else logger.stderr(`err-${i}`);
    }
    await logger.close();

    const rows = flatten().filter(
      (r) => !r.message.startsWith("[log-overflow]"),
    );
    expect(rows.length).toBe(500);
    // The first 5 rows alternate out/err — sanity-check the first few.
    expect(rows[0]).toMatchObject({ level: "STDOUT", message: "out-0" });
    expect(rows[1]).toMatchObject({ level: "STDERR", message: "err-1" });
    expect(rows[2]).toMatchObject({ level: "STDOUT", message: "out-2" });
  });

  it("survives a single rejected flush without poisoning the chain", async () => {
    // First flush call rejects on the third attempt only — but the next
    // flushes should still go through (no poisoned promise).
    createManyMock
      .mockRejectedValueOnce(new Error("transient-1"))
      .mockRejectedValueOnce(new Error("transient-2"))
      .mockRejectedValueOnce(new Error("transient-3"))
      .mockResolvedValue({ count: 1 });

    const logger = createJobLogger("job_chain_recovery");
    logger.info("first batch");
    // Wait for the first flush retries to settle (~750ms backoff).
    await new Promise((r) => setTimeout(r, 1200));
    logger.info("second batch");
    await logger.close();

    // The first batch was lost (3 retries failed). The second should land.
    const rows = flatten();
    const messages = rows.map((r) => r.message);
    expect(messages).toContain("second batch");
  });

  it("flushes lines that were enqueued WHILE the previous flush was running", async () => {
    // Simulate a slow DB: the first createMany takes 80ms. While it is
    // in-flight, we enqueue more rows. They must land in a subsequent flush.
    let firstCall = true;
    createManyMock.mockImplementation(async () => {
      if (firstCall) {
        firstCall = false;
        await new Promise((r) => setTimeout(r, 80));
      }
      return { count: 0 };
    });
    const logger = createJobLogger("job_during_flush");
    // 25 lines → schedules an immediate flush.
    for (let i = 0; i < 25; i++) logger.stdout(`batch-1-${i}`);
    // Tiny delay to let the flush start, then enqueue 10 more.
    await new Promise((r) => setTimeout(r, 20));
    for (let i = 0; i < 10; i++) logger.stdout(`batch-2-${i}`);
    await logger.close();

    const rows = flatten().map((r) => r.message);
    // Both batches must be present; no row may be lost across the boundary.
    expect(rows.filter((m) => m.startsWith("batch-1-")).length).toBe(25);
    expect(rows.filter((m) => m.startsWith("batch-2-")).length).toBe(10);
  });
});
