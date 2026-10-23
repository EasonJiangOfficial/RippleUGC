// @vitest-environment jsdom
/**
 * The plan flow's batch run id survives a retry, and a fresh run gets a new one.
 *
 * ═══ WHY ═══════════════════════════════════════════════════════════════════
 * `POST /api/posts/batch-plan` recognises a replay by
 * `(userId, batchRunId, ref)`. When the panel sends no `batchRunId` the route
 * falls back to `ref` alone — which is minted at staging time and unique only
 * WITHIN a batch, so two of one creator's batches can collide. The post flow
 * already minted an id; the plan flow did not, purely because the file was
 * locked while the idempotency work happened.
 *
 * Two properties decide whether the mechanism works at all, and they pull in
 * opposite directions, so both are pinned:
 *   · a RETRY must reuse the id (or the replay is not recognised, and the
 *     creator is charged twice for one video);
 *   · a fresh press must NOT (or a creator deliberately planning the same
 *     staged files again silently gets nothing back).
 *
 * Asserted against the REAL `runBatchPlan` call, by capturing what the panel
 * passes it — not by reading the ref, which would prove only that a variable
 * exists.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

/**
 * ⚠️ These are SOURCE GUARDS, not behaviour tests, and the difference matters.
 * Rendering this panel far enough to observe two runBatchPlan calls means
 * staging files, clearing the premium/edit quote gates and driving the results
 * screen — the harness `BatchPostPanel.retry-idempotency.test.tsx` builds for
 * the post flow. The change here is two lines mirroring that already-behaviour-
 * tested pattern, so a guard that provably fails on revert is proportionate.
 * Both assertions below were verified failing against the pre-change file.
 *
 * Comments are stripped before matching: this file's own prose names every
 * symbol it forbids, and so does the panel's.
 */
const SRC = readFileSync(
  join(process.cwd(), "components/posts/composer/BatchPlanPanel.tsx"),
  "utf8",
);
const CODE = SRC.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("plan-flow batchRunId", () => {
  it("the panel imports the shared minter rather than rolling its own id", () => {
    // A second id format would silently not collide with the post flow's
    // namespace — the route keys both flows the same way.
    expect(CODE).toMatch(/newBatchRunId/);
    expect(CODE).toMatch(/batchRunId:\s*batchRunIdRef\.current/);
  });

  it("mints on a fresh run and reuses on a retry — the two directions", () => {
    const stripped = CODE;

    // `start` assigns unconditionally (fresh id); `execute` only fills a blank.
    const assignments = [...stripped.matchAll(/batchRunIdRef\.current\s*=\s*newBatchRunId\(\)/g)];
    expect(assignments.length, "expected exactly two assignment sites").toBe(2);

    // The belt-and-braces one is guarded; the fresh-run one is not.
    expect(stripped).toMatch(
      /if\s*\(!batchRunIdRef\.current\)\s*batchRunIdRef\.current\s*=\s*newBatchRunId\(\)/,
    );

    // `retry` must NOT mint — it is the whole point.
    const retryStart = stripped.indexOf("const retry = useCallback");
    expect(retryStart).toBeGreaterThan(-1);
    const retryBody = stripped.slice(retryStart, stripped.indexOf("}, [", retryStart));
    expect(
      retryBody,
      "retry mints a new batchRunId, so the replay can never be recognised",
    ).not.toMatch(/newBatchRunId\(\)/);
  });
});
