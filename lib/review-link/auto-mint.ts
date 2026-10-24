/**
 * MINT-ON-VIDEO-ATTACH — one shared entry point for all seven attach paths.
 *
 * Owner ruling (verbatim, 2026-07-26):
 *   "When a creator has a video on the road [row], either they upload it or it
 *    automatically uploads to the Drive. There should be a new one generated, a
 *    new link for that generated, and immediately the link can be sent to
 *    brands to approve the video or deny it"
 *
 * So: a video lands on a row -> a link exists, right then. No click, no opt-in.
 * NARROWED 2026-10-23 (owner, "do A"): only while the post's approval is on.
 * With approval off nothing is minted (`SKIPPED_APPROVAL_OFF`); turning
 * Require approval on mints through ./approval-toggle.ts.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * THIS REVERSES A DELIBERATE EARLIER DECISION. SAY SO OUT LOUD.
 *
 * `lib/review-link/token.ts` shipped with a written argument AGAINST eager
 * minting: "a token that exists is a token that can leak... eager minting would
 * arm a live capability URL for every post in the table". That argument was
 * correct and is now overruled by the owner, knowingly.
 *
 * THE SECOND HALF OF THAT REVERSAL LANDED AFTERWARDS, so do not read the
 * bound this file used to claim. This header originally said "NO BACKFILL —
 * this runs on an attach, so the 2,125 rows that already have a video get no
 * token", and offered that as the thing keeping eagerness bounded. It is no
 * longer true: `lib/review-link/backfill.ts` mints for exactly those rows,
 * because the owner's ruling is about ROWS ("on all Ripple rows if a Creator
 * has a video attached to the row"), not about future attach events, and a
 * creator whose video was attached last week could otherwise never get a link
 * at all. The owner was shown that number and took it.
 *
 * What carries the weight now is everything the original argument leaned on
 * second, all of it untouched: a 128-bit CSPRNG token scoped to exactly one
 * post, a 7-day expiry, revocation checked before expiry, two kill switches
 * re-evaluated on every public request, rate-limited actions, and an atomic
 * single-winner claim on the decision itself. Forward rate is ~41/day.
 * ────────────────────────────────────────────────────────────────────────────
 *
 * VERCEL / RAILWAY BOUNDARY. Four of the seven attach paths run in the Next.js
 * app on Vercel and three run in the BullMQ worker on Railway. This module is
 * therefore a plain lib module importing only `@/lib/prisma` and sibling
 * review-link files — the same shape as `lib/drive/slot-fill.ts`, which the
 * worker already imports. The worker imports lib; lib NEVER imports worker.
 *
 * IDEMPOTENCY AND ROTATION — the two behaviours the owner named, made explicit:
 *
 *   SAME video re-attached  -> KEEP the token. A re-run of a Drive import, a
 *     replayed job, or a second PATCH carrying the same videoId must not churn
 *     a URL the brand has already pasted into an email.
 *   DIFFERENT video         -> ROTATE. A new token is minted and the old URL
 *     stops resolving, because "the brand's link now silently shows a different
 *     video than the one they were sent" is the worse failure. This is the
 *     owner's "a new link for that generated".
 *
 * Telling those two apart REQUIRES `ScheduledPost.reviewLinkVideoId`. "videoId
 * is non-null now" is not enough: a row's videoId legitimately goes
 * null -> set -> null -> set (VA revision detach in `lib/va/brand-decision.ts`
 * then a Drive READY re-attach; slot-fill claim then rollback in
 * `worker/index.ts`), so without recording WHICH video the token belongs to
 * every re-attach would look like a replacement.
 */
import { prisma } from "@/lib/prisma";
import { EDIT_HOLD_REQUEST_SELECT } from "@/lib/posts/editor-hold";
import {
  publicReviewLinkAllowed,
  rawFootageOnly,
  reviewLinkApprovalOn,
  REVIEW_LINK_APPROVAL_SELECT,
} from "./gate";
import { generateReviewToken } from "./token";
import { REVIEW_LINK_TTL_MS } from "./constants";

export type ReviewLinkSyncOutcome =
  /** No token existed; one was created. */
  | "MINTED"
  /** A DIFFERENT video arrived; the old token is dead and a new one is live. */
  | "ROTATED"
  /** Same video, healthy token — left completely untouched. */
  | "KEPT"
  /** The row has no video attached. The owner's rule requires one. */
  | "SKIPPED_NO_VIDEO"
  /**
   * The only footage on the row is RAW: the post is out at an editor, or a
   * delivered cut has not been accepted yet. An org reviewer never sees raw
   * clips, so no link is minted until there is a finished video to point at.
   * The creator pressing "Use this video" re-triggers this sync and mints then.
   */
  | "SKIPPED_RAW_FOOTAGE"
  /**
   * Approval is off on this post (owner 2026-10-23, "do A"): no review link
   * exists unless Require approval is on, or a brand forces approval.
   */
  | "SKIPPED_APPROVAL_OFF"
  /** A kill switch is thrown (per-post or account-wide). */
  | "SKIPPED_SWITCHED_OFF"
  /** The link for THIS video was deliberately revoked; it stays dead. */
  | "SKIPPED_REVOKED"
  /** Another writer changed the row between our read and our write. */
  | "SKIPPED_RACE"
  /** The post no longer exists. */
  | "SKIPPED_GONE";

export interface ReviewLinkSyncResult {
  readonly outcome: ReviewLinkSyncOutcome;
  /**
   * The live token, when there is one.
   *
   * IT IS A BEARER CREDENTIAL. Callers use it to build a URL for the post's own
   * owner; NOTHING may log it, put it in an error message, or return it from a
   * list endpoint. Every call site in this repo discards it.
   */
  readonly token: string | null;
  readonly expiresAt: Date | null;
}

const NO_LINK = (outcome: ReviewLinkSyncOutcome): ReviewLinkSyncResult => ({
  outcome,
  token: null,
  expiresAt: null,
});

/**
 * Bring a post's review link in line with the video currently attached to it.
 *
 * Deliberately takes ONLY a post id and re-reads the row itself, rather than
 * accepting the caller's idea of the new videoId. Two reasons, both real:
 *
 *  1. It makes the function safe to call after ANY write, from any of the seven
 *     paths, without each caller reproducing the mint rules.
 *  2. It reads the COMMITTED state. The slot-fill path can claim a row and then
 *     roll the claim back (`worker/index.ts`); a caller-supplied videoId would
 *     have us mint for a video that no longer exists on the row. Re-reading
 *     means a rolled-back claim is simply seen as "no video". (And if a
 *     rollback happens AFTER we mint, the link is still harmless: `videoId` is
 *     re-checked on every public request, so the URL resolves to nothing.)
 *
 * Never throws for expected conditions; a database error still propagates, so
 * use `syncReviewLinkForPostSafe` at call sites where minting must never fail
 * the surrounding operation.
 */
export async function syncReviewLinkForPost(
  postId: string,
  now: Date = new Date(),
): Promise<ReviewLinkSyncResult> {
  const post = await prisma.scheduledPost.findUnique({
    where: { id: postId },
    select: {
      videoId: true,
      // The gate needs these to tell a finished cut from raw clips — a post out
      // at an editor, or holding an unaccepted delivery, must NOT mint a link.
      creativePhase: true, editClaimDueAt: true, editDeliveryDueAt: true,
      editedVideoId: true,
      autoFeedbackOverride: true,
      reviewPublicId: true,
      reviewLinkVideoId: true,
      reviewLinkExpiresAt: true,
      reviewLinkRevokedAt: true,
      user: { select: { reviewLinksDisabled: true } },
      plannedEditRequests: { select: EDIT_HOLD_REQUEST_SELECT },
      batchEditRequest: { select: EDIT_HOLD_REQUEST_SELECT },
      // Approval owns the link: no mint while it is off.
      ...REVIEW_LINK_APPROVAL_SELECT,
    },
  });
  if (!post) return NO_LINK("SKIPPED_GONE");

  const ownerLinksDisabled = post.user?.reviewLinksDisabled ?? false;

  // Eligibility is the gate's answer, never a local copy of it.
  const eligibility = {
    videoId: post.videoId,
    autoFeedbackOverride: post.autoFeedbackOverride,
    ownerLinksDisabled,
    creativePhase: post.creativePhase,
    editClaimDueAt: post.editClaimDueAt, editDeliveryDueAt: post.editDeliveryDueAt,
    editedVideoId: post.editedVideoId,
    plannedEditRequests: post.plannedEditRequests,
    batchEditRequest: post.batchEditRequest,
    creatorRequireApproval: post.creatorRequireApproval,
    campaign: post.campaign,
  };

  if (!publicReviewLinkAllowed(eligibility)) {
    if (post.videoId == null) return NO_LINK("SKIPPED_NO_VIDEO");
    // Raw clips are reported separately from a kill switch so the backfill's
    // outcome counts stay readable: "we deliberately skipped N unfinished
    // rows" is a very different report from "N users switched links off".
    if (rawFootageOnly(eligibility)) return NO_LINK("SKIPPED_RAW_FOOTAGE");
    if (!reviewLinkApprovalOn(eligibility)) return NO_LINK("SKIPPED_APPROVAL_OFF");
    return NO_LINK("SKIPPED_SWITCHED_OFF");
  }

  // Identity, not mere presence. A null `reviewLinkVideoId` alongside a real
  // token means the token's provenance is unknown (a row minted before this
  // column existed), and unknown fails toward ROTATE — breaking a link is
  // recoverable, showing a reviewer the wrong video is not.
  const sameVideo =
    post.reviewLinkVideoId != null && post.reviewLinkVideoId === post.videoId;

  // A revoked link stays revoked while the video is unchanged. Revocation is a
  // deliberate kill; if re-running an import quietly resurrected it, the
  // off-switch would be decorative. A genuinely DIFFERENT video is a different
  // artefact and does get a fresh link — that is the owner's rule, and the
  // revocation was about the video that is no longer there.
  if (post.reviewLinkRevokedAt != null && sameVideo) {
    return NO_LINK("SKIPPED_REVOKED");
  }

  const live =
    post.reviewPublicId != null &&
    post.reviewLinkRevokedAt == null &&
    post.reviewLinkExpiresAt != null &&
    post.reviewLinkExpiresAt > now;

  if (live && sameVideo) {
    return {
      outcome: "KEPT",
      token: post.reviewPublicId,
      expiresAt: post.reviewLinkExpiresAt,
    };
  }

  const rotating = post.reviewPublicId != null;
  const token = generateReviewToken();
  const expiresAt = new Date(now.getTime() + REVIEW_LINK_TTL_MS);

  // OPTIMISTIC CAS, guarded on BOTH the video we decided about and the token we
  // read. `videoId` in the where means a concurrent detach (VA revision,
  // slot-fill rollback) loses and we mint nothing; `reviewPublicId` means two
  // concurrent attach hooks cannot both mint — the loser sees count 0 and
  // reports SKIPPED_RACE rather than overwriting a token the winner may already
  // have handed to a human.
  const cas = await prisma.scheduledPost.updateMany({
    where: {
      id: postId,
      videoId: post.videoId,
      reviewPublicId: post.reviewPublicId,
    },
    data: {
      reviewPublicId: token,
      reviewLinkVideoId: post.videoId,
      reviewLinkCreatedAt: now,
      reviewLinkExpiresAt: expiresAt,
      // A rotation always clears the previous tombstone: the new token is a NEW
      // capability and must not inherit the old one's revocation.
      reviewLinkRevokedAt: null,
    },
  });
  if (cas.count !== 1) return NO_LINK("SKIPPED_RACE");

  return { outcome: rotating ? "ROTATED" : "MINTED", token, expiresAt };
}

/**
 * Fire-and-forget wrapper for call sites where minting must never fail the
 * operation that triggered it.
 *
 * A creator's upload, a Drive import, and a slot fill all succeeded BEFORE this
 * runs. Failing any of them because a link could not be minted would trade a
 * working publish pipeline for a share affordance — plainly the wrong way
 * round. The failure is logged WITHOUT the post id's token (there is none to
 * leak on a failure) and the next attach on that row retries naturally.
 */
export function syncReviewLinkForPostSafe(postId: string): Promise<void> {
  return syncReviewLinkForPost(postId).then(
    () => undefined,
    (err: unknown) => {
      console.warn(
        `[review-link] auto-mint failed for post ${postId} (non-fatal):`,
        err,
      );
    },
  );
}
