/**
 * worker/__tests__/sheet-handoff-writeback-wiring.source.test.ts
 *
 * SOURCE guards over the REAL worker/index.ts for the staff-Sheet WRITE-BACK.
 *
 * WHY SOURCE ASSERTIONS. worker/index.ts registers BullMQ Workers and cron
 * schedules at module top level, so it cannot be imported into a test process;
 * the repo's worker suites therefore assert on the shipped file's text
 * (destructive-sweep-and-retry-log.source.test.ts, edit-gate-hold.source.test.ts).
 * A unit test of `syncStaffPublishedHandoffs` proves the LOGIC, not that anything
 * ever CALLS it — and an uncalled sweep is exactly the bug this lane exists to
 * fix, one layer up: the whole defect was that nothing read the Sheet back.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const WORKER_PATH = path.resolve(__dirname, "..", "index.ts");
const raw = readFileSync(WORKER_PATH, "utf8");

/**
 * Source with comment lines stripped, so no guard here can be satisfied by
 * prose. (The wiring comments in worker/index.ts name every symbol below.)
 */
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

const at = (needle: string): number => code.indexOf(needle);

describe("the staff-Sheet write-back sweep is actually registered", () => {
  it("imports it from lib/sheets/handoff-writeback", () => {
    expect(code).toMatch(
      /import\s*\{\s*syncStaffPublishedHandoffs\s*\}\s*from\s*["']@\/lib\/sheets\/handoff-writeback["']/,
    );
  });

  it("is called exactly once, from the recurring tick", () => {
    const sites = code.match(/syncStaffPublishedHandoffs\(\)/g) ?? [];
    expect(sites).toHaveLength(1);
  });

  it("runs inside the SAME `scheduled-overdue-recovery` cron lock as its sibling", () => {
    // ⛔ Fleet-wide single-flight. This sweep is the ONLY thing that turns a
    // spreadsheet cell into PUBLISHED PostTargets and an earnings record; two
    // replicas doing that concurrently is the double-count its per-target CAS
    // exists to prevent (the lock is the cheap first line, the CAS is the one
    // that has to hold when the lock does not). A separate lock name would
    // exclude nothing — that was bug F18, on the Drive sweep, in this file.
    const lockOpen = at('safeWithCronLock("scheduled-overdue-recovery"');
    expect(lockOpen).toBeGreaterThan(-1);
    const call = at("syncStaffPublishedHandoffs()");
    expect(call).toBeGreaterThan(lockOpen);

    // Inside the SAME callback body as the recovery sweep it pairs with: walk
    // BACKWARD from the call to the nearest enclosing safeWithCronLock and
    // check it is that one, rather than trusting document order.
    const nearestLock = code.lastIndexOf("safeWithCronLock(", call);
    expect(nearestLock).toBe(lockOpen);
  });

  // SPEC CHANGE (owner 2026-10-21: "turn off boosted posting across the board
  // for everyone"). The staff-Sheet PLACEMENT sweep used to run first here; no
  // row is handed to a partner Sheet any more, so it is not run at all. The
  // write-back stays: it only reads staff results back.
  it("no longer runs the pending-handoff placement sweep", () => {
    expect(code).not.toMatch(/recoverPendingSheetHandoffs\s*\(/);
  });

  it("is isolated with .catch — a malformed staff cell cannot stop the Drive sweep", () => {
    const call = at("syncStaffPublishedHandoffs()");
    expect(code.slice(call, call + 200)).toMatch(/\)\.catch\(/);
    // And the destructive Drive sweep still runs after it in the same tick.
    expect(at("recoverDriveTargetlessShells()")).toBeGreaterThan(call);
  });
});

describe("the write-back can never hand a staff-published post back to the publisher", () => {
  it("the worker's publish claim still refuses ANY non-null publishHandoff", () => {
    // SHEET_PUBLISHED is a THIRD non-null value. If this refusal had ever been
    // narrowed to a value list, adding one would have quietly re-opened the
    // auto-publish path for posts a human already posted — a double post.
    expect(code).toMatch(/if\s*\(post\.publishHandoff\)\s*\{/);
    expect(code).not.toMatch(/publishHandoff\s*===\s*["']SHEET_/);
  });

  // F1 (boosted posting ended 2026-10-21): every queue path ends at this claim,
  // so it refuses a Boosted row too, before the job-id checks that let a row
  // with a stale job through.
  it("the worker's publish claim refuses a Boosted (premiumRail) row before the job-id check", () => {
    const refusal = code.search(/if\s*\(post\.premiumRail\)\s*\{[\s\S]{0,300}?return;/);
    expect(refusal).toBeGreaterThan(-1);
    expect(refusal).toBeGreaterThan(code.search(/if\s*\(post\.publishHandoff\)\s*\{/));
    expect(refusal).toBeLessThan(code.search(/if\s*\(!post\.publishJobId\)/));
  });
});
