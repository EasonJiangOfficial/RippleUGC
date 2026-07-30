/**
 * The anonymous decisions: APPROVE, DENY, and DENY-WITH-A-REASON (feedback).
 *
 * DENY and FEEDBACK are the SAME outcome — `handleApprovalDecision(REJECTED)` —
 * separated only by whether the reviewer typed a reason. They are two buttons
 * rather than one because requiring a paragraph to say "no" is how you get
 * reviewers who say nothing at all, and a bare denial still tells the creator
 * far more than silence. Nothing about the decision differs between them; only
 * `rejectionReason` and the resulting public status (DENIED vs
 * CHANGES_REQUESTED) do.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * REUSE, NOT A FORK. Both actions delegate the business rules to the SAME
 * `handleApprovalDecision` the authenticated brand routes call
 * (`app/api/posts/[id]/approve/route.ts`). Nothing about the decision itself is
 * reimplemented here: the atomic PENDING_APPROVAL compare-and-set, the publish
 * enqueue with its rollback-on-enqueue-failure, the PostTarget cascade, the
 * ApprovalRecord stamping, the creator decision email, the Discord/Slack
 * message edits, the shared-feedback mirror, and the Ultra dispatch branch are
 * all the existing implementation. A second copy of those rules would diverge
 * and one of the two would silently be wrong.
 *
 * What this module adds on top, and ONLY this:
 *   1. provenance   — stamp that the decision arrived via the public link
 *   2. idempotency  — translate "already in the state you asked for" into a
 *                     success instead of an error, so a double-click, a
 *                     double-submit, and a browser retry all no-op
 *   3. state guard  — a clean 409 for a post that cannot be decided
 *   4. brand alert  — a loud notification, because the actor is anonymous
 *
 * The one change made INSIDE the shared core is the `viaPublicLink` option,
 * which swaps the 5-minute passed-due buffer for the 30-minute publish floor.
 * Authenticated callers omit it and are byte-identical to before.
 * ────────────────────────────────────────────────────────────────────────────
 */
import { prisma } from "@/lib/prisma";
import { handleApprovalDecision } from "@/lib/messaging";
import { createNotification } from "@/lib/notification-service";
import {
  REVIEW_DECIDED_VIA_PUBLIC_LINK,
  REVIEW_LINK_ACTOR_NAME,
} from "./constants";
import { toPublicStatus } from "./public-view";
import type { PublicReviewStatus } from "./types";

export type ReviewActionResult =
  | {
      readonly ok: true;
      readonly status: PublicReviewStatus;
      /** false = idempotent replay; the decision was already applied. */
      readonly applied: boolean;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
    };

/** Post statuses that mean "approved" for idempotency purposes. */
const APPROVED_STATUSES = new Set([
  "SCHEDULED",
  "PUBLISHING",
  "PUBLISHED",
  "PARTIALLY_PUBLISHED",
]);

/**
 * Apply an anonymous decision to a post that `resolveReviewLink` has already
 * validated the token for.
 *
 * @param postId  resolved from the TOKEN — never from client input.
 * @param brandId the campaign's brand, for the alert notification.
 * @param token   the token the caller presented. Folded into the authoritative
 *   stamp's `where` so revocation/expiry/rotation are enforced by the DATABASE
 *   at write time rather than only by `resolveReviewLink`'s earlier read (see
 *   the stamp below). Optional so existing callers keep compiling; when it is
 *   omitted the token-identity predicate is simply skipped and the other
 *   preconditions still apply.
 */
export async function applyReviewLinkDecision(
  postId: string,
  brandId: string | null,
  decision: "APPROVED" | "REJECTED",
  reason: string | null,
  token?: string,
): Promise<ReviewActionResult> {
  // Read the CURRENT status to decide between "apply", "idempotent replay",
  // and "clean refusal". This read is advisory only — the authoritative guard
  // is the atomic claim inside handleApprovalDecision, which is what actually
  // makes concurrent double-submits safe. This read exists to give a REPLAY a
  // 200 instead of the 409 the core would return.
  const current = await prisma.scheduledPost.findUnique({
    where: { id: postId },
    select: {
      status: true,
      rejectionReason: true,
      reviewDecidedVia: true,
      // The CREATOR, for the in-app denial notification below.
      userId: true,
    },
  });
  if (!current) {
    return { ok: false, status: 404, error: "Not found" };
  }

  // ── Idempotency ─────────────────────────────────────────────────────────
  // A repeat of a decision that ALREADY landed via this link is a success, not
  // an error: the caller's intent is satisfied and re-reporting it as a
  // conflict would make the page show a spurious failure after a retry.
  //
  // Gated on `reviewDecidedVia === PUBLIC_LINK` deliberately. If a post was
  // approved by an authenticated brand member, an anonymous "approve" is NOT
  // a replay of the reviewer's own action — it falls through to the state
  // guard below and is refused, so the link can never be used to rubber-stamp
  // and take credit for a decision it did not make.
  const viaLink = current.reviewDecidedVia === REVIEW_DECIDED_VIA_PUBLIC_LINK;
  if (viaLink) {
    if (decision === "APPROVED" && APPROVED_STATUSES.has(current.status)) {
      return {
        ok: true,
        applied: false,
        // `viaLink` (above) already proves a genuine decision was made
        // through THIS link, so `approvalWasRequired` is unconditionally true
        // here — no campaign lookup needed.
        status: toPublicStatus(current.status, current.rejectionReason, true),
      };
    }
    if (decision === "REJECTED" && current.status === "REJECTED") {
      return {
        ok: true,
        applied: false,
        status: toPublicStatus(current.status, current.rejectionReason, true),
      };
    }
  }

  // ── State-machine guard ─────────────────────────────────────────────────
  // Only a genuinely pending post can be decided. Approving an already-decided,
  // withdrawn, cancelled, failed, or draft post fails cleanly here rather than
  // corrupting state — and a post whose campaign ended is already out of
  // PENDING_APPROVAL, so it is covered by the same check.
  if (current.status !== "PENDING_APPROVAL") {
    return {
      ok: false,
      status: 409,
      error: "This video is no longer awaiting review.",
    };
  }

  // ── Provenance, stamped BEFORE the decision ─────────────────────────────
  // Order is deliberate. Stamping AFTER would lose the provenance entirely if
  // the process died between the decision and the stamp — and an approval with
  // no record that it came from an anonymous link is precisely the artefact we
  // must never produce. Stamping first, guarded on the post still being
  // PENDING_APPROVAL, means the worst case is the benign inverse: a stamp on a
  // post whose decision then failed, which we roll back below.
  //
  // ── AND it is the AUTHORITATIVE LINK RE-CHECK (cross-review finding) ──────
  // `resolveReviewLink` validated the token, its expiry, its revocation and
  // both kill switches in a SEPARATE earlier read. Between that read and this
  // write the brand can revoke the link — and the old `where` matched on id +
  // status only, so the stamp landed and publication was scheduled AFTER the
  // revocation had committed. Re-reading would just move the race; the fix is
  // to make the DATABASE enforce every precondition in the same atomic
  // statement that claims the row. If any predicate no longer holds, this
  // matches 0 rows and we refuse.
  //
  // `reviewDecidedAt` is captured in a local so the rollback below can target
  // OUR OWN stamp precisely (see there).
  const stampedAt = new Date();
  const stamp = await prisma.scheduledPost.updateMany({
    where: {
      id: postId,
      status: "PENDING_APPROVAL",
      // Token IDENTITY: this must still be the very link the caller presented.
      // A rotation (which mints a new token) invalidates this decision.
      ...(token != null ? { reviewPublicId: token } : {}),
      // The off-switch, honoured at the instant of the write.
      reviewLinkRevokedAt: null,
      // Expiry, evaluated by the DB against the same statement.
      reviewLinkExpiresAt: { gt: stampedAt },
      // A row whose video was detached has nothing to publish.
      videoId: { not: null },
      // PER-POST kill switch: `false` means "never link this one". null/true
      // are both allowed, so this cannot be written as `not: false` (SQL
      // `NOT (col = false)` is UNKNOWN for NULL and would wrongly exclude it).
      OR: [{ autoFeedbackOverride: null }, { autoFeedbackOverride: true }],
      // ACCOUNT-WIDE kill switch on the post's owner.
      user: { reviewLinksDisabled: false },
    },
    data: {
      reviewDecidedVia: REVIEW_DECIDED_VIA_PUBLIC_LINK,
      reviewDecidedAt: stampedAt,
    },
  });
  if (stamp.count === 0) {
    // Someone else moved the row between the read and the stamp.
    return {
      ok: false,
      status: 409,
      error: "This video is no longer awaiting review.",
    };
  }

  // ── The shared business rules ───────────────────────────────────────────
  // `decidedBy` takes the actor SENTINEL rather than a user id: the column is
  // a plain nullable String (not a User FK), and this mirrors the established
  // `PlatformPost.markedIrrelevantBy: "BRAND"` convention. There is no user id
  // to record — the owner accepted that this surface cannot answer "who".
  const result = await handleApprovalDecision(
    postId,
    null, // on-site decision: stamps EVERY pending ApprovalRecord, any platform
    decision,
    REVIEW_DECIDED_VIA_PUBLIC_LINK,
    REVIEW_LINK_ACTOR_NAME,
    undefined, // no platform interaction origin — not channel-bound
    { reason, viaPublicLink: true },
  );

  if (!result.success) {
    // ── Roll the provenance stamp back — UNCONDITIONALLY ON STATUS ──────────
    // CONFIDENTIALITY FIX (cross-review finding, 2026-07-30). This rollback
    // used to require `status: "PENDING_APPROVAL"`, which is precisely the
    // predicate that CANNOT hold in the race that matters:
    //
    //   1. an anonymous feedback request stamps PUBLIC_LINK here;
    //   2. an authenticated brand rejection concurrently wins the status
    //      transition and writes its own PRIVATE `rejectionReason`;
    //   3. `handleApprovalDecision` fails for us, so we land here;
    //   4. the old rollback matched 0 rows (the row is REJECTED now, not
    //      PENDING_APPROVAL) and the PUBLIC_LINK stamp SURVIVED;
    //   5. `toPublicReviewView` echoes `submittedFeedback` whenever provenance
    //      is PUBLIC_LINK — serving the BRAND'S PRIVATE NOTE about the
    //      creator's work to an anonymous holder of the link.
    //
    // So the rollback is keyed on OUR OWN stamp instead of on the status:
    // `reviewDecidedAt: stampedAt` is the exact value we wrote moments ago, so
    // this can only ever clear the stamp THIS call made. A concurrent public
    // decision that genuinely succeeded wrote a different timestamp and is
    // therefore untouched. If two calls ever collided on the same millisecond
    // the loser could clear the winner's provenance — which under-claims a
    // decision rather than leaking anything, the safe direction this module
    // consistently chooses.
    await prisma.scheduledPost.updateMany({
      where: {
        id: postId,
        reviewDecidedVia: REVIEW_DECIDED_VIA_PUBLIC_LINK,
        reviewDecidedAt: stampedAt,
      },
      data: { reviewDecidedVia: null, reviewDecidedAt: null },
    });
    const conflict =
      typeof result.error === "string" && result.error.startsWith("Post is already");
    return {
      ok: false,
      status: conflict ? 409 : 400,
      error: conflict ? "This video is no longer awaiting review." : (result.error ?? "Could not apply your decision."),
    };
  }

  // ── Loud brand notification ─────────────────────────────────────────────
  // The actor is anonymous and the approve path publishes irreversibly, so the
  // brand MUST find out immediately — this notification plus the 30-minute
  // hold are what make a mistaken or malicious link decision survivable.
  // Best-effort: the decision has already happened and must stand.
  const denialWasReasoned = decision === "REJECTED" && Boolean(reason?.trim());
  if (brandId) {
    createNotification({
      userId: brandId,
      type: decision === "APPROVED" ? "BRAND_APPROVED" : "BRAND_REJECTED",
      title:
        decision === "APPROVED"
          ? "A video was approved via public review link"
          : denialWasReasoned
            ? "Changes were requested via public review link"
            : "A video was denied via public review link",
      body:
        decision === "APPROVED"
          ? "Someone with the public review link approved this video. It publishes in 30 minutes — open the post to cancel if this was not expected."
          : denialWasReasoned
            ? "Someone with the public review link requested changes on this video."
            : "Someone with the public review link denied this video. No reason was given.",
      linkUrl: `/posts/${postId}`,
    }).catch(() => {});
  } else if (decision === "APPROVED" && current.userId) {
    // ── OWN-CAMPAIGN APPROVE: the creator IS the party that must be told ────
    //
    // `brandId` is null here, so the loud alert above never fires. Before the
    // creator-side "Require approval" toggle that was fine: no own-campaign
    // post could ever be in PENDING_APPROVAL, so this branch was unreachable
    // (see the rewritten note in ./gate.ts). It is reachable now, and it is the
    // single most consequential thing this module can do — an anonymous holder
    // of a link has just scheduled a publish to the CREATOR'S OWN connected
    // social accounts. Nobody else is watching that campaign.
    //
    // The 30-minute publish floor (LINK_APPROVAL_PUBLISH_BUFFER_MS, applied
    // inside handleApprovalDecision for viaPublicLink decisions) is the undo
    // window this alert exists to spend, and the undo it points at is
    // POST /api/posts/[id]/review-link/cancel — the creator-scoped cancel that
    // shipped alongside this branch precisely so the instruction is true.
    //
    // Deduped per post: a genuine re-decision after a cancel is a new event,
    // but a retry is not. Best-effort — the decision has already happened and
    // must stand regardless of whether the notification writes.
    createNotification({
      userId: current.userId,
      type: "BRAND_APPROVED",
      title: "Your video was approved via its review link",
      body: "Someone with this post's review link approved it. It publishes in 30 minutes — open the post to cancel if this was not expected.",
      linkUrl: `/posts/${postId}`,
      dedupeKey: `review-link-approved:${postId}`,
    }).catch(() => {});
  }

  // ── Creator notification on a DENIAL ────────────────────────────────────
  // The creator already receives an email (`sendApprovalDecisionEmail`, fired
  // inside `handleApprovalDecision`'s atomic-claim winner branch) and an SSE
  // status flip. Neither lands in the bell, and every other creator-facing
  // event in this codebase does — POST_PUBLISHED alone has 1,499 inbox rows.
  //
  // A denial arriving ONLY by email is the gap that matters most here: the
  // person who made this decision is anonymous and unreachable, so the creator
  // cannot ask them what happened. They need to see it where they see
  // everything else. `createNotification` writes the inbox row and honours the
  // user's per-type email preference in one call, deduped so a replay cannot
  // double-notify.
  //
  // Approvals on a BRAND campaign get no creator notification on purpose: an
  // approved post publishes, and POST_PUBLISHED already tells that story
  // without adding a second bell entry for the same event — and the brand,
  // which owns the gate, got the loud alert above. An approval on an OWN
  // campaign is the opposite case and IS notified; see the else-branch there.
  if (decision === "REJECTED" && current.userId) {
    createNotification({
      userId: current.userId,
      type: "BRAND_REJECTED",
      title: denialWasReasoned
        ? "Changes requested on your video"
        : "Your video was denied",
      body: denialWasReasoned
        ? `A reviewer asked for changes: ${reason!.trim()}`
        : "A reviewer denied this video through the brand review link. No reason was given.",
      linkUrl: `/posts/${postId}`,
      // One notification per decision, not per retry. The timestamp is the
      // decision's, so an idempotent replay (which returns before reaching this
      // code at all) and a genuine re-decision stay distinguishable.
      dedupeKey: `review-link-denied:${postId}`,
    }).catch(() => {});
  }

  const after = await prisma.scheduledPost.findUnique({
    where: { id: postId },
    select: { status: true, rejectionReason: true },
  });

  return {
    ok: true,
    applied: true,
    // A decision was JUST applied above (the atomic PENDING_APPROVAL claim
    // succeeded), so this is provably a genuine approval/rejection — pass
    // `true` directly rather than looking up campaign settings.
    status: after
      ? toPublicStatus(after.status, after.rejectionReason, true)
      : decision === "APPROVED"
        ? "APPROVED"
        : denialWasReasoned
          ? "CHANGES_REQUESTED"
          : "DENIED",
  };
}
