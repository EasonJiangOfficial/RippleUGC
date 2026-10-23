/**
 * Deriving what the AUTHENTICATED surfaces show for a post's review link.
 *
 * The post card and the planner slide-out both need to answer "is there a
 * shareable URL for this video, and is it alive?". This module answers it
 * ONCE, on the server, so the two surfaces cannot drift — and so neither of
 * them has to re-implement the two-party gate.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY THIS IS SERVER-SIDE AND NOT A CLIENT PREDICATE.
 *
 * Three separate reasons, each sufficient on its own:
 *
 *  1. ELIGIBILITY. `publicReviewLinkAllowed` needs the post owner's
 *     account-wide `User.reviewLinksDisabled` kill switch. That is an account
 *     setting; the server has it already, so it returns the CONCLUSION
 *     (`null` = not eligible) and the input stays put.
 *
 *  2. THE TOKEN IS A BEARER CREDENTIAL. Only an ACTIVE link's URL is ever
 *     serialized (see `ReviewLinkSurface.url`). A revoked or expired token
 *     never reaches the browser at all.
 *
 *  3. NO MINTING ON RENDER. This function is PURE — it reads columns already
 *     loaded with the post and never writes. A planner board rendering fifty
 *     cards performs zero extra queries and mints zero tokens. Minting happens
 *     on the ATTACH event (`lib/review-link/auto-mint.ts`), never as a side
 *     effect of somebody looking at a page — a render-time mint would turn
 *     scrolling the planner into a token factory and would make the audit
 *     column `reviewLinkCreatedAt` answer "when was this last viewed?" instead
 *     of "when was this exposed?".
 *
 *     THE ONE OTHER MINT PATH IS A CLICK, NOT A RENDER: the creator's
 *     `POST /api/posts/[id]/review-link` re-mints a link whose 7 days lapsed,
 *     driven by the copy button in `components/posts/ReviewLinkShare`. That is
 *     what keeps EXPIRED from being a dead end (the TTL bounds each URL; the
 *     affordance is permanent) without giving a page load the power to write.
 * ────────────────────────────────────────────────────────────────────────────
 */
import { publicReviewLinkAllowed } from "./gate";
import { buildReviewLinkUrl } from "./token";
import type {
  ReviewLinkEligibilityInput,
  ReviewLinkSurface,
  ReviewLinkSurfaceState,
} from "./types";

/**
 * The post columns this needs. Exactly the gate's inputs plus the three link
 * columns — declared as a structural type (not a Prisma payload) so a route
 * can satisfy it from any shape of `select`, and so the unit tests need no
 * database.
 *
 * `campaign` and the two `autoFeedbackEnabled` flags are GONE as of
 * 2026-07-26; a post no longer needs a brand-linked campaign or anybody's
 * consent to carry a link. See `lib/review-link/gate.ts`.
 */
export interface ReviewLinkSurfaceInput {
  readonly videoId: string | null;
  readonly autoFeedbackOverride: boolean | null;
  readonly ownerLinksDisabled: boolean;
  /**
   * Gate inputs, REQUIRED rather than optional on purpose: making them optional
   * would let a caller that forgets them keep advertising a copyable URL for a
   * post whose only footage is raw clips. The compiler is the enforcement.
   */
  readonly creativePhase: string | null;
  /** Required: the job clocks, not the column, say the clips are at an editor. */
  readonly editClaimDueAt: Date | string | null;
  readonly editDeliveryDueAt: Date | string | null;
  readonly editedVideoId: string | null;
  /**
   * Third gate input, REQUIRED for the reason the two above are. Reason 3 of
   * the hold (a paid Ripple-pool edit still AVAILABLE or CLAIMED) moves NEITHER
   * of them, so without it this surface advertised a copyable URL for a post
   * `resolveReviewLink` refuses as NOT_READY — the two answers disagreeing
   * about one row, which is exactly what lib/review-link/gate.ts's header
   * forbids.
   */
  readonly plannedEditRequests: ReadonlyArray<{
    readonly status?: string | null;
  }>;
  readonly batchEditRequest?: { readonly status?: string | null } | null;
  /**
   * Approval owns the link (owner 2026-10-23, "do A"): with approval off the
   * surface is `null`, so no card renders anywhere. REQUIRED for the reason
   * the gate inputs above are. `campaign` must carry `brand.orgType`
   * (`REVIEW_LINK_APPROVAL_SELECT` in ./gate.ts).
   */
  readonly creatorRequireApproval: ReviewLinkEligibilityInput["creatorRequireApproval"];
  readonly campaign: ReviewLinkEligibilityInput["campaign"];
  readonly reviewPublicId: string | null;
  readonly reviewLinkExpiresAt: Date | null;
  readonly reviewLinkRevokedAt: Date | null;
}

/**
 * Health of an EXISTING link, ignoring eligibility.
 *
 * Precedence is REVOKED > EXPIRED > ACTIVE, mirroring `resolveReviewLink`,
 * which checks the tombstone before the clock. A link that was revoked and has
 * since also passed its expiry reads REVOKED both here and there — the surface
 * and the resolver must never label the same row differently.
 *
 * A token with a NULL `reviewLinkExpiresAt` is treated as EXPIRED, not active.
 * That column is written on every mint, so null means a legacy or
 * hand-edited row, and an unknown expiry on a bearer credential fails closed.
 */
export function resolveReviewLinkState(
  post: Pick<
    ReviewLinkSurfaceInput,
    "reviewPublicId" | "reviewLinkExpiresAt" | "reviewLinkRevokedAt"
  >,
  now: Date = new Date(),
): ReviewLinkSurfaceState {
  if (post.reviewPublicId == null) return "NONE";
  if (post.reviewLinkRevokedAt != null) return "REVOKED";
  if (
    post.reviewLinkExpiresAt == null ||
    post.reviewLinkExpiresAt.getTime() <= now.getTime()
  ) {
    return "EXPIRED";
  }
  return "ACTIVE";
}

/**
 * Build the share view for one post, or `null` when the post is not eligible.
 *
 * `null` and `{ state: "NONE" }` are DIFFERENT and the distinction is the
 * whole point:
 *   - `null`      → this post may not have a public link at all (no video yet,
 *                   approval off, or a kill switch is thrown). Render nothing.
 *   - `"NONE"`    → it may, and does not have one yet.
 *
 * Collapsing the two would either advertise a link on posts that can never
 * have one, or hide the affordance on posts that should offer it.
 *
 * `"NONE"` is now the UNUSUAL state rather than the resting one: a row with a
 * video attached is minted a token at attach time, and the rows attached
 * before that shipped are swept by `lib/review-link/backfill.ts`. So a videoed
 * row showing NONE means the backfill has not been run yet on this deployment,
 * or the mint lost a race. It is still not an error, and the copy says so.
 */
export function buildReviewLinkSurface(
  post: ReviewLinkSurfaceInput,
  now: Date = new Date(),
): ReviewLinkSurface | null {
  // Eligibility is the gate's answer, never a local copy of it. This also
  // covers "has a video in Ripple": the gate refuses a null `videoId`, which
  // is the single column both the direct upload and every Drive path write.
  const eligible = publicReviewLinkAllowed({
    videoId: post.videoId,
    autoFeedbackOverride: post.autoFeedbackOverride,
    ownerLinksDisabled: post.ownerLinksDisabled,
    creativePhase: post.creativePhase,
    editClaimDueAt: post.editClaimDueAt, editDeliveryDueAt: post.editDeliveryDueAt,
    editedVideoId: post.editedVideoId,
    plannedEditRequests: post.plannedEditRequests,
    batchEditRequest: post.batchEditRequest,
    creatorRequireApproval: post.creatorRequireApproval,
    campaign: post.campaign,
  });
  if (!eligible) return null;

  const state = resolveReviewLinkState(post, now);
  const active = state === "ACTIVE";

  return {
    state,
    // Non-null IFF active — the single chokepoint that keeps a dead token off
    // the wire and an uncopyable link uncopyable.
    url: active ? buildReviewLinkUrl(post.reviewPublicId!) : null,
    expiresAt: active ? post.reviewLinkExpiresAt!.toISOString() : null,
  };
}

/**
 * The raw link columns, for stripping from a `{ ...post }` response spread.
 *
 * Both feeding routes serialize the post row wholesale, which means the RAW
 * `reviewPublicId` rides along into JSON today. Once the derived
 * `reviewLink` exists there is no reason to also ship the bare token: the
 * client needs a URL it can copy, not a credential it must assemble. Spread
 * this after `...post` to blank them (JSON drops `undefined`).
 */
export const REVIEW_LINK_RAW_COLUMNS = {
  reviewPublicId: undefined,
  reviewLinkCreatedAt: undefined,
  reviewLinkExpiresAt: undefined,
  reviewLinkRevokedAt: undefined,
  // Not a credential, but it names an internal Video id and has no client use.
  reviewLinkVideoId: undefined,
} as const;
