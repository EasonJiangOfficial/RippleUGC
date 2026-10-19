/**
 * ⛳ OWNER, 2026-10-19: "u cant post more vids unless u switch it back to normal
 * campaign". A Boosted Drive folder on a deal the plan no longer covers must not
 * import: no Boosted row for the Swello send to refuse, and no pending-Drive
 * retry loop on it. worker/index.ts registers crons at import time, so this
 * pins the guard on the source, the same way the other worker sentinels do.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = fs.readFileSync(path.join(process.cwd(), "worker/index.ts"), "utf8");
const body = (() => {
  const start = SRC.indexOf("async function processDriveWatchFolder(");
  const end = SRC.indexOf("\nasync function ", start + 1);
  return SRC.slice(start, end);
})();

describe("Drive auto-import on an uncovered boosted UGC deal", () => {
  it("skips a Boosted folder whose deal the plan no longer covers", () => {
    expect(body).toMatch(
      /if \(driveFolderRail\(folder\)\) \{\s*const coverage = await loadBoostedDealCoverage\(folder\.campaignId\);\s*if \(!coverage\.covered\) \{[\s\S]{0,400}?return;/,
    );
  });

  // F4: the skip is never silent. RED BEFORE: a console.warn only.
  it("tells the creator why, with the reason's sentence, deduped per deal per month", () => {
    expect(body).toMatch(/if \(!coverage\.covered\) \{[\s\S]{0,400}?await notifyDriveImportPaused\(folder\.userId, folder\.campaignId, folder\.campaign\.name, coverage\.reason\);[\s\S]{0,40}?return;/);
    const fn = SRC.slice(SRC.indexOf("async function notifyDriveImportPaused("), SRC.indexOf("async function processDriveWatchFolder("));
    expect(fn).toMatch(/createNotification\(/);
    expect(fn).toMatch(/boostedDealUncoveredMessage\(reason\)/);
    expect(fn).toMatch(/dedupeKey: `boosted-drive-paused:\$\{campaignId\}:\$\{new Date\(\)\.toISOString\(\)\.slice\(0, 7\)\}`/);
  });

  it("checks BEFORE any Drive listing or row creation", () => {
    const guard = body.indexOf("loadBoostedDealCoverage(folder.campaignId)");
    expect(guard).toBeGreaterThan(0);
    for (const later of ["createScheduledPostRow(", "listDriveFiles", "fillPlannedSlot("]) {
      const at = body.indexOf(later);
      if (at >= 0) expect(at).toBeGreaterThan(guard);
    }
  });
});
