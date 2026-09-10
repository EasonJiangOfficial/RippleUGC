import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { CRON_REGISTRY } from "@/lib/worker/cron-registry";
const source = readFileSync(path.resolve(__dirname, "../index.ts"), "utf8");
it("mounts one finite 15-minute housekeeping observer with graceful shutdown", () => {
  expect(CRON_REGISTRY["swello-status-sync"]).toEqual({ schedule: "*/15 * * * *", role: "housekeeping", maxGapMs: 2700000 });
  expect(source).toContain('const swelloStatusObserver = roles.has("housekeeping") ? createSwelloStatusObserver() : null;');
  expect(source).toContain('if (swelloStatusObserver) installRetryShutdown({ close: () => swelloStatusObserver.shutdown() });');
  // MOVED (2026-09-10), not weakened. This line used to pin the tick body
  // verbatim as `void swelloStatusObserver!.run().catch(() => { console.error(
  // "[swello-status-sync] observation tick failed"); });` — i.e. it pinned a
  // registration with NO heartbeat and NO safeWithCronLock. That is the shape
  // the outbox-visibility ruling overturned: a replica that never booted wrote
  // nothing, logged nothing and alerted nothing. Every invariant the old line
  // carried (housekeeping guard, `*/15 * * * *`, the observed cron name, the
  // single run site, graceful shutdown) is re-asserted below, plus the two the
  // new ruling adds.
  expect(source).toMatch(/if \(roles\.has\("housekeeping"\)\) cron\.schedule\("\*\/15 \* \* \* \*", \(\) => \{\s*void safeWithCronLock\("swello-status-sync-tick", 120_000, async \(\) => \{/);
  expect(source).toMatch(/await swelloStatusObserver!\.run\(\);[\s\S]{0,2000}?await heartbeat\("swello-status-sync", "ok", message, Date\.now\(\) - start\);[\s\S]{0,600}?\}, \{ name: "swello-status-sync" \}\);/);
  expect(source).toMatch(/catch \(error\) \{\s*console\.error\("\[swello-status-sync\] observation tick failed"\);[\s\S]{0,400}?heartbeat\(\s*"swello-status-sync",\s*"error",/);
  // ⚠️ NON-REENTRANCY. `withCronLock` acquires `SET lock:cron:<name> NX`, and
  // the observer's own body already runs inside
  // `withCronLock("swello-status-sync", 120_000, …)`. An outer lock under the
  // SAME name would hold that exact key, the inner acquire would return
  // `{ ran: false }` every tick, and the lane would go permanently dark with
  // no error anywhere — a skipped lock is by design not a failure. The `-tick`
  // suffix is what keeps the two keyspaces disjoint.
  expect(source).not.toContain('safeWithCronLock("swello-status-sync"');
  expect(source.match(/name: "swello-status-sync"/g)).toHaveLength(1);
  expect(source.match(/swelloStatusObserver!\.run\(/g)).toHaveLength(1);
});
