/**
 * Source guard: the hourly clip-retention sweep must record a heartbeat.
 *
 * This is a DESTRUCTIVE job — it deletes S3 bytes. Without a per-run record,
 * a sweep that silently stopped deleting is indistinguishable in the admin
 * panel from one that ran and found nothing to free. Both halves of the tick
 * are summarised into one heartbeat `message`, and the catch arm writes an
 * `error` heartbeat so a throwing tick cannot read as healthy silence.
 *
 * Source-level (not behavioural) for the same reason as
 * clip-retention-cron.source.test.ts: worker/index.ts cannot be imported in a
 * test — it registers crons, BullMQ workers and Redis clients at import time.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

import { STALE_THRESHOLDS } from "@/lib/worker-heartbeat";
import { HEARTBEAT_OWNER } from "@/lib/worker/roles";

const src = readFileSync(join(process.cwd(), "worker/index.ts"), "utf8");

/** The body of the `safeWithCronLock("clip-retention-sweep", ...)` callback. */
function sweepBlock(): string {
  const start = src.indexOf('safeWithCronLock("clip-retention-sweep"');
  expect(start).toBeGreaterThan(-1);
  // Widened 2026-09-06: the block grew a `recordAlert` on both the
  // `failed > 0` arm and the catch arm (a FRESH heartbeat that says `error` is
  // invisible to `checkHeartbeatStaleness`, which filters on `stale`), pushing
  // the heartbeat calls past a 3000-char window. This is the reading window,
  // not an assertion — every assertion below is unchanged.
  return src.slice(start, start + 8000);
}

describe("clip-retention-sweep heartbeat", () => {
  it("is a registered ServiceName with a staleness threshold", () => {
    expect(STALE_THRESHOLDS["clip-retention-sweep"]).toBeDefined();
  });

  it("has a HEARTBEAT_OWNER role, and it is the role that registers the cron", () => {
    // The cron sits behind `roles.has("housekeeping")` in worker/index.ts.
    expect(HEARTBEAT_OWNER["clip-retention-sweep"]).toBe("housekeeping");
  });

  it("allows for the hourly cadence plus missed ticks, and no more", () => {
    const t = STALE_THRESHOLDS["clip-retention-sweep"];
    expect(t).toBeGreaterThanOrEqual(2 * 60 * 60 * 1000);
    // A destructive sweep must not be allowed to go a whole day unnoticed.
    expect(t).toBeLessThanOrEqual(6 * 60 * 60 * 1000);
  });

  it("writes a success heartbeat carrying objects deleted and bytes freed", () => {
    const block = sweepBlock();
    expect(block).toContain('heartbeat(\n        "clip-retention-sweep"');
    expect(block).toMatch(/Deleted \$\{deleted\} object/);
    expect(block).toMatch(/freed \$\{formatFreedBytes\(freed\)\}/);
  });

  it("writes an error heartbeat from the catch arm", () => {
    const block = sweepBlock();
    const catchIdx = block.indexOf("catch (err)");
    expect(catchIdx).toBeGreaterThan(-1);
    expect(block.slice(catchIdx)).toContain('"clip-retention-sweep"');
    expect(block.slice(catchIdx)).toContain('"error"');
  });
});
