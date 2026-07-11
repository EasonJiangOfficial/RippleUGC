/**
 * Static-source contract for the needsReauthAt wiring in the worker's
 * per-target publish path (health-sweep #40: real PFM publish failures were
 * invisible to users). Pattern from auto-pay-cycles-cron.test.ts:
 * worker/index.ts has top-level side effects (cron.schedule registration at
 * import time) so it cannot be imported under vitest — asserted against its
 * source instead. The actual classify/stamp/clear DECISION LOGIC is unit
 * tested directly and behaviorally in lib/posts/__tests__/needs-reauth.test.ts
 * and lib/posts/__tests__/session-invalidated.test.ts; this file only proves
 * the worker actually calls that logic at the right two sites.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const WORKER_INDEX_PATH = path.resolve(__dirname, "..", "index.ts");
const src = readFileSync(WORKER_INDEX_PATH, "utf8");

describe("worker — needsReauthAt wiring in the per-target publish path", () => {
  it("imports stampNeedsReauthIfHardFailure and clearNeedsReauth from lib/posts/needs-reauth", () => {
    expect(src).toContain("stampNeedsReauthIfHardFailure");
    expect(src).toContain("clearNeedsReauth");
    expect(src).toContain('from "@/lib/posts/needs-reauth"');
  });

  it("clears needsReauthAt in the same block as the PUBLISHED status write (per-target success)", () => {
    const publishedIdx = src.indexOf('status: "PUBLISHED"');
    expect(publishedIdx).toBeGreaterThan(-1);
    // trackPublishedPost is called shortly after the PUBLISHED write in the
    // per-target loop — slice up to it so we only inspect this success block.
    const trackIdx = src.indexOf("trackPublishedPost({", publishedIdx);
    const block = src.slice(publishedIdx, trackIdx === -1 ? publishedIdx + 800 : trackIdx);
    expect(block).toContain("clearNeedsReauth(account.id)");
  });

  it("stamps needsReauthAt in the same block as the per-target FAILED status write + ERROR log", () => {
    const failedLogIdx = src.indexOf("Failed ${label}: ${message} | HTTP ${httpStatus}");
    expect(failedLogIdx).toBeGreaterThan(-1);
    // The TikTok rate-cap branch follows shortly after — bound the slice
    // there so this assertion is scoped to just the stamping call.
    const nextBlockIdx = src.indexOf("isTikTokRateCapError", failedLogIdx);
    const block = src.slice(
      failedLogIdx,
      nextBlockIdx === -1 ? failedLogIdx + 800 : nextBlockIdx,
    );
    expect(block).toContain("stampNeedsReauthIfHardFailure(");
    expect(block).toContain("account.id");
  });

  it("both calls are best-effort (.catch) so a DB hiccup never changes the publish outcome", () => {
    const stampIdx = src.indexOf("stampNeedsReauthIfHardFailure(\n          account.id,");
    expect(stampIdx).toBeGreaterThan(-1);
    const afterStamp = src.slice(stampIdx, stampIdx + 300);
    expect(afterStamp).toContain(".catch(");

    const clearIdx = src.indexOf("clearNeedsReauth(account.id)");
    expect(clearIdx).toBeGreaterThan(-1);
    const afterClear = src.slice(clearIdx, clearIdx + 200);
    expect(afterClear).toContain(".catch(");
  });
});
