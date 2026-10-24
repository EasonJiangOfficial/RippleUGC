/**
 * The PUBLIC projection — the single place that decides what an anonymous
 * reviewer may see.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY THIS FILE IS THE WHOLE SECURITY STORY FOR THE GET
 *
 * `ScheduledPost` is joined to a great deal of money and PII: the creator's
 * User row (email, plan, payout config), the campaign (pay rates, CPM tiers,
 * view bonuses, budget caps, brand-internal notes), the brand org, every OTHER
 * post on the campaign, PostTargets and their ConnectedAccounts (platform
 * usernames, OAuth tokens), PlatformPosts (view counts, per-video earnings and
 * manual overrides), and ApprovalRecords (Discord/Slack channel + message ids).
 * Over-returning here is THE classic leak on a public endpoint.
 *
 * Two mechanisms keep that closed, and both must hold:
 *   1. `PUBLIC_REVIEW_SELECT` below is a narrow, explicit Prisma select. Not a
 *      spread, not `include`, not "the row minus a denylist" — an allowlist. A
 *      column that is not named here is never even loaded into the process.
 *   2. `toPublicReviewView` maps that row field-by-field into `PublicReviewView`
 *      and returns an object literal with NO spread of the input. A future
 *      column added to the select still cannot reach the wire without someone
 *      editing the literal below AND updating the exact-equality test in
 *      `__tests__/public-view.test.ts`, which asserts the ENTIRE response object
 *      with `toEqual` — an added key fails that test loudly.
 * ────────────────────────────────────────────────────────────────────────────
 */
import { getPublicUrl } from "@/lib/storage";
import { EDIT_HOLD_REQUEST_SELECT } from "@/lib/posts/editor-hold";
import { resolvePublishHashtags } from "@/lib/posts/final-caption";
import { REVIEW_DECIDED_VIA_PUBLIC_LINK } from "./constants";
import type {
  PublicReviewReference,
  PublicReviewStatus,
  PublicReviewView,
  ReviewAction,
} from "./types";

/**
 * The ONLY columns the public path reads. Deliberately excludes — and this list
 * is the review checklist, not decoration:
 *   - the creator's `email`, `id`, plan, and every payout/Stripe column
 *   - `campaign.paymentPerVideo`, `cpmRate`, `viewBonuses`, budget caps
 *   - `campaign.brandContactNote` / `notes` (brand-internal free text)
 *   - `targets` / `connectedAccount` (platform usernames + OAuth material)
 *   - `platformPosts` (view counts, earnings, manual overrides)
 *   - `approvalRecords` (Discord/Slack channel + message ids)
 *   - `sortOrder` (brand-internal operations)
 *   - sibling posts on the same campaign
 *
 * `publishJobId` is selected but NEVER serialized — it is read only by
 * `publishIsInFlight` to decide whether the page may claim the video is "on its
 * way as scheduled". It is a BullMQ job id: brand-internal queue detail an
 * anonymous holder has no business reading. Same pattern, and same obligation,
 * as `campaign.requireApproval` and `user.reviewLinksDisabled` below: a column
 * that gates a decision server-side, kept out of `PublicReviewView` by the
 * object literal in `toPublicReviewView` and pinned there by the
 * exact-equality test.
 *
 * `scheduledAt` IS serialized as of 2026-08-23, and that is a deliberate
 * widening, not drift. Approve on this page enqueues an irreversible publish;
 * a reviewer cannot consent to a date nobody showed them. The timestamp is the
 * post's own publish moment and nothing else — no job id, no queue state.
 *
 * It is serialized CONDITIONALLY, and the condition is the same honesty rule
 * that split `SCHEDULED_NO_APPROVAL_NEEDED` from `NO_APPROVAL_NEEDED`: a date
 * is only shown for a decision still open (where it is the consequence of
 * pressing Approve) or a dispatch genuinely in flight. A past-due row with no
 * job enqueued — measured at 4 of 64 live links, one of them 14 hours overdue —
 * gets `null`, so the page says "Not scheduled" rather than printing a publish
 * time that already came and went. Showing that date would be the same lie the
 * status split exists to prevent, just told with a number.
 */
export const PUBLIC_REVIEW_SELECT = {
  id: true,
  status: true,
  // DECISION-ONLY (never serialized) — see the note above. `publishJobId` is a
  // BullMQ job id, which is brand-internal operational detail; leaking it would
  // tell an anonymous holder about our queue. Only the derived boolean escapes.
  scheduledAt: true,
  publishJobId: true,
  description: true,
  // Publishing appends these UNDER the caption (lib/posts/final-caption.ts).
  // A reviewer who never saw them was approving disclosure tags blind.
  hashtags: true,
  // The loose pointer to the inspiration video. No FK by design (the source
  // row can be deleted by ingestion churn), so the SNAPSHOT is what renders
  // and the live row is a best-effort overlay — see ./reference.ts.
  referenceVideoType: true,
  referenceVideoId: true,
  referenceVideoSnapshot: true,
  videoId: true,
  // DECISION-ONLY (never serialized). These two answer "is `videoId` a finished
  // cut or the creator's raw clips?" — see `rawFootageOnly` in ./gate.ts. They
  // are read by `resolveReviewLink` to refuse the request outright, so they can
  // never reach `toPublicReviewView` at all.
  creativePhase: true, editClaimDueAt: true, editDeliveryDueAt: true,
  editedVideoId: true,
  // Same class, third column: reason 3 of the hold (a paid Ripple-pool edit is
  // AVAILABLE or CLAIMED) moves NEITHER of the two above, so without this the
  // gate failed open and a brand could approve the creator's RAW clips while
  // the paid cut was being made. DECISION-ONLY, never serialized.
  plannedEditRequests: { select: EDIT_HOLD_REQUEST_SELECT },
  batchEditRequest: { select: EDIT_HOLD_REQUEST_SELECT },
  rejectionReason: true,
  // The reviewer's OWN note, whichever way they decided. Echoed back (gated on
  // PUBLIC_LINK provenance, exactly as `rejectionReason` already is) so a
  // revisit sees what was sent — including on an APPROVAL, which is new.
  reviewFeedback: true,
  reviewDecidedVia: true,
  reviewLinkExpiresAt: true,
  reviewLinkRevokedAt: true,
  autoFeedbackOverride: true,
  // DECISION-ONLY (never serialized as itself). Derives `approveSpendsCredits`
  // so the anonymous Approve button can say it spends the creator's credits.
  // A rate or balance would be money on a public endpoint; this is a boolean
  // consequence of the button, same class as `availableActions`.
  premiumRail: true,
  // Display name ONLY, plus the owner's account-wide link kill switch (read by)
  // the gate on every request, never serialized). `email` is deliberately
  // absent: the brief allows a display name and nothing further of the
  // creator's PII.
  user: { select: { name: true, reviewLinksDisabled: true } },
  // Name for context + brandId for the decision notification. No rates, no
  // notes, no budget. `brand.autoFeedbackEnabled` is gone — the two-party
  // consent gate it fed was removed on 2026-07-26.
  //
  // `approvalMode` / `requireApproval` are read ONLY to derive
  // `SCHEDULED_NO_APPROVAL_NEEDED` vs `APPROVED` below (see
  // `approvalWasGenuine`) — like `user.reviewLinksDisabled` above, they gate a
  // decision server-side and are never serialized into `PublicReviewView`.
  // DECISION-ONLY (never serialized): with `campaign` below, the inputs to
  // `reviewLinkApprovalOn` (./gate.ts) — approval off means the link no longer
  // opens (owner 2026-10-23).
  creatorRequireApproval: true,
  campaign: {
    select: {
      name: true,
      brandId: true,
      approvalMode: true,
      requireApproval: true,
      // `postNeedsApproval`'s brand branch needs it, or a brand-forced hold
      // reads as "no hold" and the link is refused.
      brand: { select: { orgType: true } },
      // The campaign-level hashtag safety net. Same precedence the publisher
      // applies, so the page shows what will actually post rather than what
      // happens to be typed on the row.
      defaultHashtags: true,
    },
  },
  // Storage paths only — turned into public CDN URLs below.
  video: { select: { storagePath: true, thumbnailPath: true } },
  // PLATFORM ENUM ONLY. `connectedAccount` is otherwise the single most
  // dangerous join on this row (usernames + encrypted OAuth material), so this
  // select names exactly one scalar and must never grow: a reviewer needs to
  // know the video goes to YouTube, and has no business knowing WHICH account.
  targets: { select: { connectedAccount: { select: { platform: true } } } },
} as const;

/** The row shape `toPublicReviewView` consumes (mirrors PUBLIC_REVIEW_SELECT). */
export interface PublicReviewRow {
  id: string;
  status: string;
  /**
   * NON-NULLABLE in the schema, typed nullable here only so a partial fixture
   * or a future `select` cannot make this file throw. "No scheduled date" is
   * NOT a reachable production state — do not build copy for it.
   */
  scheduledAt: Date | null;
  publishJobId: string | null;
  description: string;
  hashtags: string | null;
  referenceVideoType: string | null;
  referenceVideoId: string | null;
  referenceVideoSnapshot: unknown;
  videoId: string | null;
  creativePhase: string | null;
  editClaimDueAt?: Date | null;
  editDeliveryDueAt?: Date | null;
  editedVideoId: string | null;
  rejectionReason: string | null;
  reviewFeedback: string | null;
  reviewDecidedVia: string | null;
  reviewLinkExpiresAt: Date | null;
  reviewLinkRevokedAt: Date | null;
  autoFeedbackOverride: boolean | null;
  /**
   * Optional so a partial fixture (the public-route test's `okRow`) still
   * typechecks. Absent / null ⇒ the post is not on the partner rail.
   */
  premiumRail?: boolean | null;
  /** Approval rule input (./gate.ts). Absent reads as "no hold": fails closed. */
  creatorRequireApproval?: boolean | null;
  user: { name: string | null; reviewLinksDisabled: boolean } | null;
  campaign: {
    name: string;
    brandId: string | null;
    approvalMode: string;
    requireApproval: boolean;
    defaultHashtags?: string | null;
    brand?: { orgType: string | null } | null;
  } | null;
  video: { storagePath: string; thumbnailPath: string | null } | null;
  targets?: readonly { connectedAccount: { platform: string } | null }[];
}

/**
 * Did this SCHEDULED/PUBLISHING post reach that state via a genuine reviewer
 * decision? Answered from PER-POST PROVENANCE ONLY.
 *
 * `reviewDecidedVia === PUBLIC_LINK` is PROOF, not an inference:
 * `applyReviewLinkDecision` (lib/review-link/actions.ts) stamps it only
 * alongside the atomic compare-and-set that moves a row OUT of
 * `PENDING_APPROVAL`, and rolls it back if that decision then fails. Its
 * presence means a real decision happened through this exact link, full stop —
 * and it stays true even if the campaign's approval settings change afterward,
 * because a decision that happened cannot be un-happened by a config edit.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY THE CAMPAIGN-CONFIG FALLBACK WAS REMOVED (cross-review finding, 2026-07-30)
 *
 * This used to fall back to the campaign's CURRENT `requireApproval` +
 * `approvalMode` when there was no link proof, on the theory that a post could
 * only have reached SCHEDULED through approval if the campaign demanded it.
 * That reads LIVE CONFIG as though it were a fact about a SPECIFIC POST, and it
 * is retroactive:
 *
 *   a post goes SCHEDULED while approval is OFF (nobody approves anything) ->
 *   the brand later turns `requireApproval` ON with a real `approvalMode` ->
 *   already-scheduled posts are NEVER re-held, but this function starts
 *   returning true for them, and the page reports "Approved" for a post nobody
 *   ever approved.
 *
 * That is the exact class of lie #1173 was written to kill, reintroduced one
 * level down. It was latent in production only because every campaign has
 * approval off today; it would arm itself the first time the owner enabled
 * approval on any campaign, and would then misreport HISTORICAL posts.
 *
 * THE COST, stated plainly: a genuine approval made by an authenticated brand
 * member through the dashboard has no per-post record on `ScheduledPost` at all
 * (there is no `approvedAt`, and an `ApprovalRecord` does not exist for posts
 * with no Discord/Slack integration), so it now under-reports as "no approval
 * needed". That is the direction this file has always chosen: under-claiming a
 * decision is safe, over-claiming one is the bug. Fixing it properly needs a
 * per-post decision column, not a guess from config.
 * ────────────────────────────────────────────────────────────────────────────
 */
export function approvalWasGenuine(row: PublicReviewRow): boolean {
  return row.reviewDecidedVia === REVIEW_DECIDED_VIA_PUBLIC_LINK;
}

/**
 * Is this post ACTUALLY going somewhere? The narrow question behind "so it's on
 * its way as scheduled".
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY THIS EXISTS: `SCHEDULED_NO_APPROVAL_NEEDED` FIXED ONE LIE AND TOLD A
 * SMALLER ONE.
 *
 * That status stopped claiming "Approved" for a post nobody approved — the real
 * fix, and it stays. But its copy then asserted something else unverified: "so
 * it's on its way as scheduled. Nothing else is needed from you." Measured
 * read-only in production on 2026-07-30, of 64 live SCHEDULED/PUBLISHING review
 * links:
 *
 *   - 60 were future-dated AND carried a `publishJobId` — the sentence is TRUE.
 *   - 4 were PAST-DUE with `publishJobId = null` — never enqueued at all, one
 *     ~14 hours overdue (the owner's own "Personal Brand" row, which is how
 *     this was found). Nothing is on its way for these. The sentence is FALSE.
 *
 * The split was perfectly clean — 0 future-without-job, 0 past-due-with-job —
 * which is what makes it sound to derive the answer from just these two
 * columns rather than guessing.
 *
 * TWO COLUMNS, TWO DIFFERENT PROOFS, hence the OR:
 *   - `publishJobId != null` means the queue HAS it. Even long past due, the
 *     worker owns the row and it is genuinely in flight.
 *   - `scheduledAt > now` means its moment simply has not arrived. Not being
 *     enqueued yet is normal and expected here, not a stall.
 * Neither holding — past due AND never enqueued — is the stalled state, and it
 * is the ONLY case that must stop claiming forward motion.
 *
 * NOT A HEALTH CHECK, and deliberately not reported as one. `false` here means
 * "we will not assert this is moving", never "the pipeline is broken" — the
 * page must say LESS, not explain a stall to an anonymous outsider. Why those
 * four were never enqueued is a separate defect in the enqueue path and is
 * expressly NOT this file's business.
 * ────────────────────────────────────────────────────────────────────────────
 */
export function publishIsInFlight(
  row: { scheduledAt: Date | null; publishJobId: string | null },
  now: Date,
): boolean {
  if (row.publishJobId != null) return true;
  return row.scheduledAt != null && row.scheduledAt.getTime() > now.getTime();
}

/**
 * Collapse the internal `PostStatus` to the coarse status a reviewer sees.
 *
 * This is a PRIVACY boundary, not just UX. The internal enum exposes our
 * publishing pipeline (SCHEDULED / PUBLISHING / PARTIALLY_PUBLISHED / FAILED /
 * CANCELLED) — operational state an anonymous outsider has no business
 * reading, and which would tell them things like "this brand's publishing is
 * failing". Everything past the decision collapses to APPROVED or CLOSED.
 *
 * @param approvalWasRequired Whether THIS post is known to have gone through
 *   a genuine reviewer decision (see `approvalWasGenuine`). Required, not
 *   defaulted — every call site must reason about it explicitly rather than
 *   silently inheriting the old "always approved" assumption that caused this
 *   bug. Callers that already possess proof of a real decision (the anonymous
 *   approve/deny actions in `actions.ts`, which only run after a row leaves
 *   `PENDING_APPROVAL`) pass `true` directly without needing campaign data.
 * @param dispatchIsInFlight Whether the post is genuinely moving — see
 *   `publishIsInFlight`. Defaults to `true` (claim forward motion) because the
 *   only callers that omit it are the anonymous approve/deny actions in
 *   `actions.ts`, which run the instant they enqueue a publish job and so are
 *   in flight BY CONSTRUCTION. It is also unreachable for them: they pass
 *   `approvalWasRequired: true`, which takes the `APPROVED` branch before this
 *   is consulted. The public GET always computes it explicitly.
 */
export function toPublicStatus(
  status: string,
  rejectionReason: string | null,
  approvalWasRequired: boolean,
  dispatchIsInFlight: boolean = true,
): PublicReviewStatus {
  switch (status) {
    case "PENDING_APPROVAL":
      return "PENDING";
    // Approved and on its way, but not out the door yet — IF a decision was
    // genuinely made. Otherwise this is a post that skipped approval entirely
    // because the campaign never required one, and saying "Approved" would
    // claim a sign-off nobody gave (see `approvalWasGenuine`).
    case "SCHEDULED":
    case "PUBLISHING":
      // A GENUINE approval is not downgraded by a stalled queue: approval
      // provenance answers "who decided", which a dispatch problem cannot
      // retroactively change. Only the no-decision branch splits.
      if (approvalWasRequired) return "APPROVED";
      // Nobody approved it AND we cannot show it is moving. Say the one thing
      // that IS provable — no review was required — and stop there.
      return dispatchIsInFlight
        ? "SCHEDULED_NO_APPROVAL_NEEDED"
        : "NO_APPROVAL_NEEDED";
    // ALREADY LIVE — and this MUST NOT read as "APPROVED".
    //
    // Before auto-minting, only a deliberately shared post had a link, so
    // conflating these was invisible. Now every row with a video gets one, and
    // 94% of rows with a video are already published. Telling a reviewer
    // "Approved" on a video that shipped without any decision claims a sign-off
    // that never happened and invites them to close the tab believing they gave
    // it. "Already published" is the honest answer and is the whole reason this
    // status exists.
    case "PUBLISHED":
    case "PARTIALLY_PUBLISHED":
      return "ALREADY_PUBLISHED";
    case "REJECTED":
      // A reject WITH a reason is "changes requested" (the reviewer-facing
      // framing). A reasonless reject is a plain DENY — a real, distinct
      // outcome, not the generic "closed" it used to collapse into. The owner
      // asked for a Deny button; a Deny that reported back as "closed" would
      // give the reviewer no confirmation their answer registered.
      return rejectionReason ? "CHANGES_REQUESTED" : "DENIED";
    // FAILED / CANCELLED / DRAFT and anything future: the review is over and
    // the reason is internal. "CLOSED" says that without saying why.
    default:
      return "CLOSED";
  }
}

/**
 * Actions offered right now. Only a genuinely PENDING post is actionable.
 *
 * This function is UNCHANGED by the 2026-07-30 creator-approval work, and that
 * is the deliberate part: the buttons were always defined to light up on
 * PENDING and nothing else, so extending WHICH posts reach PENDING extends the
 * actionable set with no edit here.
 *
 * HISTORY, because the old note here is now half false. It used to read: "what
 * about the posts that aren't awaiting a decision? — which, in production
 * today, is all of them", since every campaign had `approvalMode = "NONE"` and
 * `requireApproval = false`. Two things changed on 2026-07-30:
 *   - `lib/approval/gate.ts` gained a per-post CREATOR branch, so a creator on
 *     a campaign with NO brand can hold their own post at PENDING_APPROVAL and
 *     have their (non-Ripple-user) campaign manager decide through this link.
 *     Owner directive; the review link is the intended approval surface for
 *     those rows, so these buttons SHOULD appear for them;
 *   - new brand campaigns are created with approval already on (an app-level
 *     default, not a schema default).
 * The caution the old note expressed — that routing posts into
 * PENDING_APPROVAL changes WHEN they publish and for whom — is still exactly
 * right, which is why the creator hold is opt-in per post with no database
 * default and NO backfill of existing rows: not one already-SCHEDULED post was
 * moved into PENDING_APPROVAL by that change.
 *
 * Rows that are not pending still get a link that SHOWS the video with an
 * honest status and NO buttons.
 */
export function availableActionsFor(
  status: PublicReviewStatus,
): readonly ReviewAction[] {
  return status === "PENDING"
    ? (["APPROVE", "DENY", "FEEDBACK"] as const)
    : [];
}

/**
 * Build the public payload. Pure and total — no database access, no throwing,
 * so the exact-equality test can drive it directly with a fixture row.
 *
 * Per-field justification (the "enumerate exactly what you return and why each
 * field is safe" requirement):
 *
 *  - `status`          COARSE, derived above. Never the raw internal enum.
 *  - `availableActions` derived from status server-side. The client cannot ask
 *                      for an action; sending "APPROVE" to a decided post is
 *                      still rejected by the state guard on the POST.
 *  - `campaignName`    The brief/campaign name. This is the context the owner
 *                      explicitly wanted so a reviewer can judge the video, and
 *                      it is already visible to anyone the brand shares a brief
 *                      with. Carries no rate, budget, or internal note.
 *  - `caption`         `description` — the caption that will be published
 *                      publicly WITH the video. It is about to be world-visible
 *                      by definition, so showing the person approving it is
 *                      strictly less exposure than approving blind.
 *  - `creatorName`     DISPLAY NAME only, the maximum the brief permits. Email,
 *                      user id, plan, and payout details are not selected at
 *                      all. Null-safe: a nameless creator returns null, never
 *                      an email fallback (the authenticated queue's
 *                      `approvalCreatorName` DOES fall back to email — that
 *                      helper is deliberately NOT reused here for that reason).
 *  - `videoUrl`        Public CDN URL on media.rippleugc.com. Media is already
 *                      served publicly and unsigned by current, deliberate
 *                      design so playback works logged-out; no signed URL is
 *                      introduced here.
 *  - `thumbnailUrl`    Same basis as videoUrl — a poster frame of the same
 *                      already-public object.
 *  - `submittedFeedback` The feedback left THROUGH THIS LINK, echoed back so a
 *                      revisit sees what was sent — with EITHER decision, since
 *                      2026-07-30 (a note is no longer a denial). Read from
 *                      `reviewFeedback`, falling back to `rejectionReason` for
 *                      rows decided before that column existed. GATED on
 *                      `reviewDecidedVia === PUBLIC_LINK`: a rejectionReason
 *                      written by an authenticated brand member is INTERNAL
 *                      commentary about the creator's work and must never be
 *                      echoed to an anonymous holder of the link. This gate is
 *                      the difference between "showing you your own message"
 *                      and "leaking the brand's private notes".
 *                      NOTHING THE CREATOR WRITES IS EVER SOURCED HERE. Both
 *                      columns are reviewer-authored; the creator's own text
 *                      (caption aside, which publishes anyway) has no path onto
 *                      this surface.
 *  - `expiresAt`       The link's own expiry, so the page can warn before it
 *                      dies. Reveals nothing about the post.
 *  - `approveSpendsCredits` Whether Approve will debit the creator. A boolean
 *                      consequence of the button (same class as
 *                      `availableActions`), never an amount, plan, or balance.
 *                      Derived from `premiumRail`, which is never serialized.
 */
/**
 * The live overlay for the reference video, loaded separately because the
 * pointer has no FK — see ./reference.ts. Null whenever the source row is
 * gone, which is the case for roughly a quarter of referenced posts.
 */
export interface ReferenceLiveStats {
  readonly creatorHandle: string | null;
  readonly hook: string | null;
  readonly postedAt: Date | null;
  readonly viewCount: number | null;
  readonly likeCount: number | null;
  readonly commentCount: number | null;
}

/**
 * The hashtags that will actually publish. Resolved through the SAME
 * post-then-campaign-default precedence the publisher uses, so the page cannot
 * show one set and post another. Split on whitespace; a token that lost its
 * `#` somewhere upstream gets it back, because the reviewer is being asked to
 * read them as hashtags.
 */
function publicHashtags(row: PublicReviewRow): readonly string[] {
  const raw = resolvePublishHashtags(row.hashtags, row.campaign?.defaultHashtags);
  if (!raw) return [];
  return raw
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && t !== "#" && t !== "@")
    // An @mention is an account, not a hashtag: keep it as typed.
    .map((t) => (t.startsWith("#") || t.startsWith("@") ? t : `#${t}`));
}

/** Platform ENUMS, deduped, order preserved. Never the accounts behind them. */
function publicPlatforms(row: PublicReviewRow): readonly string[] {
  const seen = new Set<string>();
  for (const t of row.targets ?? []) {
    const p = t.connectedAccount?.platform;
    if (p) seen.add(p);
  }
  return [...seen];
}

/**
 * The reference video, or null.
 *
 * The SNAPSHOT is the source of truth for the display fields (it was captured
 * at link time and survives the source row being deleted); `stats` is a
 * best-effort live overlay. `videoUrl` and `createdAt` are read off the
 * snapshot and deliberately dropped: the first is a signed third-party CDN URL
 * carrying an access token, the second is our bookkeeping.
 *
 * Returns null rather than an empty husk when nothing survived, so the page can
 * say "none on file" instead of rendering a blank card.
 */
function publicReference(
  row: PublicReviewRow,
  stats: ReferenceLiveStats | null,
): PublicReviewReference | null {
  if (!row.referenceVideoId) return null;
  const snap =
    row.referenceVideoSnapshot &&
    typeof row.referenceVideoSnapshot === "object"
      ? (row.referenceVideoSnapshot as Record<string, unknown>)
      : {};
  const str = (v: unknown): string | null =>
    typeof v === "string" && v.trim().length > 0 ? v : null;
  const num = (v: number | null | undefined): number | null =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;

  const ref: PublicReviewReference = {
    title: str(snap.title),
    thumbnailUrl: str(snap.thumbnailUrl),
    postUrl: str(snap.postUrl),
    platform: str(snap.platform),
    creatorHandle: stats?.creatorHandle ?? null,
    hook: stats?.hook ?? null,
    postedAt: stats?.postedAt?.toISOString() ?? null,
    viewCount: num(stats?.viewCount),
    likeCount: num(stats?.likeCount),
    commentCount: num(stats?.commentCount),
  };
  return Object.values(ref).some((v) => v != null) ? ref : null;
}

export function toPublicReviewView(
  row: PublicReviewRow,
  /** Injectable clock — `publishIsInFlight` compares against it. */
  now: Date = new Date(),
  /** Best-effort live metrics for the reference video; see ./reference.ts. */
  referenceStats: ReferenceLiveStats | null = null,
): PublicReviewView {
  const status = toPublicStatus(
    row.status,
    row.rejectionReason,
    approvalWasGenuine(row),
    publishIsInFlight(row, now),
  );

  // Echo feedback ONLY when it arrived through the public link (see above).
  //
  // `reviewFeedback` is the source of truth: it is the decision-agnostic column
  // and the ONLY thing the link path writes a note into, so it carries an
  // APPROVAL's note too — which `rejectionReason` structurally cannot, since
  // `handleApprovalDecision` nulls that on every approve.
  //
  // `rejectionReason` remains the FALLBACK for rows decided through the link
  // BEFORE `reviewFeedback` existed; without it every historical
  // CHANGES_REQUESTED link would lose the note it has been showing. The
  // PUBLIC_LINK gate is UNCHANGED and still wraps both, so the property that
  // matters — a brand member's private note is never echoed — is untouched.
  const submittedFeedback =
    row.reviewDecidedVia === REVIEW_DECIDED_VIA_PUBLIC_LINK
      ? (row.reviewFeedback ?? row.rejectionReason)
      : null;

  // `getPublicUrl` throws when storage is misconfigured; a media failure must
  // degrade to "video unavailable" on the page, never 500 the whole review.
  let videoUrl: string | null = null;
  let thumbnailUrl: string | null = null;
  if (row.video?.storagePath) {
    try {
      videoUrl = getPublicUrl(row.video.storagePath);
    } catch {
      videoUrl = null;
    }
  }
  if (row.video?.thumbnailPath) {
    try {
      thumbnailUrl = getPublicUrl(row.video.thumbnailPath);
    } catch {
      thumbnailUrl = null;
    }
  }

  // Object LITERAL, no spread of `row` — see the header note. Adding a field
  // here requires updating the exact-equality test.
  return {
    status,
    availableActions: availableActionsFor(status),
    campaignName: row.campaign?.name ?? null,
    caption: row.description,
    creatorName: row.user?.name ?? null,
    videoUrl,
    thumbnailUrl,
    submittedFeedback,
    // A row that reached the OK path always has an expiry (the resolver treats
    // a null expiry as unusable), so this coalesce is defensive only.
    expiresAt: row.reviewLinkExpiresAt?.toISOString() ?? new Date(0).toISOString(),
    hashtags: publicHashtags(row),
    platforms: publicPlatforms(row),
    // Conditional, and the condition is honesty — see the header note.
    scheduledAt:
      status === "PENDING" || publishIsInFlight(row, now)
        ? (row.scheduledAt?.toISOString() ?? null)
        : null,
    reference: publicReference(row, referenceStats),
    // ⛔ Always false since boosted posting ended (owner 2026-10-21): no
    // approval charges credits any more. See PublicReviewView#approveSpendsCredits.
    approveSpendsCredits: false,
  };
}
