/**
 * Codex F4/F5(a) + fix-round H (F7): the wise-batch-payouts worker MUST run at
 * concurrency 1 PER PROCESS.
 *
 * The batch's all-or-nothing balance pre-flight is a check-then-drain against the
 * brand's SHARED Wise balance; two same-brand batches in parallel could both pass
 * the check and over-draw, partially paying a cycle. Pinning the worker to
 * concurrency 1 serialises the queue WITHIN a single worker process — it does NOT
 * prove GLOBAL serialisation, because the worker admits up to 3 concurrent PROCESSES
 * (worker/index.ts). The cross-PROCESS balance race is therefore best-effort here;
 * it is overdraw-protected downstream by Wise itself, which atomically REJECTS a
 * fund call that would exceed the balance ({status:"REJECTED",
 * errorCode:"transfer.insufficient_funds"}) — so no money is over-drawn, but this
 * pin is not a global mutual-exclusion guarantee. (See the run-ledger CONCERN:
 * cross-process Wise-spend atomicity is not enforced by an app-level lock.)
 * Source-scanned (the worker constructs real BullMQ workers on import, so we assert
 * against the file text — same approach as worker-role-wiring.test.ts). If this
 * fails because the value was raised, DON'T bump the test — re-establish why
 * parallelism is safe first.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const WORKER_INDEX_PATH = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "worker",
  "index.ts",
);
const src = readFileSync(WORKER_INDEX_PATH, "utf8");

/** Text of the `new Worker<WiseBatchJobData>( ... )` construction block. */
function wiseBatchWorkerBlock(): string {
  const start = src.indexOf("new Worker<WiseBatchJobData>(");
  expect(start).toBeGreaterThanOrEqual(0);
  // The construction ends at the `) : null;` that closes the roles-gated ternary.
  const end = src.indexOf(") : null;", start);
  expect(end).toBeGreaterThan(start);
  return src.slice(start, end);
}

describe("worker/index.ts — wise-batch-payouts concurrency", () => {
  it("is pinned to concurrency 1 (PER-PROCESS serialization — NOT global; cross-process overdraw is caught by Wise's atomic REJECT, not this pin)", () => {
    const block = wiseBatchWorkerBlock();
    expect(block).toContain("wise-batch-payouts");
    expect(block).toMatch(/concurrency:\s*1\b/);
    expect(block).not.toMatch(/concurrency:\s*3\b/);
  });
});
