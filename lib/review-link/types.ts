/**
 * Client-safe types for the public review link.
 *
 * Pure types + no server imports, so the logged-out page, its components, and
 * the route tests all share ONE definition of the wire shape without pulling
 * Prisma into the browser bundle (same rule as lib/approval/queue-types.ts).
 */
import type { ReviewLinkState } from "./constants";
import type { ApprovalCampaignInput } from "@/lib/approval/gate";

/**
 * Everything `publicReviewLinkAllowed` needs. Structural (not a Prisma
 * payload) so a route can satisfy it from any shape of `select` and the unit
 * tests need no database.
 *
 * NOTE what is absent: the two-party `autoFeedbackEnabled` flags and the
 * campaign's `brandId`. Both were removed from the gate on 2026-07-26 — see
 * the header of `lib/review-link/gate.ts` for the ruling and the consequences.
 */
export interface ReviewLinkEligibilityInput {
  /** A link needs a video to point at. Null = no link, at mint AND at resolve. */
  readonly videoId: string | null;
  /** PER-POST kill switch. `false` = never link this one. null/true = allowed. */
  readonly autoFeedbackOverride: boolean | null;
  /** ACCOUNT-WIDE kill switch (`User.reviewLinksDisabled` on the post owner). */
  readonly ownerLinksDisabled: boolean;
  /**
   * `ScheduledPost.creativePhase`. A planner label only: whether the row is
   * out at an editor (so `videoId` is RAW CLIPS) is the job state below —
   * the clocks and requests `lib/posts/editor-hold.ts` reads.
   */
  readonly creativePhase: string | null;
  /**
   * The named job's clocks — what says `videoId` is RAW CLIPS at an editor.
   * REQUIRED: since the column stopped being the signal (2026-10-13), a caller
   * that omitted these would hand a brand the raw clips of a handed-off post.
   */
  readonly editClaimDueAt: Date | string | null;
  readonly editDeliveryDueAt: Date | string | null;
  /**
   * `ScheduledPost.editedVideoId` — the editor's delivered cut. Set and NOT
   * equal to `videoId` means the delivery has not been accepted yet, so
   * `videoId` is still the raw footage.
   */
  readonly editedVideoId: string | null;
  /**
   * The post's linked `EditRequest`s, projected through
   * `EDIT_HOLD_REQUEST_SELECT` (lib/posts/editor-hold.ts).
   *
   * REQUIRED, for the same reason `creativePhase` above is, and it was found
   * missing by the 2026-09-05 review. `editorHoldReason`'s reason 3 holds a row
   * whose PAID Ripple-pool edit is AVAILABLE or CLAIMED, and that rail
   * deliberately moves NO column on the post — `creativePhase` stays FILMING
   * and `editedVideoId` stays null. `EditorHoldRow.plannedEditRequests` is
   * optional and absent means "there are none", so `rawFootageOnly` answered
   * `false` for such a row with no type error and no failing test, and a brand
   * was shown the creator's RAW CLIPS to approve while the paid cut was being
   * made. That is precisely what this gate's header forbids: *"the org never
   * sees raw clips, they dont approve raw clips, the org only cares about the
   * final videos"*. Required means the next caller must answer the question
   * rather than fail open past it.
   */
  readonly plannedEditRequests: ReadonlyArray<{
    readonly status?: string | null;
  }>;
  readonly batchEditRequest?: { readonly status?: string | null } | null;
  /**
   * APPROVAL OWNS THE LINK (owner 2026-10-23, "do A"): a post has a live link
   * only while its EFFECTIVE approval is on — `postNeedsApproval(campaign,
   * post)` in lib/approval/gate.ts. These two are that helper's inputs, and
   * REQUIRED for the reason the editor-hold inputs are: a caller that forgot
   * them would hand out a link on a post nobody approves.
   *
   * `campaign` MUST carry `brand.orgType`, or a brand-forced hold reads as
   * "no hold" and the link is refused (fails closed).
   */
  readonly creatorRequireApproval: boolean | null;
  readonly campaign: ApprovalCampaignInput | null;
}

/**
 * What a reviewer may currently DO with this link. Derived from post status
 * server-side, never sent by the client.
 *
 * APPROVE and DENY are the owner's two words for the surface, and they are the
 * only two OUTCOMES.
 *
 * FEEDBACK is NOT a third outcome. As of 2026-07-30 it is a MODIFIER: an
 * optional note the reviewer may attach to either decision (owner: "feedback
 * should not be tied to deny or approve status ... an additional thing that
 * could be added on top"). It used to mean "deny, with a written reason" — a
 * coupling that forced a reviewer who liked the video but had a suggestion to
 * choose between approving silently and denying work they were happy with.
 *
 * It is still listed because it still answers the question this type asks —
 * "what may the reviewer do right now" — and because the wire shape is pinned
 * by an exact-equality test. It appears alongside APPROVE and DENY, never
 * instead of them.
 */
export type ReviewAction = "APPROVE" | "DENY" | "FEEDBACK";

/**
 * The review status the page renders. Intentionally COARSER than
 * `ScheduledPost.status`: a reviewer needs "still waiting / approved / changes
 * requested", not our publishing pipeline's internal state machine. Collapsing
 * the enum here is a privacy decision as much as a UX one — SCHEDULED,
 * PUBLISHING, PARTIALLY_PUBLISHED, FAILED and CANCELLED are brand-internal
 * operational states that an anonymous reviewer has no business reading.
 */
export type PublicReviewStatus =
  | "PENDING"
  | "APPROVED"
  /**
   * The video is ALREADY LIVE on the creator's account.
   *
   * Split out from APPROVED on 2026-07-26 and it is not cosmetic. Links are now
   * minted on video attach, and 94% of rows that have a video are already
   * PUBLISHED or PARTIALLY_PUBLISHED. Collapsing those into "APPROVED" told a
   * reviewer their approval had been recorded for a decision NOBODY made —
   * worse than saying nothing, because it invites them to close the tab
   * believing they signed off on a video that shipped without them.
   */
  | "ALREADY_PUBLISHED"
  /**
   * Scheduled to publish, but NOT because anyone approved it — the sibling of
   * `ALREADY_PUBLISHED`'s honesty fix, for the pre-publish states.
   *
   * Added 2026-07-29. `toPublicStatus` used to map every SCHEDULED/PUBLISHING
   * post to `APPROVED` unconditionally. At the time every campaign in
   * production had `approvalMode: "NONE"` and `requireApproval: false`
   * (`lib/approval/gate.ts` — `postNeedsApproval`), so NO post ever entered
   * `PENDING_APPROVAL`: every one of them went straight to SCHEDULED with no
   * decision made by anyone. (That premise no longer holds as of 2026-07-30 —
   * the gate gained a per-post CREATOR branch and new brand campaigns are
   * created with approval on — but the honesty rule below is unchanged, and it
   * is now load-bearing for MORE rows rather than fewer.) Reporting it as
   * "Approved" told the video's own
   * creator, on his own upload, that a review had happened when it had not —
   * the exact lie `ALREADY_PUBLISHED` was introduced to stop, just left
   * standing one status earlier in the pipeline.
   *
   * `APPROVED` stays reserved for a post that can be shown to have gone
   * through a genuine reviewer decision — see `toPublicStatus` for exactly
   * what "shown" means, and why the ambiguous case resolves to THIS status
   * rather than `APPROVED` (under-claiming a decision is the safe direction;
   * over-claiming one is the bug this status exists to fix).
   */
  | "SCHEDULED_NO_APPROVAL_NEEDED"
  /**
   * No approval was required — and we will NOT claim the video is on its way.
   *
   * Added 2026-07-30, and it exists because `SCHEDULED_NO_APPROVAL_NEEDED`
   * (above) fixed the "Approved" lie but replaced it with a quieter one. Its
   * copy asserts "so it's on its way as scheduled. Nothing else is needed from
   * you." Measured in production: of 64 live SCHEDULED/PUBLISHING links, 60
   * were future-dated WITH a queued job — true for them — and 4 were PAST DUE
   * with NO `publishJobId`, never enqueued, one ~14 hours overdue. For those
   * four nothing was on its way and the sentence was simply false.
   *
   * The distinction is `publishIsInFlight` (lib/review-link/public-view.ts).
   * This status keeps ONLY the provable half — the campaign required no review,
   * so there is genuinely nothing for the reviewer to do — and drops the
   * schedule claim rather than replacing it with a different unverified one.
   *
   * It deliberately does NOT explain the stall. A reviewer is an anonymous
   * outsider; "your video is stuck in our queue" is operational detail they
   * have no business reading and cannot act on. Failing honest means saying
   * LESS, which is the lesson `SCHEDULED_NO_APPROVAL_NEEDED` half-learned.
   */
  | "NO_APPROVAL_NEEDED"
  | "CHANGES_REQUESTED"
  /** Denied with no written reason — the reasonless "Deny". */
  | "DENIED"
  | "CLOSED";

/**
 * THE public GET payload. This is the complete, exhaustive set of fields the
 * anonymous endpoint returns — asserted by exact object equality in
 * `lib/review-link/__tests__/public-view.test.ts` so a future field added to
 * the underlying select cannot silently ride along into a public response.
 *
 * Every field is justified in `toPublicReviewView`.
 */
/**
 * The reference video the creator modelled the submission on, when there is
 * one (1 of 925 tokened posts has one, so `null` is the normal case).
 *
 * PRIVACY: this describes a THIRD PARTY's already-public post. `creatorHandle`
 * is a public account username on a public permalink, never our creator and
 * never a ConnectedAccount handle. The snapshot's `videoUrl` is deliberately
 * NOT carried: it is a signed third-party CDN URL with an embedded access
 * token, and the permalink in `postUrl` is what a reviewer actually wants.
 */
export interface PublicReviewReference {
  /** Snapshot title, captured at link time so it survives ingestion churn. */
  readonly title: string | null;
  /** Poster image (our mirrored CDN copy), or null. */
  readonly thumbnailUrl: string | null;
  /** Public permalink to the original post, or null. */
  readonly postUrl: string | null;
  /** Platform ENUM only. Never the account behind it. */
  readonly platform: string | null;
  /** The third-party public creator's handle, no leading `@`. */
  readonly creatorHandle: string | null;
  /** The original's opening line, when enrichment captured one. */
  readonly hook: string | null;
  /** ISO timestamp the original was posted, or null. */
  readonly postedAt: string | null;
  /**
   * Live metrics off the source row. Null when the source is gone — 23% of
   * referenced rows lose theirs to ingestion churn, and "no numbers" must be
   * distinguishable from "zero".
   */
  readonly viewCount: number | null;
  readonly likeCount: number | null;
  readonly commentCount: number | null;
}

export interface PublicReviewView {
  /** Coarse status (see PublicReviewStatus). */
  readonly status: PublicReviewStatus;
  /** Which actions the page should offer right now. Empty once decided. */
  readonly availableActions: readonly ReviewAction[];
  /** Campaign/brief NAME only — the context needed to judge the video. */
  readonly campaignName: string | null;
  /** The caption that will be posted with the video. */
  readonly caption: string;
  /** Creator DISPLAY NAME only — never email, never id. */
  readonly creatorName: string | null;
  /** Public CDN video URL (media.rippleugc.com), or null if unavailable. */
  readonly videoUrl: string | null;
  /** Public CDN poster image, or null. */
  readonly thumbnailUrl: string | null;
  /** Feedback already left through this link, so a revisit sees it. */
  readonly submittedFeedback: string | null;
  /** ISO timestamp the link stops working — the page shows a countdown. */
  readonly expiresAt: string;
  /**
   * The hashtags that publish UNDERNEATH the caption, already resolved through
   * the same post-then-campaign-default precedence the publisher uses
   * (`resolvePublishHashtags`). The live page showed `description` alone, so a
   * reviewer approved paid-disclosure tags they were never shown.
   */
  readonly hashtags: readonly string[];
  /**
   * Which platforms this publishes to. Platform ENUMS only, deduped — never
   * the ConnectedAccount rows or the usernames on them.
   */
  readonly platforms: readonly string[];
  /**
   * ISO timestamp the video publishes, or null. Serialized as of 2026-08-23:
   * "Approve" is an irreversible publish and a reviewer cannot consent to a
   * date nobody showed them. The publish-queue detail behind it
   * (`publishJobId`) stays server-side.
   */
  readonly scheduledAt: string | null;
  /** The reference video, or null when none is attached. */
  readonly reference: PublicReviewReference | null;
  /**
   * True when Approve will debit the creator's boosted credits.
   *
   * ⛳ THE CHARGE HAPPENS ON APPROVE (2026-08-15). A boolean, never an amount
   * or a plan — those are money. Same class as `availableActions`: it answers
   * what the Approve button does. Default false. `premiumRail` on the row is
   * read only to derive this and is never serialized.
   */
  readonly approveSpendsCredits: boolean;
}

/** Successful public GET body. */
export interface PublicReviewOkResponse {
  readonly state: Extract<ReviewLinkState, "OK">;
  readonly review: PublicReviewView;
}

/**
 * Unusable-link body. Carries ONLY the reason — no post data whatsoever, so a
 * revoked or expired link leaks nothing about the video it used to show.
 */
export interface PublicReviewUnavailableResponse {
  readonly state: Exclude<ReviewLinkState, "OK">;
}

export type PublicReviewResponse =
  | PublicReviewOkResponse
  | PublicReviewUnavailableResponse;

/**
 * ────────────────────────────────────────────────────────────────────────────
 * AUTHENTICATED-SURFACE VIEW of the link (post card + planner slide-out).
 *
 * Distinct from `PublicReviewView` above, which is what the ANONYMOUS reviewer
 * receives. This is what the logged-in owner of the post sees: the shareable
 * URL and its health, and nothing about the review itself.
 * ────────────────────────────────────────────────────────────────────────────
 */

/**
 * The four states a share affordance must tell apart. `NONE` is not an error —
 * minting is lazy (see lib/review-link/token.ts), so "eligible but never
 * shared" is the normal resting state for most posts.
 *
 * REVOKED outranks EXPIRED for a link that is both, matching the precedence in
 * `resolveReviewLink` — the off-switch is the more specific, more actionable
 * fact, and the two must never disagree between the surface that displays a
 * link and the endpoint that honours it.
 */
export type ReviewLinkSurfaceState = "NONE" | "ACTIVE" | "EXPIRED" | "REVOKED";

/**
 * What the server hands the share component.
 *
 * `url` IS THE BEARER CREDENTIAL and is populated ONLY when `state` is
 * "ACTIVE". This is deliberate and load-bearing in two directions:
 *
 *  - A dead link must never be copyable. Copying an expired or revoked URL is
 *    worse than showing nothing, because the brand pastes it to a reviewer and
 *    the product looks broken. Withholding the URL at the SERVER makes that
 *    failure structurally impossible rather than a client-side `if` somebody
 *    can later refactor away.
 *  - A token that is not usable should not be on the wire at all. Shipping a
 *    revoked token to the browser puts a dead-but-real capability into page
 *    source, devtools, and any client-side logging, for no benefit.
 */
export interface ReviewLinkSurface {
  readonly state: ReviewLinkSurfaceState;
  /** Absolute share URL. Non-null IF AND ONLY IF `state === "ACTIVE"`. */
  readonly url: string | null;
  /** ISO expiry, for the countdown. Non-null only alongside `url`. */
  readonly expiresAt: string | null;
}

/** POST /approve and /feedback success body. */
export interface PublicReviewActionResponse {
  readonly ok: true;
  /** The status AFTER the action (idempotent replays report the same value). */
  readonly status: PublicReviewStatus;
  /**
   * True when this request performed the transition; false when it was an
   * idempotent replay of an already-applied decision. The page renders the
   * same confirmation either way — this exists for tests and telemetry.
   */
  readonly applied: boolean;
}
