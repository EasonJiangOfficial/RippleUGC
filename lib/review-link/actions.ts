import { isLegacyPublishTransport } from "@/lib/swello/publish-transport";
/**
 * The anonymous decisions: APPROVE and DENY — each with OPTIONAL feedback.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * FEEDBACK IS ORTHOGONAL TO THE DECISION (owner, 2026-07-30, verbatim):
 *   "feedback should not be tied to deny or approve status. Feedback should be
 *    like an additional thing that could be added on top of the deny or accept
 *    status."
 *
 * It used to be coupled: feedback WAS a denial (`/feedback` = reject + reason),
 * so a reviewer who wanted to say "yes, and tighten the intro next time" had to
 * choose between approving silently and denying a video they were happy with.
 * All four combinations are now first-class — approve/deny x note/no-note.
 *
 * The note is persisted to `ScheduledPost.reviewFeedback`, a decision-agnostic
 * column, INSIDE the same atomic provenance stamp as `reviewDecidedVia` /
 * `reviewDecidedAt` (see the stamp below) — so a note can never exist on a row
 * without the decision that carried it, and the failure rollback clears both
 * together.
 *
 * `rejectionReason` is STILL written on a denial, unchanged, by
 * `handleApprovalDecision`. It is not superseded: the campaign feedback feed,
 * BrandFeedbackCard, the brand queue, the platform reject modals and the
 * decision email all read it, and it is what makes `toPublicStatus` report
 * CHANGES_REQUESTED rather than a bare DENIED. On a deny-with-feedback the same
 * string lands in both columns. On an APPROVE it stays null — the approve arm of
 * `handleApprovalDecision` nulls it, and filing an approval's note in a column
 * every reader interprets as "why this was rejected" would put approved posts
 * into the rejection feed.
 * ────────────────────────────────────────────────────────────────────────────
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
import { normalizeRejectReason } from "@/lib/messaging/decision";
import { createNotification } from "@/lib/notification-service";
import { publishPostEvent } from "@/lib/redis-pubsub";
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
      /** A boosted refusal code (BOOSTED_APPROVAL_TOO_LATE, BOOSTED_MIN_LEAD_TIME). */
      readonly code?: string;
    };

/** A held Boosted post already scheduled with Swello is decidable here too
 * (spec §2.2): approval is only the posting gate. */
const HELD_AT_SWELLO_TRANSPORTS = ["SWELLO", "SWELLO_PENDING"];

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
 * @param feedback the reviewer's OPTIONAL note, valid with EITHER decision (see
 *   the header). Normalized here with the same `normalizeRejectReason` every
 *   other surface uses, so trimming, empty→null and the 1000-char clamp are
 *   identical whichever door the text came through. On REJECTED it is also
 *   forwarded as the reject reason, which is what keeps `rejectionReason` and
 *   every existing consumer of it working exactly as before.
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
  feedback: string | null,
  token?: string,
): Promise<ReviewActionResult> {
  // ONE normalization at the boundary — every persistence site below uses this
  // value, so the note stored on an approval and the note stored on a denial
  // can never differ in shape.
  const note = normalizeRejectReason(feedback);
  // The reject REASON is the note, but ONLY on a denial. An approve must leave
  // `rejectionReason` null (see the header): `handleApprovalDecision` already
  // ignores the reason on its APPROVED arm, and passing null makes that
  // explicit here rather than relying on the callee's arm to swallow it.
  const reason = decision === "REJECTED" ? note : null;
  // Read the CURRENT status to decide between "apply", "idempotent replay",
  // and "clean refusal". This read is advisory only — the authoritative guard
  // is the atomic claim inside handleApprovalDecision, which is what actually
  // makes concurrent double-submits safe. This read exists to give a REPLAY a
  // 200 instead of the 409 the core would return.
  const current = await prisma.scheduledPost.findUnique({
    where: { id: postId },
    select: {
      status: true,
      publishTransport: true,
      rejectionReason: true,
      reviewDecidedVia: true,
      // The CREATOR, for the in-app denial notification below.
      userId: true,
      // WHICH VIDEO this decision is about — stamped alongside the provenance
      // below. Read here rather than derived later so the stamp records the
      // video that was attached when the reviewer decided, and so the stamp's
      // own `where` can PIN to it (see there).
      videoId: true,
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

  if (!isLegacyPublishTransport(current) && !HELD_AT_SWELLO_TRANSPORTS.includes(current.publishTransport ?? "")) {
    return { ok: false, status: 409, error: "This post cannot be changed through this review link." };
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
      // The transport read above, pinned: a legacy row stays legacy, a held
      // Boosted row stays with Swello.
      publishTransport: current.publishTransport,
      status: "PENDING_APPROVAL",
      // Token IDENTITY: this must still be the very link the caller presented.
      // A rotation (which mints a new token) invalidates this decision.
      ...(token != null ? { reviewPublicId: token } : {}),
      // The off-switch, honoured at the instant of the write.
      reviewLinkRevokedAt: null,
      // Expiry, evaluated by the DB against the same statement.
      reviewLinkExpiresAt: { gt: stampedAt },
      // A row whose video was detached has nothing to publish — AND, when we
      // read a video above, the stamp is PINNED to that exact id. Pinning is
      // strictly stronger than `not: null` and it is what makes
      // `reviewDecidedVideoId` below provably the video this decision was
      // about: if the creator swapped the cut between our read and this write,
      // this matches 0 rows and we refuse rather than stamping the wrong id.
      videoId: current.videoId != null ? current.videoId : { not: null },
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
      // WHICH VIDEO was decided on, in the SAME atomic statement as the
      // provenance — on BOTH decisions, approve and deny alike, because both
      // directions need the anchor:
      //   DENY    → resubmit is refused until this differs from the attached
      //             video ("I just hit resubmit without doing anything and it
      //             worked" — lib/review-link/resubmit-gate.ts);
      //   APPROVE → swapping the video afterwards supersedes the approval and
      //             re-holds the post, instead of publishing an unreviewed cut
      //             under a stamp that describes a video that is gone.
      // The `where` above pins `videoId` to this same id, so this can never
      // record a video other than the one the reviewer actually decided on.
      reviewDecidedVideoId: current.videoId,
      // The reviewer's note rides WITH the provenance, in the same statement,
      // for both decisions. Three consequences, all wanted:
      //   - a note can never be on a row without the decision that carried it;
      //   - it is written under the SAME full precondition set (token identity,
      //     revocation, expiry, both kill switches), so a revoked link cannot
      //     leave a note behind even if it loses the decision race;
      //   - the rollback below clears it together with the stamp.
      // Unconditional (`note` is null when the reviewer typed nothing), so a
      // decision with no note explicitly CLEARS any note from a previous cycle
      // rather than letting stale text masquerade as this reviewer's words.
      reviewFeedback: note,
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
      // `reviewFeedback` is cleared WITH the stamp, and this is the same
      // confidentiality argument one level down: leaving an orphaned note on a
      // row whose decision failed would echo it back through
      // `toPublicReviewView` on the next GET (whose gate is the provenance we
      // are removing right here) while the row's real state was written by
      // somebody else entirely.
      data: {
        reviewDecidedVia: null,
        reviewDecidedAt: null,
        reviewDecidedVideoId: null,
        reviewFeedback: null,
      },
    });
    const conflict =
      typeof result.error === "string" && result.error.startsWith("Post is already");
    return {
      ok: false,
      status: conflict || result.code === "BOOSTED_APPROVAL_TOO_LATE" ? 409 : 400,
      error: conflict ? "This video is no longer awaiting review." : (result.error ?? "Could not apply your decision."),
      ...(result.code ? { code: result.code } : {}),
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
          ? // An approval WITH a note is a different event to a silent one: the
            // brand is being told both that the video ships and that the
            // reviewer left something for the creator. Quote it, exactly as the
            // denial arm below already does.
            note
            ? `Someone with the public review link approved this video and left a note: ${note}. It publishes in 30 minutes. Open the post and use "Undo approval" to stop it — undoing does not refund credits already spent.`
            : `Someone with the public review link approved this video. It publishes in 30 minutes. Open the post and use "Undo approval" to stop it — undoing does not refund credits already spent.`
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
    // ⚠️ DEDUPED PER **DECISION**, NOT PER POST — AND THE OLD COMMENT HERE WAS
    // WRONG (2026-08-15). It read "a genuine re-decision after a cancel is a new
    // event, but a retry is not" while the key was a bare `${postId}`, which
    // cannot tell those two apart: both produce the same key, so the SECOND
    // decision was silently swallowed and the creator was told nothing about an
    // anonymous link holder scheduling a publish for the second time.
    //
    // `stampedAt` is the provenance timestamp this very call wrote in the atomic
    // stamp above, so it is one value per APPLIED decision. An idempotent replay
    // never reaches this code (it returns at the replay branch), and a genuine
    // re-decision after `cancelLinkApproval` writes a new stamp and therefore a
    // new key. Best-effort — the decision has already happened and must stand
    // regardless of whether the notification writes.
    createNotification({
      userId: current.userId,
      type: "BRAND_APPROVED",
      title: "Your video was approved via its review link",
      body: note
        ? `Someone with this post's review link approved it and left a note: ${note}. It publishes in 30 minutes. Open the post and use "Undo approval" to stop it — undoing does not refund credits already spent.`
        : `Someone with this post's review link approved it. It publishes in 30 minutes. Open the post and use "Undo approval" to stop it — undoing does not refund credits already spent.`,
      linkUrl: `/posts/${postId}`,
      dedupeKey: `review-link-approved:${postId}:${stampedAt.getTime()}`,
    }).catch(() => {});
  } else if (decision === "APPROVED" && note && current.userId) {
    // ── BRAND-CAMPAIGN APPROVE **WITH A NOTE** ──────────────────────────────
    // The comment on the DENIAL block below explains why a brand-campaign
    // APPROVAL deliberately sends the creator nothing: POST_PUBLISHED already
    // tells that story, and a second bell entry for the same event is noise.
    //
    // A note breaks that argument, and only that argument. POST_PUBLISHED
    // carries no reviewer text, so without this the creator's only route to a
    // note left on an APPROVED video is to happen to open the post. The
    // notification exists for the NOTE, not for the approval — which is why it
    // is gated on `note` and why a silent brand-campaign approval is still
    // byte-identical to before.
    createNotification({
      userId: current.userId,
      type: "BRAND_APPROVED",
      title: "Your video was approved, with a note",
      body: `A reviewer approved this video and left a note: ${note}`,
      linkUrl: `/posts/${postId}`,
      dedupeKey: `review-link-approved:${postId}:${stampedAt.getTime()}`,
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
      // ONE NOTIFICATION PER DECISION, NOT PER POST. The old key was a bare
      // `${postId}` under a comment claiming "the timestamp is the decision's" —
      // it was not, no timestamp was in the key, so a legitimate SECOND denial
      // (reachable because `cancelLinkApproval` exists to undo the first
      // decision) collided with the first and was dropped. `stampedAt` is the
      // provenance instant this call wrote; an idempotent replay returns before
      // reaching this code at all, so retries still collapse to one row.
      dedupeKey: `review-link-denied:${postId}:${stampedAt.getTime()}`,
    }).catch(() => {});
  }

  const after = await prisma.scheduledPost.findUnique({
    where: { id: postId },
    select: { status: true, rejectionReason: true },
  });

  // ── Push the new status to anyone watching the post LIVE ────────────────
  //
  // Owner 2026-07-31, verbatim: "it updated but not instantly when the reviewer
  // denied it". Two independent reasons, and this is the second of them: NO
  // decision path in this module ever published to the post's Redis channel, so
  // `GET /api/posts/[id]/events` — which does nothing but relay
  // `post-events:<id>` — had nothing to relay. The creator's screen only caught
  // up on a manual reload. (The first reason is that the creator's slide-out
  // did not even OPEN the stream for a post at PENDING_APPROVAL; fixed in
  // components/posts/PlannerSlideout.tsx.)
  //
  // `publishPostEvent` is the SAME helper every other status writer uses — the
  // PATCH route, the worker's publish path. A second pub/sub mechanism next to
  // it would be one more thing to keep in lockstep with the subscriber.
  //
  // AFTER the decision has committed, and NEVER able to undo it. The decision
  // is already durable at this point; a Redis outage must degrade to "the page
  // refreshes a bit later", never to a 500 on a decision that actually landed.
  // `publishPostEvent` already swallows its own errors, and this catch is the
  // belt to that braces — it is what makes the guarantee independent of that
  // helper's internals.
  //
  // Deliberately NOT reached by the idempotent-replay returns above: nothing
  // changed on a replay, so there is no event, and a subscriber must not be
  // told a decision happened twice.
  try {
    publishPostEvent(postId, {
      status:
        after?.status ?? (decision === "APPROVED" ? "SCHEDULED" : "REJECTED"),
    });
  } catch {
    // Non-critical side effect on a committed decision — same rule as the
    // notifications above.
  }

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
