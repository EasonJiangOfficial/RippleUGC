/**
 * The stranded `SWELLO_PENDING` cancel + refund sweep
 * (scripts/swello-stranded-cancel-refund.mts).
 *
 * This one cancels real creators' scheduled content and MINTS REAL CREDITS, so
 * the properties pinned here are the ones whose failure costs money or content:
 *
 *   1. A DRY RUN CANNOT WRITE — and not because a boolean was false. The sweep
 *      takes an optional `apply` object carrying the only executor that can
 *      write; with it omitted there is no writer in scope at all. A test that
 *      merely asserted "the flag was respected" would be pinning the wrong
 *      thing, so the tests below assert the executor is never constructed AND
 *      never called.
 *   2. REFUND ONLY WHAT WAS ACTUALLY DEBITED. The population is a mixture —
 *      some of these posts were never charged — so a never-charged row must
 *      contribute ZERO to the credits total and must not be reported as owed.
 *   3. RUNNING IT TWICE IS A NO-OP, and running it after a crash mid-batch
 *      FINISHES the job rather than skipping it or double-paying.
 *   4. A row that reached the provider, or that an editor holds, is NOT
 *      touched and the operator is told so by name.
 *   5. The dry run's prediction and the apply's locked re-decision can
 *      legitimately disagree under concurrency. That disagreement is COUNTED
 *      AND PRINTED, never swallowed — it is the one thing that makes a dry run
 *      less than a promise.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import {
  summarizeStranded,
  runStrandedSweep,
  renderStrandedRow,
  renderStrandedReport,
  renderStrandedSizing,
  parseStrandedCliArgs,
  type StrandedCancelExecutor,
  type StrandedSizingRow,
} from "@/scripts/swello-stranded-cancel-refund.mjs";
import type {
  StrandedRowSurvey,
  StrandedRefundPreview,
  PendingCancellationDecision,
} from "@/lib/swello/cancel-pending";

const NOW = new Date("2026-09-10T12:00:00.000Z");
const days = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

function sizingRow(over: Partial<StrandedSizingRow> = {}): StrandedSizingRow {
  return {
    id: "post_1",
    userId: "user_1",
    status: "SCHEDULED",
    scheduledAt: days(-1),
    createdAt: days(3),
    ...over,
  };
}

function survey(over: Partial<StrandedRowSurvey> = {}): StrandedRowSurvey {
  return {
    postId: "post_1",
    userId: "user_1",
    scheduledAt: days(2),
    createdAt: days(10),
    status: "SCHEDULED",
    targetCount: 2,
    decision: { action: "CANCEL", targetsToCancel: 2 },
    refund: { kind: "REFUND", credits: 1, chargedCredits: 1, alreadyRefundedCredits: 0 },
    why: "cancel the post and its 2 target(s); refund 1 credit(s) of the 1 charged",
    ...over,
  };
}

const charged = (credits: number): StrandedRefundPreview => ({
  kind: "REFUND",
  credits,
  chargedCredits: credits,
  alreadyRefundedCredits: 0,
});
const neverCharged: StrandedRefundPreview = { kind: "NEVER_CHARGED", chargedCredits: 0, alreadyRefundedCredits: 0 };
const blocked = (reason: "OPERATIONS_EXIST" | "EDITOR_ACTIVE" | "STATE_CHANGED"): PendingCancellationDecision => ({
  action: "BLOCKED",
  reason,
});

describe("summarizeStranded — size the blast radius before touching anything", () => {
  it("counts rows, creators, statuses and the content that has ALREADY silently missed", () => {
    const sizing = summarizeStranded(
      [
        sizingRow({ id: "a", userId: "u1", scheduledAt: days(5) }),
        sizingRow({ id: "b", userId: "u1", scheduledAt: days(1) }),
        sizingRow({ id: "c", userId: "u2", scheduledAt: days(-3), status: "CANCELLED" }),
      ],
      NOW,
    );
    expect(sizing.total).toBe(3);
    expect(sizing.creators).toBe(2);
    expect(sizing.byStatus).toEqual({ SCHEDULED: 2, CANCELLED: 1 });
    // Two of the three scheduled times are in the past: that content never went
    // out and nobody was told.
    expect(sizing.alreadyMissed).toBe(2);
    expect(sizing.stillFuture).toBe(1);
    expect(sizing.oldestScheduledAt).toEqual(days(5));
    expect(sizing.newestScheduledAt).toEqual(days(-3));
  });

  it("buckets by age since creation, and a future-dated row still lands in a bucket", () => {
    const sizing = summarizeStranded(
      [
        sizingRow({ id: "a", createdAt: days(0.5) }),
        sizingRow({ id: "b", createdAt: days(3) }),
        sizingRow({ id: "c", createdAt: days(20) }),
        sizingRow({ id: "d", createdAt: days(60) }),
        sizingRow({ id: "e", createdAt: days(400) }),
        // Clock skew. A row that vanishes from the totals is worse than one in
        // the wrong bucket, so it floors at zero rather than matching nothing.
        sizingRow({ id: "f", createdAt: days(-5) }),
      ],
      NOW,
    );
    expect(sizing.ageBuckets).toEqual([
      { label: "0-1d", count: 2 },
      { label: "1-7d", count: 1 },
      { label: "7-30d", count: 1 },
      { label: "30-90d", count: 1 },
      { label: "90d+", count: 1 },
    ]);
    expect(sizing.ageBuckets.reduce((n, b) => n + b.count, 0)).toBe(sizing.total);
  });

  it("survives an empty population without inventing a range", () => {
    const sizing = summarizeStranded([], NOW);
    expect(sizing).toMatchObject({ total: 0, creators: 0, alreadyMissed: 0, oldestScheduledAt: null });
    expect(renderStrandedSizing(sizing).join("\n")).toContain("stranded rows          : 0");
  });
});

describe("runStrandedSweep — ⛔ the dry run is structural", () => {
  it("writes nothing and calls no executor, because a dry run has none", async () => {
    const cancel = vi.fn<StrandedCancelExecutor>();
    const report = await runStrandedSweep({ surveys: [survey(), survey({ postId: "post_2" })] });
    // There is no `apply` to hand `cancel` to. That is the contract: the only
    // way to write is to construct an executor, and this call cannot.
    expect(cancel).not.toHaveBeenCalled();
    expect(report.cancel).toHaveLength(2);
    expect(report.cancel.every(r => r.applied === undefined)).toBe(true);
    expect(report.totals.postsCancelled).toBe(0);
    expect(report.totals.creditsRefunded).toBe(0);
    // But it still says exactly what it WOULD do.
    expect(report.totals.postsToCancel).toBe(2);
    expect(report.totals.creditsToRefund).toBe(2);
    expect(report.totals.targetsToCancel).toBe(4);
  });

  it("⛔ never calls the executor for a row it is not allowed to touch", async () => {
    const cancel = vi.fn<StrandedCancelExecutor>(async () => ({ status: "CANCELLED", duplicate: false, refundedCredits: 0 }));
    const report = await runStrandedSweep({
      surveys: [
        survey({ postId: "reached_provider", decision: blocked("OPERATIONS_EXIST") }),
        survey({ postId: "at_editor", decision: blocked("EDITOR_ACTIVE") }),
        survey({ postId: "moved_on", decision: blocked("STATE_CHANGED") }),
        survey({ postId: "already", decision: { action: "ALREADY_CANCELLED" }, refund: neverCharged }),
      ],
      apply: { cancel },
    });
    expect(cancel).not.toHaveBeenCalled();
    expect(report.blocked.map(r => r.survey.postId)).toEqual(["reached_provider", "at_editor", "moved_on"]);
    expect(report.alreadyDone.map(r => r.survey.postId)).toEqual(["already"]);
    expect(report.totals.postsToCancel).toBe(0);
  });
});

describe("runStrandedSweep — ⛔ refund only what was actually debited", () => {
  it("a never-charged row is cancelled and owes ZERO", async () => {
    const report = await runStrandedSweep({
      surveys: [
        survey({ postId: "charged", refund: charged(1.5) }),
        survey({ postId: "deferred", refund: neverCharged }),
      ],
    });
    // The deferred-charge population contributes nothing to the money total.
    // Inventing 1.5 here would mint credits for a post that was never billed.
    expect(report.totals.creditsToRefund).toBe(1.5);
    expect(report.totals.postsToCancel).toBe(2);
  });

  it("a row already fully refunded elsewhere owes nothing more", async () => {
    const report = await runStrandedSweep({
      surveys: [
        survey({
          postId: "given_back",
          refund: { kind: "FULLY_REFUNDED_ELSEWHERE", chargedCredits: 2, alreadyRefundedCredits: 2 },
        }),
      ],
    });
    expect(report.totals.creditsToRefund).toBe(0);
    expect(report.totals.postsToCancel).toBe(1);
  });

  it("⚠️ an already-cancelled row that still holds a charge is REPORTED, never silently refunded", async () => {
    const cancel = vi.fn<StrandedCancelExecutor>();
    const report = await runStrandedSweep({
      surveys: [survey({ postId: "orphan_charge", decision: { action: "ALREADY_CANCELLED" }, refund: charged(1) })],
      apply: { cancel },
    });
    // `cancelPendingSwelloPost` short-circuits an already-CANCELLED row BEFORE
    // its refund, so whichever path cancelled it withheld the money. Minting it
    // from here would overrule a decision this tool cannot see.
    expect(cancel).not.toHaveBeenCalled();
    expect(report.cancelledButUnrefunded.map(r => r.survey.postId)).toEqual(["orphan_charge"]);
    expect(report.alreadyDone).toHaveLength(0);
    expect(report.totals.creditsRefunded).toBe(0);
    expect(renderStrandedReport(report, true).join("\n")).toContain("NEEDS AN OWNER DECISION");
  });
});

describe("runStrandedSweep — idempotent, and resumable after a crash mid-batch", () => {
  it("applies each actionable row exactly once", async () => {
    const cancel = vi.fn<StrandedCancelExecutor>(async () => ({ status: "CANCELLED", duplicate: false, refundedCredits: 1 }));
    const report = await runStrandedSweep({
      surveys: [survey({ postId: "a" }), survey({ postId: "b" })],
      apply: { cancel },
    });
    expect(cancel.mock.calls.map(c => c[0].scheduledPostId)).toEqual(["a", "b"]);
    expect(report.totals.postsCancelled).toBe(2);
    expect(report.totals.creditsRefunded).toBe(2);
  });

  it("a SECOND run over the same rows refunds nothing more", async () => {
    // The live path returns `duplicate: true, refundedCredits: 0` for a row it
    // already cancelled — the post keeps its SWELLO_PENDING marker, so the
    // sweep finds it again, and the fixed idempotency key stops guard 1 from
    // posting a second REFUND.
    const cancel = vi.fn<StrandedCancelExecutor>(async () => ({ status: "CANCELLED", duplicate: true, refundedCredits: 0 }));
    const report = await runStrandedSweep({
      surveys: [survey({ postId: "a" }), survey({ postId: "b" })],
      apply: { cancel },
    });
    expect(report.totals.creditsRefunded).toBe(0);
    expect(report.cancel).toHaveLength(0);
    expect(report.alreadyDone).toHaveLength(2);
    expect(report.alreadyDone[0].divergedFromPrediction).toContain("already CANCELLED");
  });

  it("a crash on one row leaves it retryable and does NOT abandon the rest of the batch", async () => {
    const seen: string[] = [];
    const cancel = vi.fn<StrandedCancelExecutor>(async ({ scheduledPostId }) => {
      seen.push(scheduledPostId);
      if (scheduledPostId === "c") throw new Error("connection terminated");
      return { status: "CANCELLED", duplicate: false, refundedCredits: 1 };
    });
    const report = await runStrandedSweep({
      surveys: ["a", "b", "c", "d", "e"].map(id => survey({ postId: id })),
      apply: { cancel },
    });
    expect(seen).toEqual(["a", "b", "c", "d", "e"]);
    expect(report.failed.map(f => f.survey.postId)).toEqual(["c"]);
    expect(report.failed[0].error).toBe("connection terminated");
    // One transaction per row, so the failed row wrote nothing and the other
    // four are complete. Re-running is the resume path; no local state needed.
    expect(report.totals.postsCancelled).toBe(4);
    expect(report.totals.creditsRefunded).toBe(4);
    expect(renderStrandedReport(report, true).join("\n")).toContain("re-run to retry it");
  });

  it("the resumed run finishes the job: done rows ack, the crashed row is paid", async () => {
    const cancel = vi.fn<StrandedCancelExecutor>(async ({ scheduledPostId }) =>
      scheduledPostId === "c"
        ? { status: "CANCELLED", duplicate: false, refundedCredits: 1 }
        : { status: "CANCELLED", duplicate: true, refundedCredits: 0 },
    );
    const report = await runStrandedSweep({
      surveys: ["a", "b", "c", "d", "e"].map(id => survey({ postId: id })),
      apply: { cancel },
    });
    expect(report.totals.creditsRefunded).toBe(1);
    expect(report.cancel.map(r => r.survey.postId)).toEqual(["c"]);
    expect(report.alreadyDone).toHaveLength(4);
  });

  it("streams each row as it is decided, so a crash still leaves a readable log", async () => {
    const logged: string[] = [];
    const cancel = vi.fn<StrandedCancelExecutor>(async ({ scheduledPostId }) => {
      if (scheduledPostId === "b") throw new Error("boom");
      return { status: "CANCELLED", duplicate: false, refundedCredits: 1 };
    });
    await runStrandedSweep({
      surveys: ["a", "b", "c"].map(id => survey({ postId: id })),
      apply: { cancel },
      onRow: row => logged.push(row.survey.postId),
    });
    expect(logged).toEqual(["a", "b", "c"]);
  });
});

describe("runStrandedSweep — a prediction that turns out wrong is COUNTED, not swallowed", () => {
  it("records a row the locked re-decision refused after the survey predicted CANCEL", async () => {
    const cancel = vi.fn<StrandedCancelExecutor>(async () => ({ status: "BLOCKED", reason: "OPERATIONS_EXIST" }));
    const report = await runStrandedSweep({ surveys: [survey({ postId: "raced" })], apply: { cancel } });
    expect(report.blocked).toHaveLength(1);
    expect(report.blocked[0].divergedFromPrediction).toContain("apply returned BLOCKED/OPERATIONS_EXIST");
    expect(report.totals.postsCancelled).toBe(0);
    expect(report.totals.creditsRefunded).toBe(0);
    // The row was still counted as actionable when it was surveyed, so the
    // operator can see predicted-vs-actual rather than a silently shrunk total.
    expect(report.totals.postsToCancel).toBe(1);
  });

  it("records a refund that came back different from the predicted amount", async () => {
    const cancel = vi.fn<StrandedCancelExecutor>(async () => ({ status: "CANCELLED", duplicate: false, refundedCredits: 0.5 }));
    const report = await runStrandedSweep({
      surveys: [survey({ postId: "moved", refund: charged(1) })],
      apply: { cancel },
    });
    expect(report.cancel[0].divergedFromPrediction).toBe("predicted a 1-credit refund, the ledger gave back 0.5");
    expect(report.totals.creditsRefunded).toBe(0.5);
    expect(report.totals.creditsToRefund).toBe(1);
  });
});

describe("the report an operator has to believe", () => {
  it("names the post, the creator, the scheduled time, whether it was charged, and why", () => {
    const line = renderStrandedRow({
      survey: survey({ postId: "post_x", userId: "user_x", refund: charged(1.5) }),
    });
    expect(line).toContain("post_x");
    expect(line).toContain("creator=user_x");
    expect(line).toContain(days(2).toISOString());
    expect(line).toContain("status=SCHEDULED");
    expect(line).toContain("targets=2");
    expect(line).toContain("charged 1.5 (refunded so far 0)");
  });

  it("says NEVER CHARGED in words, so nobody reads a blank as an unpaid refund", () => {
    expect(renderStrandedRow({ survey: survey({ refund: neverCharged }) })).toContain("NEVER CHARGED");
  });

  it("a dry-run report never claims anything was cancelled or refunded", async () => {
    const text = renderStrandedReport(
      await runStrandedSweep({ surveys: [survey(), survey({ postId: "p2", refund: neverCharged })] }),
      false,
    ).join("\n");
    expect(text).toContain("WOULD CANCEL + REFUND");
    expect(text).toContain("credits that would move : 1");
    expect(text).not.toContain("credits refunded");
    expect(text).not.toContain("posts cancelled");
  });

  it("an applied report reports actual against predicted", async () => {
    const cancel = vi.fn<StrandedCancelExecutor>(async () => ({ status: "CANCELLED", duplicate: false, refundedCredits: 1 }));
    const text = renderStrandedReport(
      await runStrandedSweep({ surveys: [survey()], apply: { cancel } }),
      true,
    ).join("\n");
    expect(text).toContain("CANCELLED + REFUNDED");
    expect(text).toContain("posts cancelled         : 1 of 1 actionable");
    expect(text).toContain("credits refunded        : 1 (predicted 1)");
  });

  it("prints every heading even when a section is empty, so nothing reads as omitted", () => {
    const text = renderStrandedReport(
      { cancel: [], alreadyDone: [], cancelledButUnrefunded: [], blocked: [], failed: [],
        totals: { rows: 0, creditsToRefund: 0, creditsRefunded: 0, postsToCancel: 0, postsCancelled: 0, targetsToCancel: 0 } },
      false,
    ).join("\n");
    for (const heading of ["WOULD CANCEL + REFUND", "ALREADY DONE", "NOT TOUCHED", "FAILED"]) {
      expect(text).toContain(heading);
    }
    expect(text.match(/\(none\)/g)).toHaveLength(5);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE ARGUMENT PARSER — the money switch
//
// The first cut of this script decided `APPLY` with `Boolean(flag("apply"))`,
// where `flag()` matched BOTH `--apply` and anything starting `--apply=`. The
// returned STRING is truthy, so `--apply=false` — the safest-looking spelling
// an operator could type — performed a REAL cancel-and-refund across live
// creator posts. It survived because the parser was inline in the entrypoint
// where no test could reach it. It is exported now, and these are the cases.
// ═══════════════════════════════════════════════════════════════════════════
describe("parseStrandedCliArgs — nothing writes unless it unambiguously says so", () => {
  const ok = (r: ReturnType<typeof parseStrandedCliArgs>) => {
    if ("error" in r) throw new Error(`expected args, got error: ${r.error}`);
    return r.args;
  };

  it("defaults to a DRY RUN when given nothing at all", () => {
    const a = ok(parseStrandedCliArgs([]));
    expect(a.mode).toBe("plan");
    expect(a.apply).toBe(false);
  });

  it("REFUSES --apply=false rather than treating it as apply (the money bug)", () => {
    for (const spelling of ["--apply=false", "--apply=0", "--apply=no", "--apply="]) {
      const r = parseStrandedCliArgs([spelling, "--expect=3"]);
      expect("error" in r, `${spelling} must be refused`).toBe(true);
      if ("error" in r) expect(r.error).toContain("bare switch");
    }
  });

  it("a bare --apply with --expect is the ONLY way to reach the write branch", () => {
    const a = ok(parseStrandedCliArgs(["--apply", "--expect=17"]));
    expect(a.mode).toBe("apply");
    expect(a.apply).toBe(true);
    expect(a.expect).toBe(17);
  });

  it("--apply without --expect is refused — the dry-run count is mandatory", () => {
    const r = parseStrandedCliArgs(["--apply"]);
    expect("error" in r).toBe(true);
    if ("error" in r) expect(r.error).toContain("--expect");
  });

  it("--mode=apply alone does NOT write; both spellings must agree", () => {
    const r = parseStrandedCliArgs(["--mode=apply", "--expect=3"]);
    expect("error" in r).toBe(true);
    if ("error" in r) expect(r.error).toContain("explicit --apply");
  });

  it("size and plan never carry apply, even alongside --expect", () => {
    expect(ok(parseStrandedCliArgs(["--mode=size", "--expect=3"])).apply).toBe(false);
    expect(ok(parseStrandedCliArgs(["--mode=plan"])).apply).toBe(false);
  });

  it("rejects a non-positive or non-integer --limit instead of silently ignoring it", () => {
    for (const bad of ["--limit=0", "--limit=-4", "--limit=abc", "--limit=1.5"]) {
      expect("error" in parseStrandedCliArgs([bad])).toBe(true);
    }
    expect(ok(parseStrandedCliArgs(["--limit=25"])).limit).toBe(25);
  });

  it("rejects an unknown mode rather than falling through to a default", () => {
    const r = parseStrandedCliArgs(["--mode=nuke"]);
    expect("error" in r).toBe(true);
  });
});
