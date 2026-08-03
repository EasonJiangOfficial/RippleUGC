/**
 * Pure derivation of the end-of-publish activity-log summary line.
 *
 * Kept separate from the worker so it is unit-testable and so the message can
 * NEVER drift from the post's real outcome. The summary is derived from the
 * DB-settled PostTarget counts + the computed final post status — NOT from the
 * publish loop's local `anyFailed` flag. That flag is the historical bug: a PFM
 * target deferred to the reconciliation cron stays PUBLISHING (the publish loop
 * `continue`s before tripping `anyFailed`), so an `anyFailed`-keyed message
 * reported "All target(s) published successfully" for a post that hadn't
 * actually finished — see the IG-token reconciliation case.
 */

export type FinalPostStatus =
  | "PUBLISHED"
  | "PARTIALLY_PUBLISHED"
  // No target is live yet but one or more are still in-flight (left PUBLISHING
  // by the poll-safety path, or SCHEDULED). The post is NOT failed — the
  // reconciliation cron settles the in-flight targets, then recomputes. This
  // status deliberately suppresses the premature failure email/notification.
  | "PUBLISHING"
  | "FAILED"
  | "CANCELLED";

export interface PublishOutcomeCounts {
  /** Total targets on the post. */
  total: number;
  /** Targets confirmed live on-platform. */
  published: number;
  /** Targets that failed to publish. */
  failed: number;
  /** Targets cancelled (disconnected account / campaign deleted mid-flight). */
  cancelled: number;
  /**
   * Targets still PUBLISHING/SCHEDULED — i.e. deferred to the reconciliation
   * cron (PFM still processing) and not yet settled.
   */
  stillProcessing: number;
}

/**
 * Derive a post's status from the CURRENT PostTarget row tally.
 *
 * ── WHY THIS IS ONE FUNCTION (bug C8) ────────────────────────────────────
 * The worker's end-of-publish block and the recovery cron's recompute each
 * carried their own copy of this ladder, and the worker's copy checked
 * `published > 0` FIRST:
 *
 *     published > 0 ? (notLive > 0 ? PARTIALLY_PUBLISHED : PUBLISHED)
 *                   : unresolved > 0 ? PUBLISHING : …
 *
 * which made the PUBLISHING arm — whose entire reason for existing is to
 * suppress the premature failure email — unreachable the moment ANY target
 * was live. A PFM batch that returned success for 2 of 3 targets and deferred
 * the 3rd to reconciliation therefore landed on PARTIALLY_PUBLISHED, and
 * worker/index.ts's `finalStatus === "PARTIALLY_PUBLISHED"` arm emailed the
 * creator "your post had an issue" about a post that was still publishing.
 * The recovery recompute then flipped it to PUBLISHED minutes later, so the
 * false alarm was never retracted.
 *
 * `unresolved` is therefore checked FIRST and unconditionally: while ANY
 * target is still PUBLISHING or SCHEDULED the post has not finished, whatever
 * its live siblings did. Only once the tally is fully settled does the
 * live/failed/cancelled ladder decide the terminal status — which is exactly
 * what `recomputeScheduledPostStatusAfterRecovery` already did by returning
 * early on `unresolved > 0`. Sharing the function is what keeps the two from
 * drifting apart again.
 *
 * `total` MUST come from the same tally as the other counts (i.e. a fresh
 * groupBy over the PostTarget rows that exist NOW), never from a list read
 * earlier in the job: a target row deleted mid-flight (ConnectedAccount
 * delete cascades PostTarget away) would otherwise leave `total` above the
 * sum of the buckets and pin a fully-published post at PARTIALLY_PUBLISHED
 * forever.
 */
export function derivePublishStatus(counts: PublishOutcomeCounts): FinalPostStatus {
  const { total, published, failed, cancelled, stillProcessing } = counts;
  // Not finished — say so, and do NOT let any caller's terminal-status
  // side effects (failure email, in-app "post failed", creativePhase ERROR)
  // fire on a post that is still going live.
  if (stillProcessing > 0) return "PUBLISHING";
  if (published > 0) return published < total ? "PARTIALLY_PUBLISHED" : "PUBLISHED";
  if (failed > 0) return "FAILED";
  if (cancelled > 0) return "CANCELLED";
  // Defensive fallback — no targets in any known bucket (e.g. every target
  // row vanished). FAILED surfaces it rather than claiming a success.
  return "FAILED";
}

export type LogLevel = "INFO" | "WARN" | "ERROR";

export interface PublishSummary {
  level: LogLevel;
  message: string;
}

/**
 * Build the truthful summary log line for a finished publish run.
 *
 * - PUBLISHED → every target live.
 * - CANCELLED → nothing went live and everything was cancelled.
 * - otherwise → "{published}/{total} target(s) published" with an explicit
 *   breakdown of what is still processing / failed / cancelled, so a
 *   deferred-to-reconciliation target is never reported as a success.
 */
export function summarizePublishOutcome(
  finalStatus: FinalPostStatus,
  counts: PublishOutcomeCounts,
): PublishSummary {
  const { total, published, failed, cancelled, stillProcessing } = counts;

  const level: LogLevel =
    finalStatus === "PUBLISHED" || finalStatus === "PUBLISHING"
      ? "INFO"
      : failed > 0
        ? "ERROR"
        : "WARN";

  if (finalStatus === "PUBLISHED") {
    return { level, message: `All ${total} target(s) published successfully` };
  }

  if (finalStatus === "PUBLISHING") {
    return {
      level,
      message: `${published}/${total} target(s) published — ${stillProcessing} still processing (finalizing shortly)`,
    };
  }

  if (finalStatus === "CANCELLED") {
    return {
      level,
      message: `No targets published — ${cancelled}/${total} target(s) cancelled (disconnected accounts or campaign deleted mid-flight)`,
    };
  }

  const issueParts = [
    stillProcessing > 0 ? `${stillProcessing} still processing` : null,
    failed > 0 ? `${failed} failed` : null,
    cancelled > 0 ? `${cancelled} cancelled` : null,
  ].filter(Boolean);

  return {
    level,
    message: `${published}/${total} target(s) published${
      issueParts.length ? ` — ${issueParts.join(", ")}` : ""
    }`,
  };
}

// Recognize any message shape summarizePublishOutcome above can produce — the
// BATCH-level "N/M target(s) published ..." log line, never a per-target
// provider error. Kept immediately below the four templates that generate
// them (rather than re-derived/hardcoded by a caller) so an edit to a
// template here is the obvious place to also update its recognizer.
//
// Exists because retry-publish.ts's stale-latch escape hatch (health-sweep
// #40 / 2026-07-29 follow-up) needs to tell "the account's most recent REAL
// failure" apart from this summary line: worker/index.ts logs the per-target
// provider error, then logs this summary a few dozen ms later via
// `log(summary.level, summary.message)` — so in `desc`-ordered PostLog rows
// the summary (ERROR level whenever `failed > 0`) is almost always NEWER than
// the real error it summarizes, and testing recentErrors[0] directly tested
// this line instead, which matches no provider-error classifier.
const SUMMARY_MESSAGE_PATTERNS: readonly RegExp[] = [
  /^All \d+ target\(s\) published successfully$/,
  /^\d+\/\d+ target\(s\) published\b/,
  /^No targets published — /,
];

/** True for any message summarizePublishOutcome can produce, false for a
 * per-target provider error (or any other PostLog message shape). */
export function isPublishSummaryMessage(message: string): boolean {
  return SUMMARY_MESSAGE_PATTERNS.some((re) => re.test(message));
}
