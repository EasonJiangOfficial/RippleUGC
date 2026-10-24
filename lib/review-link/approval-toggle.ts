/**
 * "Require approval before publishing" OWNS the public review link's lifecycle.
 *
 * Owner ruling (verbatim, 2026-08-20):
 *   "this should be enabled by default, it should be a thing the user would
 *    need to opt out for if the user opts out the public link is deleted if
 *    they turn it back on the public link is restored"
 *
 * The coupling is not decoration. The public link IS how approval happens: the
 * creator sends it to whoever approves. Turning the hold off means nobody is
 * approving anything, so a URL that keeps resolving is a live public capability
 * the creator believes they switched off.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHAT "DELETED" MEANS HERE — REVOKED, NOT ROW-DELETED.
 *
 * Opting out calls `revokeReviewLink`, which stamps `reviewLinkRevokedAt`. The
 * row and its dead token stay. A holder of the already-shared URL gets the
 * REVOKED screen, not a bare 404 — `resolveReviewLink` checks revocation FIRST,
 * before expiry and before the eligibility gate, so the kill is immediate and
 * survives every later re-read. Deleting the columns instead would answer the
 * same URL with a flat NOT_FOUND, lose the audit trail of what was shared, and
 * buy nothing: either way the URL stops working, which is the requirement.
 *
 * WHAT "RESTORED" MEANS — A FRESH TOKEN, NOT THE OLD ONE.
 *
 * Opting back in clears the tombstone AND the dead token, then re-mints through
 * `syncReviewLinkForPost` — so the creator gets a working link again at a NEW
 * URL, and the URL they had already sent out STAYS dead.
 *
 * That is deliberate, and it is the less convenient of the two options. The
 * alternative (revive the same token) would mean a URL that someone was told
 * was switched off silently comes back to life in their inbox, with no signal
 * to anyone that it did. Whoever holds the old link was, by the creator's own
 * action, cut off; re-arming their access without the creator sharing anything
 * is the failure this rotation exists to prevent. The cost is that the creator
 * re-sends a link, which is the same cost the auto-mint already imposes on
 * every video swap (`ROTATED`), so it is a cost this product already charges.
 *
 * A DECISION ALREADY RECORDED SURVIVES A DELETE AND A RESTORE, UNTOUCHED.
 *
 * `reviewDecidedVia` / `reviewDecidedAt` are NOT cleared by either half. This
 * is the opposite of resurrecting a stale approval — it is refusing to rewrite
 * history. The reviewer's decision genuinely happened, and it has already moved
 * the row (a link approval sets SCHEDULED plus a `publishJobId`, and
 * `cancelLinkApproval` keys on exactly that provenance to offer the 30-minute
 * undo). Clearing the stamp would strand a scheduled post with no record of why
 * it is scheduled and no way to pull it back. What the toggle governs is who
 * can REACH the surface, never what was decided on it. Undoing a decision is
 * `POST /api/posts/[id]/review-link/cancel`, and it stays the only way.
 *
 * Nothing here can put a reviewer in front of raw clips: the restore mints only
 * through `syncReviewLinkForPost`, whose eligibility is `publicReviewLinkAllowed`
 * (which refuses raw footage), and `resolveReviewLink` re-checks the same gate
 * on every public request regardless of this toggle's state.
 * ────────────────────────────────────────────────────────────────────────────
 */
import { prisma } from "@/lib/prisma";
import { syncReviewLinkForPost } from "./auto-mint";
import { revokeReviewLink } from "./token";

export type ApprovalToggleLinkOutcome =
  /** Opted out: the live link was killed. */
  | "REVOKED"
  /** Opted out, but there was nothing live to kill. */
  | "NOTHING_TO_REVOKE"
  /** Opted back in: the tombstone was cleared and a NEW token minted. */
  | "RESTORED"
  /**
   * Opted in on a post that never had a link (owner 2026-10-23, "do A": with
   * approval off no link is minted, so turning it ON is what mints one), or
   * whose untombstoned token named a video no longer attached (a NEW URL).
   */
  | "MINTED"
  /**
   * Opted back in with no tombstone to clear — the link was already healthy (or
   * was never eligible for one). Left completely alone: re-saving the toggle ON
   * must not churn a URL the creator has already sent.
   */
  | "UNCHANGED";

/**
 * Bring a post's public review link in line with a JUST-WRITTEN
 * `creatorRequireApproval` value.
 *
 * Call AFTER the column is committed, and only when the value actually CHANGED
 * — this rotates a token, so running it on every unrelated PATCH would break
 * links nobody asked to break.
 *
 * Never throws for an expected condition; a database error propagates, so PATCH
 * call sites use `applyApprovalToggleToReviewLinkSafe`.
 */
export async function applyApprovalToggleToReviewLink(
  postId: string,
  requireApproval: boolean,
): Promise<ApprovalToggleLinkOutcome> {
  if (!requireApproval) {
    const { revoked } = await revokeReviewLink(postId);
    return revoked ? "REVOKED" : "NOTHING_TO_REVOKE";
  }

  // Scoped to a REVOKED row on purpose. A post whose link is alive falls
  // through with count 0 and is left alone, so the creator's already-shared
  // URL survives a redundant "turn it on" save. A post with no link at all
  // (approval was off, so nothing was minted) gets its FIRST one.
  const cleared = await prisma.scheduledPost.updateMany({
    where: { id: postId, reviewLinkRevokedAt: { not: null } },
    data: {
      // Dropping the token as well as the tombstone is what makes the restore
      // a ROTATION. Leaving it would hand the old URL back to whoever has it.
      reviewPublicId: null,
      reviewLinkVideoId: null,
      reviewLinkCreatedAt: null,
      reviewLinkExpiresAt: null,
      reviewLinkRevokedAt: null,
    },
  });
  if (cleared.count === 0) {
    // No tombstone. A token minted for the video still attached is left exactly
    // as before. A row with NO token gets its first one, and a token minted for
    // a DIFFERENT (or unknown) video is rotated: with approval off a swap does
    // not rotate (sync stops at SKIPPED_APPROVAL_OFF), so turning approval on
    // must not revive a URL that would show the new video.
    const row = await prisma.scheduledPost.findUnique({
      where: { id: postId },
      select: { reviewPublicId: true, reviewLinkVideoId: true, videoId: true },
    });
    if (row == null) return "UNCHANGED";
    if (
      row.reviewPublicId != null &&
      row.reviewLinkVideoId != null &&
      row.reviewLinkVideoId === row.videoId
    ) {
      return "UNCHANGED";
    }
    const first = await syncReviewLinkForPost(postId);
    return first.outcome === "MINTED" || first.outcome === "ROTATED"
      ? "MINTED"
      : "UNCHANGED";
  }

  // Mints through the ONE shared entry point, so the raw-footage gate, the
  // approval rule, both kill switches, and the CAS all apply to a restore
  // exactly as they do to a first attach. An ineligible row gets no token back.
  const result = await syncReviewLinkForPost(postId);
  return result.token != null ? "RESTORED" : "UNCHANGED";
}

/**
 * Fire-and-forget wrapper. The creator's toggle has already been persisted when
 * this runs; failing their save because a link could not be rotated would trade
 * the setting they asked for against a share affordance.
 */
export function applyApprovalToggleToReviewLinkSafe(
  postId: string,
  requireApproval: boolean,
): Promise<void> {
  return applyApprovalToggleToReviewLink(postId, requireApproval).then(
    () => undefined,
    (err: unknown) => {
      console.warn(
        `[review-link] approval-toggle link sync failed for post ${postId} (non-fatal):`,
        err,
      );
    },
  );
}
