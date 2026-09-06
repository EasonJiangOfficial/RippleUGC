/**
 * publishing-10 — the composer classifies a POSTING_PAUSED refusal as
 * "no row was created", and the row WAS created.
 *
 * `POST /api/posts` checks the maintenance switch AFTER the ScheduledPost row,
 * its PostTargets and the batch-idempotency claim have all committed
 * (app/api/posts/route.ts:844 → :953-957; the comment there says so, and calls
 * it deliberate: "the creator keeps their work"). The refusal it answers is
 * `POSTING_PAUSED_STATUS`, which is **503** (lib/posting/maintenance.ts:70).
 *
 * The composer's per-item handler maps it the other way round
 * (components/posts/composer/NewVideoComposer.tsx:2731-2734):
 *
 *     // POSTING_PAUSED answers 410 AFTER the row is written, so the row
 *     // EXISTS and we cannot see its id. `UNKNOWN_COMMIT` is exactly that
 *     // state, and it is deliberately not retryable.
 *     if (res.status === 410) return fail("UNKNOWN_COMMIT", message);
 *     if (res.status >= 500) return fail("ROW_FAILED", message);
 *
 * Nothing in the app answers 410, so the 410 branch is dead and every paused
 * create falls to `ROW_FAILED` — whose contract is the opposite of the truth:
 * "`ROW_FAILED` asserts 'no row exists'" (lib/planner/batch-handoff.ts, the
 * runPlanItem docblock). Two consequences, both user-visible:
 *
 *  1. The results panel headline is computed from those codes, so a batch of
 *     ten paused creates reads "None were created: all 10 failed"
 *     (batchHandoffSummaryLine) while ten SCHEDULED rows sit in the planner and
 *     publish themselves the moment the switch is cleared (the overdue-recovery
 *     sweep picks them up — their publishJobId is null, which is exactly what
 *     that sweep's CAS accepts).
 *  2. `ROW_FAILED` is in RETRYABLE_HANDOFF_FAILURE_CODES, so the "Try the N
 *     that failed again" button re-runs them. Today the (batchRunId, ref)
 *     idempotency claim — committed in the same transaction as the row — turns
 *     that retry into a 200 replay, so no duplicate is minted. The duplicate is
 *     one dropped idempotency key away, and the classification is what would
 *     make it a double publish.
 *
 * Repro (black box): set `POSTING_PAUSED=true` on the app process, create a post
 * from the composer, watch the network tab answer 503 with
 * `{"code":"POSTING_PAUSED"}`, then open the planner — the row is there,
 * SCHEDULED, with targets and `publishJobId: null`.
 *
 * The assertion is the contract between the two files: whatever status the
 * server uses for the paused refusal, the composer must classify it as the
 * committed-row code, never as the no-row code.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  POSTING_PAUSED_STATUS,
  postingPausedResponseBody,
} from "@/lib/posting/maintenance";
import { RETRYABLE_HANDOFF_FAILURE_CODES } from "@/lib/planner/batch-handoff";

const composer = readFileSync(
  path.join(process.cwd(), "components/posts/composer/NewVideoComposer.tsx"),
  "utf8",
);

describe("publishing-10 — POSTING_PAUSED status vs the composer's classification", () => {
  it("the server answers 503 with code POSTING_PAUSED", () => {
    expect(POSTING_PAUSED_STATUS).toBe(503);
    expect(postingPausedResponseBody().code).toBe("POSTING_PAUSED");
  });

  it("ROW_FAILED is retryable, so it must never be the code a committed row gets", () => {
    expect(RETRYABLE_HANDOFF_FAILURE_CODES.has("ROW_FAILED")).toBe(true);
    expect(RETRYABLE_HANDOFF_FAILURE_CODES.has("UNKNOWN_COMMIT")).toBe(false);
  });

  it("the composer must key its committed-row branch on the status the server actually sends", () => {
    // The dead branch, verbatim from the file.
    expect(composer).toContain('res.status === 410) return fail("UNKNOWN_COMMIT"');

    expect(
      composer,
      `NewVideoComposer.tsx branches on 410 for POSTING_PAUSED, but the server ` +
        `answers ${POSTING_PAUSED_STATUS}; every paused create therefore falls to ` +
        `the res.status >= 500 branch and is reported as ROW_FAILED ("no row exists") ` +
        `for a row that exists and will publish when the switch is cleared`,
    ).toContain(`res.status === ${POSTING_PAUSED_STATUS}`);
  });
});
