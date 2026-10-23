/**
 * SPEC CHANGE (owner 2026-10-21, verbatim): "turn off boosted posting across
 * the board for everyone, swello is disconinuiign services". There is no
 * boosted Drive rail any more, so there is no "uncovered boosted deal" skip:
 * every folder is on the normal rail and imports as a normal folder. This file
 * used to pin the coverage skip; it now pins that the skip and its notice are
 * gone and that the folder rail is always the normal one.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = fs.readFileSync(path.join(process.cwd(), "worker/index.ts"), "utf8");

describe("Drive auto-import has no boosted coverage skip", () => {
  it("never loads boosted coverage or tells the creator a boosted import is paused", () => {
    expect(SRC).not.toContain("loadBoostedDealCoverage");
    expect(SRC).not.toContain("notifyDriveImportPaused");
    expect(SRC).not.toContain("boosted-drive-paused:");
  });

  it("driveFolderRail always answers the normal rail", () => {
    const fn = SRC.slice(SRC.indexOf("function driveFolderRail("), SRC.indexOf("function resolveDriveNextScheduleTime("));
    expect(fn).toMatch(/return false;/);
  });

  it("no Drive row is ever reserved for Swello", () => {
    expect(SRC).not.toMatch(/publishTransport: "SWELLO_PENDING"/);
    expect(SRC).not.toContain("getBoostedLimits");
    expect(SRC).not.toContain("moveBoostedSlotInTx");
  });
});
