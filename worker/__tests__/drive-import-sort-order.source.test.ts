/**
 * SOURCE guard: the Drive-watch poller's ScheduledPost create must set an
 * explicit `sortOrder`.
 *
 * THE DEFECT (production, 2026-08-02): the create at worker/index.ts omitted
 * `sortOrder`, so Prisma wrote the column's `@default(0)` — the "needs
 * backfill" sentinel (see lib/planner/sort-order.ts: `MIN_SORT_ORDER = 1`,
 * "sortOrder = 0 is the sentinel"). `sortOrder` is the planner's PRIMARY sort
 * key (`ORDER BY "sortOrder" DESC, …` — app/api/posts/route.ts), and every
 * other writer sets it explicitly at INITIAL_TOP_SORT_ORDER or Date.now()
 * scale, so a video delivered seconds ago rendered at the very bottom of its
 * column, under months-old work. Probe: 818 sentinel rows, 770 joined to a
 * Drive video, 224 created in the last 7 days.
 *
 * WHY A SOURCE ASSERTION. worker/index.ts registers BullMQ Workers and cron
 * schedules at module top level, so it cannot be imported into a test process
 * — the repo's worker suites either MIRROR its blocks or pin the shipped file
 * with regex guards (destructive-sweep-and-retry-log.source.test.ts,
 * app/api/admin/ultra/*\/__tests__/lock-order.source.test.ts). A mirror would
 * prove nothing here: the defect IS a missing key in the shipped literal.
 *
 * The API-side twin of this writer (app/api/videos/from-drive-batch) is
 * covered behaviourally by
 * app/api/videos/from-drive-batch/__tests__/sort-order-sentinel.test.ts.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const WORKER_PATH = path.resolve(__dirname, "..", "index.ts");
const raw = readFileSync(WORKER_PATH, "utf8");

/** Source with comment lines stripped, so a guard can never pass on prose. */
const code = raw
  .split("\n")
  .filter((line) => {
    const t = line.trim();
    return (
      !t.startsWith("//") &&
      !t.startsWith("*") &&
      !t.startsWith("/*") &&
      !t.startsWith("/**")
    );
  })
  .join("\n");

describe("Drive-watch import — no sortOrder=0 sentinel", () => {
  it("sets an explicit sortOrder in the poller's ScheduledPost create", () => {
    const idx = code.indexOf("tx.scheduledPost.create(");
    expect(idx, "the drive-watch import create moved or was renamed").toBeGreaterThan(-1);
    // The `data: { … }` literal is short; 800 chars comfortably covers it and
    // stops well before the sibling postTarget.createMany.
    const block = code.slice(idx, idx + 800);
    expect(block).toMatch(/sortOrder:\s*INITIAL_TOP_SORT_ORDER/);
  });

  it("imports INITIAL_TOP_SORT_ORDER rather than hard-coding a magic number", () => {
    expect(code).toMatch(
      /import\s*\{[^}]*INITIAL_TOP_SORT_ORDER[^}]*\}\s*from\s*"@\/lib\/planner\/sort-order"/,
    );
  });

  it("derives a DISTINCT sortOrder per file in one poll", () => {
    // A single poll can deliver several files; stacking them all on one value
    // makes their relative order fall through to the scheduledAt/id tiebreaks
    // instead of the import order.
    const idx = code.indexOf("tx.scheduledPost.create(");
    const block = code.slice(idx, idx + 800);
    expect(block).toMatch(/sortOrder:\s*INITIAL_TOP_SORT_ORDER\s*\+\s*fileIndex/);
    expect(code).toMatch(/for\s*\(const\s*\[\s*fileIndex\s*,\s*file\s*\]\s*of\s*files\.entries\(\)\)/);
  });
});
