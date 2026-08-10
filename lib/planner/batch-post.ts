/**
 * BATCH **POSTING** — the pure rules behind "I have many finished videos".
 *
 * Owner, 2026-08: *"in the posting flow it should also ask batch or one and
 * creators should be able to upload multiple finished videos and schedule
 * them"*.
 *
 * ═══ THE ONE DISTINCTION THAT MUST NEVER COLLAPSE ═════════════════════════
 * This is NOT batch PLANNING with accounts bolted on. They are opposite ends:
 *
 *   BATCH PLAN (`lib/planner/batch-plan.ts`, `POST /api/posts/batch-plan`)
 *     Stages clips into planner rows with NO `PostTarget` and NO
 *     `publishJobId`. Nothing can go out. `BATCH_PLAN` is absent from
 *     `CHARGEABLE_SCHEDULE_ORIGINS`, so a premium mark is stored INTENT and the
 *     credit falls due later, when the row is actually scheduled.
 *
 *   BATCH POST (this module, `BatchPostPanel`)
 *     The videos are FINISHED. They get accounts, per-platform compliance
 *     settings and a real schedule, so they WILL publish — and every one of
 *     them costs exactly what one single post costs, charged at creation.
 *
 * ═══ WHY THERE IS NO `POST /api/posts/batch-post` ROUTE ═══════════════════
 * Because there must not be a SECOND charging path, and there must not be a
 * second copy of the twelve gates `POST /api/posts` applies (rate limit,
 * `canCreatePost`, video ownership, account still-connected, campaign
 * ownership + org-root guard, the approval gate, the minimum-future buffer,
 * TikTok privacy/branded-content compliance, YouTube title/category/COPPA, the
 * VA-grid snap, the paused-campaign refusal, the `PREMIUM_POST` debit posted
 * atomically inside the insert's transaction).
 *
 * So the batch is N calls to the REAL single-post route, one item at a time,
 * from the browser — exactly the shape `lib/planner/batch-plan-run.ts` already
 * uses for phase 1, and exactly the shape the deleted `BatchDriveModal` had
 * arrived at for the same reason. "A batch charges what N single posts charge"
 * is then not a rule anybody has to maintain: it is the same code, N times.
 *
 * What lives HERE is only what the creator is TOLD before they commit, and how
 * a refusal is classified afterwards.
 *
 * ⚠️ NO TAILWIND CLASS NAMES LIVE HERE. `tailwind.config.ts`'s `content` globs
 * cover ./app and ./components only; a class literal in lib/ is silently
 * purged. Copy and numbers here, pixels in the component.
 */
import {
  premiumRailCredits,
} from "@/lib/plan/premium-rail";
import type {
  BatchFailureCode,
  BatchPremiumOffer,
  BatchSummary,
} from "@/lib/planner/batch-plan";

// ═══════════════════════════════════════════════════════════════════════════
// CLASSIFYING WHAT THE SINGLE-POST ROUTE SAID
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Turn `POST /api/posts`'s status into a per-row failure code.
 *
 * The MESSAGE is always the server's own — this only decides whether pressing
 * "Retry the failures" could possibly help, which is the single question the
 * results screen asks a code (see `RETRYABLE_FAILURE_CODES`).
 *
 *   429 → RATE_LIMITED.  The route allows 30 posts/minute per user, and a batch
 *         of 50 will hit it. Guaranteed to succeed on retry, so it gets the
 *         code that says exactly that.
 *   409 → ROW_FAILED.    "No available VA posting slot" / "campaign is paused"
 *         are capacity and state, not a rule about this video. Retryable.
 *   5xx / no response → ROW_FAILED. Transient by assumption.
 *   everything else (400 / 402 / 403 / 404) → REFUSED. A rule was applied:
 *         insufficient credits, the plan's daily cap, a disconnected account,
 *         incomplete TikTok/YouTube settings, a time inside the buffer. Every
 *         one of those re-fails identically until the creator changes the
 *         input, so offering a retry would be offering a button that cannot
 *         work.
 *
 * ⚠️ THE DEFAULT IS THE NON-RETRYABLE BRANCH, ON PURPOSE. An unrecognised 4xx
 * is far more likely to be a new rule than a new blip, and mis-classifying a
 * rule as retryable is how a creator burns their rate-limit budget on fifty
 * requests that were never going to succeed.
 */
export function classifyPostRefusal(status: number): BatchFailureCode {
  if (status === 429) return "RATE_LIMITED";
  if (status === 409 || status >= 500) return "ROW_FAILED";
  return "REFUSED";
}

/**
 * Did the single-post route refuse this item for want of CREDITS?
 *
 * 402 is the only status `POST /api/posts` answers for a credit refusal
 * (`isScheduleCreditsRefusedError` → 402). It matters beyond this one row: the
 * balance does not go UP while a batch runs, so once one item is refused for
 * money every remaining item would be refused for money too. The run stops
 * asking and reports the rest with the same sentence rather than firing N-k
 * requests that are all guaranteed to fail — see `runBatchPost`.
 */
export function isCreditRefusal(status: number): boolean {
  return status === 402;
}

// ═══════════════════════════════════════════════════════════════════════════
// WHAT THE CREATOR IS TOLD BEFORE THEY COMMIT
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The single sentence quoting the batch's premium total, or `null` when there
 * is no number to quote.
 *
 * ⚠️ IT IS NOT `batchPremiumCostNote`, AND THE DIFFERENCE IS THE ONE WORD THAT
 * MATTERS. That sentence ends *"charged when each one goes out"*, which is
 * true of batch PLANNING — a `BATCH_PLAN` row is targetless, so the debit
 * genuinely falls due later at the promotion seam. These posts are scheduled
 * with targets through `CREATOR_API`, which IS in
 * `CHARGEABLE_SCHEDULE_ORIGINS`: the money moves inside the same transaction
 * as each insert, i.e. NOW. Reusing the softer sentence would be the exact
 * class of lie the batch quote exists to prevent.
 *
 * `null` for "nothing is marked premium", for "this plan is not credit
 * metered", and — like its sibling — when the offer is BLOCKED, because the
 * refusal already names the same total and stacking two sentences about one
 * number reads as a rendering fault.
 */
export function batchPostPremiumCostNote(
  offer: BatchPremiumOffer,
): string | null {
  if (!offer.offered) return null;
  if (!offer.creditMetered) return null;
  if (offer.premiumCount === 0) return null;
  if (offer.blocked !== null) return null;
  return (
    `${offer.premiumCount} of these will post from a real device — ` +
    `${premiumRailCredits(offer.totalCredits)} in total, charged as each one is scheduled.`
  );
}

/**
 * `3 of 20 scheduled` — the one-line summary above the results list.
 *
 * A sibling of `batchSummaryLine` rather than a parameter of it: these posts
 * are SCHEDULED, not planned, and the two flows' results screens are the one
 * place a creator could confuse "twenty rows are waiting in my planner" with
 * "twenty videos are going out". The editor clause is absent because a batch
 * POST never assigns an editor — the videos are already finished.
 */
export function batchPostSummaryLine(summary: BatchSummary): string {
  if (summary.total === 0) return "Nothing to schedule.";
  if (summary.failed === 0) return `All ${summary.total} scheduled.`;
  if (summary.planned === 0)
    return `None scheduled — all ${summary.total} failed.`;
  return `${summary.planned} of ${summary.total} scheduled, ${summary.failed} failed.`;
}
