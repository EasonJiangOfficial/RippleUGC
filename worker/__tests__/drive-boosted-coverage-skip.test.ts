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
      /if \(driveFolderRail\(folder\) && !\(await loadBoostedDealCoverage\(folder\.campaignId\)\)\.covered\) \{[\s\S]{0,300}?return;/,
    );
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
