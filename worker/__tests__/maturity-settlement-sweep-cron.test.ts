/**
 * Static-source contract for the maturity-settlement-sweep cron (pattern from
 * auto-pay-cycles-cron.test.ts: worker/index.ts has top-level side effects so
 * it cannot be imported under vitest; we assert against its source).
 *
 * Contract:
 *  1. A daily cron is registered at 05:20 UTC under the safeWithCronLock
 *     name "maturity-settlement-sweep" (Redis-locked like every other cron),
 *     gated on roles.has("housekeeping") like the rest of the housekeeping
 *     family (escrow-reconcile, escrow-deposit-release, etc.).
 *  2. The cron body runs sweepMaturitySettlements from lib/pay-cycle-service.
 *  3. It reports a heartbeat and records an ERROR alert under
 *     ALERT_SOURCES.CRON_MATURITY_SETTLEMENT on an unhandled failure, like
 *     every other cron.
 *  4. SWEEP ONLY — the worker's cron NEVER settles/moves money itself:
 *     settleCycleMaturity (the money-moving, escrow-reserving function) is
 *     not referenced anywhere in this cron's own block. sweepMaturitySettlements
 *     only recomputes the delta and flips PENDING -> READY/SKIPPED; the actual
 *     settle is a separate brand-initiated action
 *     (app/api/brand/pay-cycles/[id]/maturity-settle/route.ts).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const WORKER_INDEX_PATH = path.resolve(__dirname, "..", "index.ts");

function cronBlock(src: string, lockName: string): string {
  const blockStart = src.indexOf(`safeWithCronLock("${lockName}"`);
  expect(blockStart).toBeGreaterThan(-1);
  const nextCron = src.indexOf("cron.schedule", blockStart);
  return src.slice(blockStart, nextCron === -1 ? src.length : nextCron);
}

describe("worker — maturity settlement sweep cron", () => {
  const src = readFileSync(WORKER_INDEX_PATH, "utf8");

  it("registers a daily 05:20 UTC cron, gated on roles.has(\"housekeeping\"), under the maturity-settlement-sweep lock", () => {
    const scheduleIdx = src.indexOf('cron.schedule("20 5 * * *"');
    expect(scheduleIdx).toBeGreaterThan(-1);
    // The gate must be on the same line as (or immediately preceding) the
    // schedule call, matching the file's own `if (roles.has(...)) cron.schedule(`
    // one-line convention used by every other housekeeping cron.
    const linePrefix = src.slice(Math.max(0, scheduleIdx - 80), scheduleIdx);
    expect(linePrefix).toContain('roles.has("housekeeping")');

    const block = src.slice(scheduleIdx, scheduleIdx + 600);
    expect(block).toContain('safeWithCronLock("maturity-settlement-sweep"');
  });

  it("the cron body runs sweepMaturitySettlements from lib/pay-cycle-service", () => {
    const block = cronBlock(src, "maturity-settlement-sweep");
    expect(block).toContain("sweepMaturitySettlements");
    expect(block).toContain("@/lib/pay-cycle-service");
  });

  it("reports a heartbeat and records an ERROR alert under CRON_MATURITY_SETTLEMENT on failure", () => {
    const block = cronBlock(src, "maturity-settlement-sweep");
    expect(block).toContain("heartbeat(");
    expect(block).toContain("ALERT_SOURCES.CRON_MATURITY_SETTLEMENT");
  });

  it("SWEEP ONLY: settleCycleMaturity (the money-moving settle) is never referenced in this cron's own block", () => {
    const block = cronBlock(src, "maturity-settlement-sweep");
    expect(block).not.toContain("settleCycleMaturity");
  });
});
