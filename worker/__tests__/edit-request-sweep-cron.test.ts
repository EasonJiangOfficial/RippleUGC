/**
 * Static-source contract for the Q14 timeout sweep's cron registration.
 *
 * Pattern from `auto-pay-cycles-cron.test.ts` / `no-auto-creative-phase.test.ts`:
 * `worker/index.ts` has top-level side effects (it connects Redis, registers
 * every cron, and starts listening) so it cannot be imported under vitest. The
 * registration is therefore asserted against its SOURCE.
 *
 * ═══ WHY THIS IS NOT A COSMETIC TEST ═══════════════════════════════════════
 * `lib/editor/request-sweep.ts` is 258 lines of correct, tested logic that does
 * NOTHING unless something calls it on a timer — and it is the only thing that
 * ever gives a creator their 4 credits back (Q14: "auto-refund on timeout, both
 * cases"). An unregistered sweep is indistinguishable from a working one in
 * every unit test of the sweep itself, and the failure mode is silent: requests
 * simply sit AVAILABLE forever with the creator's credits spent. This asserts
 * the wiring that the sweep's own tests structurally cannot.
 *
 * Contract:
 *   1. A cron is registered that calls `sweepEditRequestTimeouts`.
 *   2. It runs under a Redis cron lock, because it MOVES MONEY — two workers
 *      ticking at once must not both drive the same row.
 *   3. It is gated to the `housekeeping` role, like every other sweep.
 *   4. The worker imports the sweep from the lib, and NEVER re-implements a
 *      refund of its own.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const WORKER_INDEX_PATH = path.resolve(__dirname, "..", "index.ts");
const src = readFileSync(WORKER_INDEX_PATH, "utf8");

/** The registration block: from the lock name to the next cron registration. */
function sweepBlock(): string {
  const start = src.indexOf('safeWithCronLock("edit-request-timeout-sweep"');
  expect(start, "the edit-request-timeout-sweep lock is not registered at all").toBeGreaterThan(-1);
  const next = src.indexOf("cron.schedule", start);
  return src.slice(start, next === -1 ? src.length : next);
}

describe("worker — the Q14 edit-request timeout sweep is REGISTERED", () => {
  it("imports the sweep from lib/editor/request-sweep", () => {
    expect(src).toContain(
      'import { sweepEditRequestTimeouts } from "@/lib/editor/request-sweep"',
    );
  });

  it("actually CALLS sweepEditRequestTimeouts inside the cron body", () => {
    expect(sweepBlock()).toContain("await sweepEditRequestTimeouts()");
  });

  it("runs under a Redis cron lock — it moves money, so ticks must not overlap", () => {
    // The lock name and the schedule must belong to the SAME block.
    const lockIdx = src.indexOf('safeWithCronLock("edit-request-timeout-sweep"');
    const scheduleIdx = src.lastIndexOf("cron.schedule(", lockIdx);
    expect(scheduleIdx).toBeGreaterThan(-1);
    const block = src.slice(scheduleIdx, lockIdx + 80);
    expect(block).toMatch(/cron\.schedule\("\*\/\d+ \* \* \* \*"/);
    expect(block).toContain('safeWithCronLock("edit-request-timeout-sweep"');
  });

  it("is gated to the housekeeping role, like every other sweep", () => {
    const lockIdx = src.indexOf('safeWithCronLock("edit-request-timeout-sweep"');
    const scheduleIdx = src.lastIndexOf("cron.schedule(", lockIdx);
    // The `if (roles.has(...))` guard immediately precedes the schedule call.
    const guard = src.slice(Math.max(0, scheduleIdx - 60), scheduleIdx);
    expect(guard).toContain('roles.has("housekeeping")');
  });

  it("NEVER hand-rolls a refund: the worker owns no credit give-back of its own", () => {
    const block = sweepBlock();
    // The sweep refunds through lib/credits' `refundCredits`, whose
    // per-reference ledger bound is what makes a retry safe. A `creditAccount`
    // or `creditLedgerEntry` write here would bypass it.
    expect(block).not.toContain("creditLedgerEntry");
    expect(block).not.toContain("creditAccount");
    expect(block).not.toContain("refundCredits");
  });
});
