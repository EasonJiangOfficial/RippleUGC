/**
 * Static-source contract for the auto pay-cycle creation cron (pattern from
 * no-auto-creative-phase.test.ts: worker/index.ts has top-level side effects
 * so it cannot be imported under vitest; we assert against its source).
 *
 * Contract:
 *  1. A daily cron is registered at 05:15 UTC under the safeWithCronLock
 *     name "auto-pay-cycles" (Redis-locked like every other cron).
 *  2. The cron body runs autoCreatePayCycles from lib/pay-cycle-service.
 *  3. CREATION ONLY — the worker NEVER closes pay cycles and never triggers
 *     payouts: no reference to closePayCycle anywhere in the worker source,
 *     so no Payment row can ever be created by this cron (closePayCycle is
 *     the only pay-cycle path that materialises Payments, and actual payouts
 *     are a separate manual brand action on top of that).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const WORKER_INDEX_PATH = path.resolve(__dirname, "..", "index.ts");

describe("worker — auto pay-cycle creation cron", () => {
  const src = readFileSync(WORKER_INDEX_PATH, "utf8");

  it("registers a daily 05:15 UTC cron under the auto-pay-cycles lock", () => {
    // The schedule line and the lock name must belong to the same block.
    const blockStart = src.indexOf('cron.schedule("15 5 * * *"');
    expect(blockStart).toBeGreaterThan(-1);
    const block = src.slice(blockStart, blockStart + 600);
    expect(block).toContain('safeWithCronLock("auto-pay-cycles"');
  });

  it("the cron body runs autoCreatePayCycles from lib/pay-cycle-service", () => {
    const blockStart = src.indexOf('safeWithCronLock("auto-pay-cycles"');
    expect(blockStart).toBeGreaterThan(-1);
    // Slice until the next cron registration so we only inspect this block.
    const nextCron = src.indexOf("cron.schedule", blockStart);
    const blockEnd = nextCron === -1 ? src.length : nextCron;
    const block = src.slice(blockStart, blockEnd);
    expect(block).toContain("autoCreatePayCycles");
    expect(block).toContain('@/lib/pay-cycle-service');
  });

  it("reports a heartbeat and records alerts on failure like every other cron", () => {
    const blockStart = src.indexOf('safeWithCronLock("auto-pay-cycles"');
    const nextCron = src.indexOf("cron.schedule", blockStart);
    const block = src.slice(blockStart, nextCron === -1 ? src.length : nextCron);
    expect(block).toContain('heartbeat(');
    expect(block).toContain("ALERT_SOURCES.CRON_AUTO_PAY_CYCLES");
  });

  it("NEVER closes cycles or pays anyone: closePayCycle is not referenced by the worker", () => {
    expect(src).not.toContain("closePayCycle");
  });
});
