/**
 * THE gate for the anonymous public review link.
 *
 * Every surface that mints, serves, or acts on a link funnels through
 * `publicReviewLinkAllowed` — the auto-mint on video attach, the manual mint
 * endpoint, the public GET, approve, deny, and feedback. That is the point: the
 * question "may this post have a public link?" is answered in exactly ONE
 * place, so it cannot drift between the code that creates a URL and the code
 * that honours it.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHAT CHANGED ON 2026-07-26, AND WHY — READ THIS BEFORE ADDING A CONDITION.
 *
 * This gate used to require a TWO-PARTY opt-in: `User.autoFeedbackEnabled` true
 * on BOTH the creator and the brand, plus `campaign.brandId != null`. It
 * defaulted to false on both sides and no UI or API ever wrote it, so the
 * result was measurable and total: 0 of 3,985 posts ever minted a link.
 *
 * Owner ruling (verbatim):
 *   "There shouldn't be auto feedback. The link itself should be just on all
 *    posts, on all Ripple rows If a Creator has a video attached to the row"
 *
 * So the consent gate is GONE. Three specific conditions were removed, and
 * each one's disappearance is a deliberate decision, not an oversight:
 *
 *   1. CREATOR CONSENT (`creatorAutoFeedbackEnabled`). The creator's veto over
 *      an anonymous stranger publishing to the creator's OWN connected social
 *      account. Traded away by owner decision. Nothing replaces the veto
 *      itself; what compensates is that the creator SEES the live link on
 *      their own post card and slide-out (components/posts/ReviewLinkShare)
 *      and can have it revoked, plus the account-wide off-switch below.
 *   2. BRAND CONSENT (`brandAutoFeedbackEnabled`). Same, brand side.
 *   3. `campaign.brandId != null`. Dropped because the owner said "all Ripple
 *      rows", and because the slide-out affordance is explicitly for the
 *      CREATOR ("so a creator can just click on it and view it themself") —
 *      which only makes sense on their own rows.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHAT CHANGED AGAIN ON 2026-07-30 — THE BOUND ON (3) IS GONE. READ THIS.
 *
 * Until now this file argued that dropping the brand condition was safe
 * "by construction": ACTING on a link required the post to be
 * PENDING_APPROVAL, and only a brand-sponsored campaign with approval
 * configured ever put a post there, so a creator-own row's link was VIEW-ONLY
 * and could never approve or deny anything.
 *
 * THAT IS NO LONGER TRUE, and it is not an oversight. `lib/approval/gate.ts`
 * now has a CREATOR branch: a post whose composer set
 * `ScheduledPost.creatorRequireApproval = true` on a campaign with no brand is
 * held at PENDING_APPROVAL. Owner directive (2026-07-29), verbatim: a creator
 * on an open campaign "still ha[s] a campaign manager that's approving their
 * videos", that manager is NOT a Ripple user, and the review link is how they
 * approve. So an anonymous holder of such a link CAN now schedule a publish to
 * the creator's OWN connected social accounts. That is the requested feature,
 * not a hole — but the old compensating control is spent, so it was replaced:
 *
 *   - the hold is OPT-IN PER POST and requires an explicit `true` written by
 *     the composer. No campaign, folder, or account setting can arm it, and the
 *     column has no database default, so no already-existing row was armed;
 *   - an approve through the link on an own campaign now raises a CREATOR
 *     notification immediately (`lib/review-link/actions.ts`) — the own-campaign
 *     analogue of the brand's loud alert, which never fired for these rows;
 *   - the 30-minute publish floor (`LINK_APPROVAL_PUBLISH_BUFFER_MS`) now has a
 *     creator-usable undo behind it: `POST /api/posts/[id]/review-link/cancel`.
 *     The brand-scoped cancel 404s on `brandId == null`, so without that route
 *     the notification would have pointed at an undo nobody could perform;
 *   - the creator never DEPENDS on the link: `POST /api/posts/[id]/self-approve`
 *     releases their own held post in-app, so a lost or dead link cannot strand
 *     a post.
 *
 * Both kill switches below still apply to these rows unchanged, and they are
 * now the creator's pre-emptive control: `autoFeedbackOverride === false` kills
 * one post's link, `User.reviewLinksDisabled` kills all of them, and both are
 * re-evaluated on EVERY public request — including the approve.
 * ────────────────────────────────────────────────────────────────────────────
 *
 * WHAT SURVIVED, because removing an opt-in is not the same as removing safety:
 *   - a video must be attached (below) — checked at MINT time AND re-checked on
 *     every public request, because `videoId` can be set back to null after a
 *     link is minted (`lib/va/brand-decision.ts`, slot-fill rollback in
 *     `worker/index.ts`), which would otherwise leave a live URL pointing at a
 *     videoless row;
 *   - the PER-POST kill switch (`autoFeedbackOverride === false`);
 *   - the ACCOUNT-WIDE kill switch (`User.reviewLinksDisabled`), which is the
 *     replacement for the bulk off-switch the two-party toggle used to provide:
 *     one flag kills every already-minted link for that user instantly, because
 *     `resolveReviewLink` re-evaluates this gate on EVERY request.
 * ────────────────────────────────────────────────────────────────────────────
 *
 * RELATIONSHIP TO `postNeedsApproval` (lib/approval/gate.ts) — CHANGED
 * 2026-10-23. Owner, verbatim: "it generated an approval link even though the
 * default was off ... why did it generate a link for it?", then "do A": a post
 * has a review link ONLY when its effective approval is on. So this gate now
 * READS `postNeedsApproval` (`reviewLinkApprovalOn` above): the creator's own
 * Require approval, or a brand's forced approval. Approval off means no mint,
 * no card on any surface, and an already-minted link answers NOT_ENABLED on
 * its next request — no data write. The 2026-08-20 toggle coupling
 * (./approval-toggle.ts: off = revoke, on = restore at a NEW token) is
 * unchanged. A link still outlives the decision itself: the action buttons
 * appear only while the post is genuinely awaiting one (`availableActionsFor`,
 * and authoritatively the atomic claim inside `handleApprovalDecision`).
 */
import { editorHoldReason } from "@/lib/posts/editor-hold";
import { postNeedsApproval } from "@/lib/approval/gate";
import type { ReviewLinkEligibilityInput } from "./types";

/**
 * Is approval ON for this post? Owner 2026-10-23 ("do A"): a post has a review
 * link ONLY while Require approval is on — the creator's own hold, or a brand's
 * forced campaign approval. Off means no link and no card anywhere.
 *
 * The answer is `postNeedsApproval`, never a local copy: "is this post held for
 * a decision?" and "may a reviewer reach it?" must not disagree. Re-checked on
 * every public request like the kill switches, so a link minted while approval
 * was off stops opening with no data write.
 */
/**
 * The columns `reviewLinkApprovalOn` reads, for a Prisma `select`. Spread it
 * where the query has no `campaign` select of its own. `brand.orgType` is
 * load-bearing: without it a brand-forced hold reads as "no hold".
 */
export const REVIEW_LINK_APPROVAL_SELECT = {
  creatorRequireApproval: true,
  campaign: {
    select: {
      brandId: true,
      requireApproval: true,
      approvalMode: true,
      brand: { select: { orgType: true } },
    },
  },
} as const;

export function reviewLinkApprovalOn(
  post: Pick<ReviewLinkEligibilityInput, "creatorRequireApproval" | "campaign">,
): boolean {
  return postNeedsApproval(post.campaign, post);
}

/**
 * The two kill switches, resolved. Split out from the structural checks so the
 * "is this deliberately switched off?" question is testable on its own and
 * reads identically at mint time and at resolve time.
 *
 * BOTH are OFF-switches, never opt-ins: the default of each is "link allowed".
 * That polarity is load-bearing — the previous gate's default-off opt-in is
 * exactly what made the feature dead on arrival, and re-introducing a
 * default-off condition here would silently do it again.
 *
 * The per-post switch may only NARROW. There is deliberately no per-post value
 * that overrides an account-wide `reviewLinksDisabled`: a user who has switched
 * their links off must not have that reversed by a flag on a single row.
 */
export function reviewLinkSwitchedOff(input: {
  /** `ScheduledPost.autoFeedbackOverride` — false = never link THIS post. */
  readonly postOverride: boolean | null | undefined;
  /** `User.reviewLinksDisabled` on the post's OWNER — true = kill all links. */
  readonly ownerLinksDisabled: boolean | null | undefined;
}): boolean {
  if (input.ownerLinksDisabled === true) return true;
  if (input.postOverride === false) return true;
  return false;
}

/**
 * Is `videoId` RAW FOOTAGE rather than a finished cut?
 *
 * ────────────────────────────────────────────────────────────────────────────
 * OWNER 2026-08-19, verbatim: "why are you talking about org seeing raw clips,
 * the org never sees raw clips, they dont approve raw clips, the org only cares
 * about the final videos".
 *
 * That is a hard rule, and until now this gate broke it. `videoId` is the
 * column the whole link stack points a reviewer at, and on a post in the
 * editing round trip it does NOT hold a finished video:
 *
 *   - HAND_OFF puts the creator's RAW CLIPS in `videoId` and moves
 *     `creativePhase` to EDITING (lib/footage/workflow.ts);
 *   - the editor's FINISH writes the cut to `editedVideoId` and moves the
 *     phase to FEEDBACK, leaving `videoId` STILL on the raw clips
 *     (app/api/editor/videos/[id]/route.ts).
 *
 * So a link minted anywhere in that window served the reviewer raw footage.
 * The predicate is `editorHoldReason` — the SAME one the publish path already
 * uses to refuse to post raw clips to a real account. Reusing it rather than
 * re-deriving the condition is the point: "may we publish this?" and "may we
 * show this to a reviewer?" must never be able to disagree about whether the
 * attached video is finished.
 *
 * WHY IN THE GATE AND NOT AT EACH CALL SITE: this is the one function every
 * mint, every creator-side surface, and every public request already funnels
 * through, and it is re-evaluated on EVERY request (see `resolveReviewLink`).
 * Putting the check here means an ALREADY-MINTED link stops serving the moment
 * a post is handed to an editor, with no revocation sweep — and it starts
 * serving again, pointing at the delivered cut, the moment the creator presses
 * "Use this video" (which sets `videoId := editedVideoId` and re-triggers the
 * auto-mint, rotating the token onto the new video).
 * ────────────────────────────────────────────────────────────────────────────
 */
export function rawFootageOnly(post: ReviewLinkEligibilityInput): boolean {
  return (
    editorHoldReason({
      creativePhase: post.creativePhase,
      editClaimDueAt: post.editClaimDueAt, editDeliveryDueAt: post.editDeliveryDueAt,
      videoId: post.videoId,
      editedVideoId: post.editedVideoId,
      // Reason 3: a paid Ripple-pool edit is still out. Without this the call
      // fails open — see `ReviewLinkEligibilityInput.plannedEditRequests`.
      plannedEditRequests: post.plannedEditRequests,
      batchEditRequest: post.batchEditRequest,
    }) != null
  );
}

/**
 * Is this post eligible for a public review link at all?
 *
 * Three things are required, and all are re-checked on every public request
 * rather than trusted from mint time:
 *
 *  - a video is attached (`videoId != null`) — the owner's own criterion, and
 *    the single column every one of the seven attach paths writes,
 *  - approval is on (`reviewLinkApprovalOn`, owner 2026-10-23), and
 *  - neither kill switch is thrown.
 *
 * NOTE this deliberately does NOT check post STATUS. Eligibility to HOLD a link
 * is separate from eligibility to ACT on it: a link stays viewable after the
 * post is approved, denied, or published so the reviewer sees the outcome
 * instead of a 404. The state-machine guard for acting lives in
 * `applyReviewLinkDecision` and, authoritatively, in `handleApprovalDecision`.
 */
export function publicReviewLinkAllowed(
  post: ReviewLinkEligibilityInput,
): boolean {
  if (post.videoId == null) return false;
  if (rawFootageOnly(post)) return false;
  if (!reviewLinkApprovalOn(post)) return false;
  return !reviewLinkSwitchedOff({
    postOverride: post.autoFeedbackOverride,
    ownerLinksDisabled: post.ownerLinksDisabled,
  });
}
