/**
 * Static-source contract for a failed single-target retry becoming
 * observable (BLOCKER follow-up, 2026-07-29): both retry-target and
 * retry-link routes only enqueue + return 202; the guarded engine runs here
 * in the worker (worker/index.ts's `job.data.retryTargetId` branch). Before
 * this fix, `!result.ok` only did `console.log(...)` — no PostLog, no
 * notification — so a refused retry (e.g. the needsReauthAt terminal
 * precheck) was invisible to the creator and undiagnosable without shell
 * access to Railway stdout. Pattern from
 * worker/__tests__/needs-reauth-publish-wiring.test.ts: worker/index.ts has
 * top-level side effects (cron.schedule / Worker registration at import
 * time) so it cannot be imported under vitest — asserted against its source
 * instead.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const WORKER_INDEX_PATH = path.resolve(__dirname, "..", "index.ts");
const src = readFileSync(WORKER_INDEX_PATH, "utf8");

describe("worker — failed single-target retry writes a PostLog", () => {
  it("the retryTargetId branch writes a prisma.postLog.create on !result.ok", () => {
    const branchIdx = src.indexOf("if (job.data.retryTargetId) {");
    expect(branchIdx).toBeGreaterThan(-1);
    const nextTopLevelIdx = src.indexOf(
      "// 1. Load the scheduled post with its targets and video",
      branchIdx,
    );
    expect(nextTopLevelIdx).toBeGreaterThan(branchIdx);
    const block = src.slice(branchIdx, nextTopLevelIdx);

    // Guarded on the same !result.ok the console.log already used.
    expect(block).toContain("if (!result.ok) {");
    expect(block).toContain("prisma.postLog");
    expect(block).toContain(".create(");
    // scheduledPostId scoping — so it shows up on the post's own activity log.
    expect(block).toContain("scheduledPostId,");
    // Best-effort: a logging hiccup must not turn this into a thrown/retried job.
    expect(block).toContain(".catch(");
  });
});
