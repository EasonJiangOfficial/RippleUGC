/**
 * ═══ "THE TRIAL ENDED — PAUSE THIS POST, DO NOT PUBLISH IT" ════════════════
 *
 * Owner, 2026-09-06, verbatim: *"for the trial ending the posts that are
 * leftover when the trial ends shuoldnt go up and should be paused"*.
 *
 * A creator schedules five posts across next month during their seven-day
 * trial, the trial runs out on day seven, they do not pick a plan — and every
 * one of those posts published anyway, on Ripple's money, to the creator's real
 * accounts. This is the refusal that stops that.
 *
 * ═══ WHAT "PAUSED" MEANS HERE: A DERIVED HOLD, NOT A WRITTEN STATE ═════════
 * NOTHING IS WRITTEN. The row keeps its `status: SCHEDULED`, its `scheduledAt`,
 * its `publishJobId`, its targets and its video. The publish path simply
 * declines to act on it while this predicate answers a sentence.
 *
 * That is deliberate, and the three alternatives were each worse:
 *   · a new `PostStatus` — `ScheduledPost` has no pause column and adding one
 *     is a migration plus every status consumer in the app; and a WRITTEN pause
 *     has to be UNWRITTEN by something, which is a second sweep that can fail.
 *   · `CANCELLED` — terminal, no exit, and the owner said PAUSE, not cancel.
 *   · `PENDING_APPROVAL` — needs a SECOND actor (a brand /approve, or the
 *     creator's /self-approve) to clear, so it would STRAND exactly the posts
 *     this hold protects. lib/posts/editor-hold.ts:46-51 rejected it for the
 *     same reason and for the same class of row.
 *
 * A derived hold cannot go stale, cannot half-apply, and needs no compensating
 * write when it releases. It is the same shape `editorHoldReason` already uses
 * on this exact code path, one guard higher.
 *
 * ═══ ⛳ HOW IT RESUMES — THE PART THAT MATTERS MOST ═════════════════════════
 * The creator buys a plan. `syncPlanFromStripe` writes `stripeSubscriptionId`,
 * {@link unpaidTrialOverAt} short-circuits FALSE on its very first line, and
 * the hold is gone. Nothing has to remember which posts were paused, because
 * nothing ever recorded that they were.
 *
 * From there the row republishes by ONE of two routes, in this order:
 *
 *   1. THE SLOT HAS NOT PASSED YET. The original BullMQ delayed job is still
 *      queued against the row's still-current `publishJobId`, so it fires at
 *      `scheduledAt` and publishes normally. The pause cost the creator
 *      nothing at all.
 *
 *   2. THE SLOT PASSED WHILE THEY WERE UNPAID. `recoverOverdueScheduledPosts`
 *      (lib/posts/recover-scheduled.ts) picks the row up on its next tick
 *      (~2 min) and re-enqueues it with a fresh job id. It publishes late.
 *
 * ⚠️ AND THE CEILING ON ROUTE 2 IS REAL, SO IT IS NAMED HERE. That sweep has a
 * `MAX_OVERDUE_MS` floor (7 days): a post whose slot passed more than a week
 * before the creator paid is NOT auto-recovered. It is not lost — the row is
 * still SCHEDULED, still visible, still carrying its video and targets, and the
 * operator STRANDED alert names it. The creator's own exit is to pick a new
 * time, which re-enqueues at any age. That ceiling is this sweep's DOCUMENTED
 * ruling for every overdue row, not something this hold invented; the point is
 * that a paused post is always recoverable BY A HUMAN ACTION, never deleted.
 *
 * ⛔ NOTHING IN THIS MODULE DELETES, CANCELS, RESCHEDULES OR RE-DATES A ROW.
 *
 * ═══ ⚠️ WHY THIS IS NOT A FOURTH REASON INSIDE `editorHoldReason` ══════════
 * That was the smaller diff and it is wrong. `editorHoldReason` has SIX
 * non-publish consumers — lib/review-link/gate.ts (may a brand SEE this cut?),
 * lib/inspiration/ask-planner-rows.ts (is this planner row removable?),
 * app/api/admin/edit-jobs/route.ts (`heldReason` in the ops list),
 * app/api/posts/[id]/route.ts's `canEnqueue`, lib/posts/retry-publish.ts and
 * components/creator-editing — and a lapsed trial is not an answer to ANY of
 * those questions. Folding it in would have hidden a brand's review link and
 * mislabelled an admin ops row because the creator had not paid.
 *
 * Pure module: a TYPE-ONLY Prisma import (erased at build) and lib/trial-gate,
 * which is itself pure. Importable from the Railway worker.
 */
import type { Prisma } from "@prisma/client";
import { unpaidTrialOverAt, type TrialFundedUser } from "@/lib/trial-gate";

/**
 * The one sentence a creator sees in their post's Activity list when a post is
 * paused by the trial boundary.
 *
 * ⚠️ IT MUST SURVIVE THE OWNER'S OWN RULE — *"a hold nobody is told about is
 * indistinguishable from the post disappearing"* — which is why the publish
 * path writes it to `PostLog` rather than only to Railway stdout.
 *
 * Every clause is true in every state this hold can fire in:
 *   · it does NOT promise the post will publish "at its scheduled time", which
 *     is false the moment that time has passed;
 *   · it does NOT say the post was cancelled or removed, because it was not;
 *   · it names the ONE action that releases it, which is the action the owner
 *     wants taken.
 */
export const TRIAL_LAPSED_HOLD_REASON =
  "Paused: your free trial ended before this post's scheduled time, so Ripple did not publish it. Nothing is lost — the post, its video and its accounts are all still here. Choose a plan and it goes out; if its time has already passed, pick a new one.";

/** Short label for a row chip / an email subject. */
export const TRIAL_LAPSED_HOLD_LABEL = "Paused: free trial ended";

/**
 * The row shape this hold judges: the OWNER's plan columns, exactly the four
 * {@link TrialFundedUser} reads.
 *
 * ⚠️ AN ABSENT `user` IS A HOLD, NOT A PASS — the opposite of
 * `EditorHoldRow.plannedEditRequests`, and deliberately so. That relation fails
 * OPEN because its client consumers legitimately do not ship it and a wrong
 * answer there is cosmetic. Here a wrong answer PUBLISHES A POST ON RIPPLE'S
 * MONEY, so a caller that forgot the join must fail CLOSED and be noticed. The
 * field is REQUIRED (nullable, not optional) so forgetting it is a compile
 * error rather than a silent publish.
 */
export interface TrialHoldRow {
  user: TrialFundedUser | null;
}

/**
 * The single publish-path predicate: a creator-facing sentence when the row
 * must be paused by the trial boundary, otherwise `null`.
 *
 * Shaped like `editorHoldReason` on purpose — same return contract, same
 * "callers log the sentence to PostLog so a missed slot is never silent" —
 * because it sits one guard above it on the same code path.
 *
 * @param now injected by every caller and by every test; never read from the
 *   ambient clock inside, so the boundary is drivable.
 */
export function trialLapsedHoldReason(
  row: TrialHoldRow,
  now: Date,
): string | null {
  // FAIL CLOSED. A row whose owner could not be read is not a row we may
  // publish on the strength of a missing join. See TrialHoldRow.
  if (!row.user) return TRIAL_LAPSED_HOLD_REASON;
  return unpaidTrialOverAt(row.user, now) ? TRIAL_LAPSED_HOLD_REASON : null;
}

/**
 * The Prisma mirror of the INVERSE of {@link trialLapsedHoldReason} — "this
 * row's owner is NOT a creator whose unpaid trial has run out". Spread into any
 * statement that must not act on a row the publish worker is guaranteed to
 * pause.
 *
 * ⛳ WHY IT EXISTS, AND IT IS NOT OPTIONAL. Without it
 * `recoverOverdueScheduledPosts` CAS-swaps and re-enqueues every paused post on
 * every ~2-minute tick, the worker pauses it every time, and each round trip
 * writes a WARN `PostLog` row into the creator's own Activity list — hundreds a
 * day, for as long as the creator stays unpaid. That is the exact pathology
 * lib/posts/editor-hold.ts:99-109 documents for reason 1; this arrives with the
 * lesson already learned rather than after it.
 *
 * IT CANNOT STRAND, for the same reason the editor exclusions cannot: the state
 * it excludes is not terminal. `stripeSubscriptionId` becoming non-null (the
 * creator subscribes) drops the row straight back into the sweep on the very
 * next tick, with no backfill and nothing to un-set.
 *
 * ⚠️ THE FOUR ARMS ARE THE FOUR SHORT-CIRCUITS OF `unpaidTrialOverAt`, IN
 * ORDER, NEGATED — a subscriber, an ADMIN, an account with no trial marker, and
 * a trial that has not run out yet. `gt: now` is the negation of the
 * predicate's `trialEndsAt <= now`, so the SQL and the TypeScript agree on the
 * exact instant rather than approximately. Pinned by this module's test.
 *
 * @param now the sweep's own clock, passed in rather than read here, so the
 *   query and the in-process predicate judge the same instant.
 */
export function notTrialLapsedWhere(
  now: Date,
): Prisma.ScheduledPostWhereInput {
  return {
    user: {
      OR: [
        { stripeSubscriptionId: { not: null } },
        { adminRole: "ADMIN" },
        { plan: "ADMIN" },
        { trialEndsAt: null },
        { trialEndsAt: { gt: now } },
      ],
    },
  };
}
