/**
 * GET    /api/posts/[id] — get a single post with full details, platform metrics & revenue
 * PATCH  /api/posts/[id] — update description/scheduledAt/videoId (only if SCHEDULED)
 * DELETE /api/posts/[id] — cancel a scheduled post
 */
import { billableBoostedTargetCount } from "@/lib/swello/free-platforms";
import { NextRequest, NextResponse } from "next/server";
import { usesSwelloTikTokDefaults, swelloTikTokDefaultsAccountIds, lockSwelloTikTokDefaultsInTx, SwelloTikTokSettingsRefusal, SwelloSettingsStaleRefusal } from "@/lib/swello/tiktok-settings";
import { manualTikTokSettingsSchema as tikTokSettingsSchema, manualTikTokTargetFields as tikTokTargetFields } from "@/lib/swello/tiktok-sound-settings";
import { youtubePatchSettingsSchema, usesSwelloYouTubeDefaults, youtubeTargetFields, swelloYouTubeDefaultsAccountIds, lockSwelloYouTubeDefaultsInTx } from "@/lib/swello/youtube-settings";
import { instagramSettingsSchema, instagramTargetFields, usesSwelloInstagram, swelloInstagramAccountIds, lockSwelloInstagramInTx, explicitSwelloIntentWhere, hasExplicitSwelloIntent, type InstagramPostInput } from "@/lib/swello/instagram-settings";
import { z } from "zod";
import { isPlannerOnlyPostMutation, isSwelloRemoteEdit, PostTransportOwnedError, POST_TRANSPORT_OWNED_CODE } from "@/lib/swello/post-mutation-policy";
import { rescheduleNeverSentPending } from "@/lib/swello/reschedule-never-sent";
import { editRemoteSwelloPost, SwelloEditRefusal, swelloOffAccountsCopy } from "@/lib/swello/remote-edit";
import { selectSwelloTransportInTx, SWELLO_PENDING_TRANSPORT } from "@/lib/swello/transport-selection";
import { submitReadySwelloPost } from "@/lib/swello/ready-post";
import { cancelPendingSwelloPost } from "@/lib/swello/cancel-pending";
import { cancelPristineSwelloPost, cancelRemoteSwelloPost, closeCancelledSwelloPost, finalizeRemoteSwelloCancellation, SwelloCancellationRefusal } from "@/lib/swello/remote-cancellation";
import { swelloRefusalCopy, swelloWaitCopy } from "@/lib/swello/refusal-copy";
import { currentSwelloScheduleGroup, isDeadSwelloSchedule, isTiedToSwelloSchedule } from "@/lib/swello/errors";
import { APPROVAL_DEADLINE_OP_SELECT, approvalDeadlineForPost, BOOSTED_APPROVAL_TOO_LATE, easternLabel, heldApprovalSaveFields, isApprovalTooLate } from "@/lib/swello/approval-deadline";
import {
  BOOSTED_PIPELINE_MIN_LEAD_MS,
  earliestScheduleMs,
  heldBoostedLeadRefusal,
  leadTimeRefusal,
  scheduleLeadTime,
} from "@/lib/scheduling/lead-time";
import { getBoostedLimits } from "@/lib/swello/capabilities";
import { assertBoostedSlotInTx, BoostedSlotRefusal, checkBoostedSlot } from "@/lib/swello/boosted-slot-guard";

import { Prisma, type Plan, type ScheduledPost } from "@prisma/client";
import { requireSession } from "@/lib/session";
import { resolveActingUserId } from "@/lib/community";
import {
  scopeControlledCampaignIds,
  connectedAccountScopeWhere,
} from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import {
  postQueue,
  cancelPostReminderJob,
  enqueuePostReminder,
} from "@/lib/queue";
import { publishPostEvent } from "@/lib/redis-pubsub";
import {
  buildReviewLinkSurface,
  REVIEW_LINK_RAW_COLUMNS,
} from "@/lib/review-link/surface";
import { syncReviewLinkForPostSafe } from "@/lib/review-link/auto-mint";
import { approvalToggleOffLockReason } from "@/lib/review-link/decision-record";
import { applyApprovalToggleToReviewLinkSafe } from "@/lib/review-link/approval-toggle";
import { revokeReviewLinksForVideo } from "@/lib/review-link/token";
import { createSignedDownloadUrl, deleteStorageObject, deleteVideoObject, getPublicUrl } from "@/lib/storage";
import { toNum, toNumOrNull, roundCents } from "@/lib/money";
import { computeCpmPay } from "@/lib/pay-cpm";
import {
  resolveRate,
  alignRevenueWithAggregate,
  type PostPaySnapshot,
  type CampaignPayFallback,
  type ResolvedPostRate,
  type PayoutBreakdown,
} from "@/lib/pay-post";
import {
  isValidStatusTransition,
  explainBlockedTransition,
  type PostStatus,
} from "@/lib/posts/status-transitions";
import {
  canCreatePost,
  effectivePlan,
  trialEndedReason,
  EFFECTIVE_PLAN_SELECT,
  type EffectivePlanUser,
} from "@/lib/plan";
import {
  needsTrialDecision,
  unpaidTrialOverAt,
  boostedBeyondTrialReason,
  BOOSTED_BEYOND_TRIAL_CODE,
} from "@/lib/trial-gate";
import { postNeedsApproval } from "@/lib/approval/gate";
import { safeFacebookPostUrl } from "@/lib/swello/facebook-crosspost-link";
import { finishDeadlinePatch } from "@/lib/editor/deadlines";
import { isApprovalVideoReady } from "@/lib/posts/approval-ready";
import {
  isPostingPaused,
  POSTING_PAUSED_STATUS,
  postingPausedResponseBody,
} from "@/lib/posting/maintenance";
import { resubmitGateFor } from "@/lib/review-link/resubmit-gate";
// The auto-edit publish gates (owner 2026-08-04). Pure module — the GET derives
// the creator-facing hold surface from columns it already loads.
import {
  EDIT_GATE_REQUEST_SELECT,
  editGateSurface,
} from "@/lib/posts/edit-gates";
import { isBrandSponsoredCampaign } from "@/lib/posts/warmup-gate";
import {
  editorHoldReason,
  isOutAtEditor,
  hasOpenPaidEditRequest,
  EDIT_HOLD_REQUEST_SELECT,
  EDIT_REQUEST_OPEN_STATUSES,
  NOT_OUT_AT_EDITOR_WHERE,
  NO_OPEN_PAID_EDIT_REQUEST_WHERE,
} from "@/lib/posts/editor-hold";
import {
  revisionEventCreateData,
  isDuplicateRevisionRound,
} from "@/lib/editor/revisions";
import { handleApprovalDecision, notifyApprovalRequest } from "@/lib/messaging";
import {
  notifyEditorsRevisionRequested,
  notifyEditorsVideoHandedOff,
  notifyVaVideoScheduled,
} from "@/lib/notification-service";
import { planFootageTransition } from "@/lib/footage/workflow";
import {
  isEditorAssignedToCreator,
  resolveSendClipsAccess,
} from "@/lib/editor/editing-access";
import {
  RIPPLE_POOL_TARGET,
  SEND_CLIPS_NO_DESTINATION_REASON,
} from "@/lib/editor/send-clips-copy";
import { isPoolEligiblePlan } from "@/lib/editor/pool-eligibility";
import {
  EDIT_REQUEST_CANCEL_REASON,
  EDIT_REQUEST_STATUS,
  createEditRequest,
  notifyCreatorRequestCancelled,
  refundEditRequestCredits,
} from "@/lib/editor/requests";
import { isAutoGeneratedShell } from "@/lib/planner/orphan-filter";
import { recordAlert } from "@/lib/alerts/record";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import {
  isCreatorScopedCampaign,
  plannableCampaignWhere,
} from "@/lib/campaigns/creator-scope";
import { formatHandle } from "@/lib/platform-display";
import { requireLinkedAccountCampaign } from "@/lib/posts/require-linked-account-campaign";
import type { PlanTier } from "@/lib/plan-tiers";
import type { ScheduleIntent } from "@/lib/scheduling/types";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import {
  isScheduleCreditsRefusedError,
  premiumPostChargeState,
  reconcilePremiumPostCharge,
  recordScheduledPostPublishable,
  refundUnplaceableScheduledPost,
  type PremiumPostReconciliation,
} from "@/lib/scheduling/hooks";
import {
  BOOSTED_CHANGE_FREEZE_MS,
  boostedChangeFrozenFrom,
  loadCampaignBoosted,
  resolvePublishDestination,
  SHEET_HANDOFF_CLAIM_DATA,
} from "@/lib/scheduling/destination";
import {
  fetchHandoffSheetRows,
  writeScheduledPostToHandoffSheet,
  retractHandoffSheetRowsForPost,
  syncHandoffSheetRowContent,
  utcToEtCells,
} from "@/lib/sheets/handoff-writer";
import { getHandoffSheetConfig } from "@/lib/sheets/handoff-config";
import { getHandoffAccessToken } from "@/lib/sheets/client";
import { CAMPAIGN_FULFILMENT, boostedDealUncoveredBody } from "@/lib/plan/boosted-campaigns";
import { loadBoostedDealCoverage } from "@/lib/plan/boosted-coverage";
import { stampPremiumRail } from "@/lib/plan/publish-routing";
import { sameRailWhere } from "@/lib/connected-account/rails";
import { railMismatchRefusal } from "@/lib/connected-account/rail-mismatch";

const patchSchema = z.object({
  // Caption is optional and may be cleared to empty — a post can have no
  // caption. Only the length ceiling is enforced.
  description: z.string().max(2200).optional(),
  hashtags: z.string().max(2200).nullable().optional(),
  script: z.string().max(5000).optional().nullable(),
  scheduledAt: z.string().datetime().optional(),
  // Campaign the post belongs to. Blank-draft saves often hit this route
  // with a freshly-picked campaign from the slideout's picker, so the
  // route MUST persist it — without this field zod strips it and the
  // post stays under "uncategorized". Pass null to detach.
  campaignId: z.string().min(1).nullable().optional(),
  // Pass null to detach the currently-attached video (e.g. "Remove uploaded
  // video" on a blank draft, after #1160's early-attach mints the video +
  // review link server-side the moment the upload finishes — a bare local
  // setState no longer clears the server-side attachment or the live public
  // review URL). Mirrors the campaignId "pass null to detach" convention.
  videoId: z.string().nullable().optional(),
  /**
   * "Keep my original" — the ONLY accepted value is `null`, which dismisses the
   * editor's delivered cut (`ScheduledPost.editedVideoId`). This is the exit
   * from the delivered-but-not-accepted publish hold for a creator who wants to
   * publish the clips they filmed (lib/posts/editor-hold.ts). A creator can
   * never POINT this at a video — only the editor's FINISH writes it.
   */
  editedVideoId: z.null().optional(),
  postToAccountIds: z.array(z.string()).min(1).optional(),
  // Opt into the 10-second minimum schedule buffer for "post now"
  // saves coming through the slideout. Mirrors POST /api/posts so the
  // blank-draft PATCH path enqueues immediately like fresh creates do.
  // Only honored when no approval requires real lead time.
  postNow: z.boolean().optional(),
  /**
   * Per-post CREATOR self-hold — the Auto Poster slideout's "Require approval
   * before publishing" toggle. Mirrors POST /api/posts.
   *
   * This route is the PRIMARY compose path, not a secondary one:
   * `PLANNER_OPTIMISTIC_DRAFTS` defaults ON, so the planner's "+ Add" flow
   * pre-creates a blank draft row and the composer FINALIZES it with a PATCH.
   * Wiring only POST /api/posts would leave the toggle doing nothing for most
   * posts. See the draft-finalize trigger in the approval gate below.
   *
   * `.optional()` with NO `.default(true)` — same reasoning as the create
   * route: the default belongs to the composer, not the API.
   */
  creatorRequireApproval: z.boolean().optional(),
  /**
   * ⛳ THE FULFILMENT RAIL (owner, 2026-08-08). Mirrors POST /api/posts.
   *
   * `false`/absent = the API rail (Post-for-Me): free on every plan, bounded
   * only by `PLAN_LIMITS[plan].postsPerDay`. `true` = the PREMIUM rail: the
   * partner warms the accounts up and posts by hand, for 0.5 credits per platform.
   *
   * ⚠️ IT HAS TO BE HERE, NOT ONLY ON `POST /api/posts`. This route is the
   * PRIMARY compose path — `PLANNER_OPTIMISTIC_DRAFTS` defaults ON, so the
   * planner pre-creates a blank draft and the composer FINALIZES it with a
   * PATCH, and `NewVideoComposer` always finishes this way. Accepting the flag
   * only on the create route would have left the composer control inert for
   * most posts, which is the same trap `creatorRequireApproval` above
   * documents.
   *
   * ⚠️ `.optional()` WITH NO `.default(false)`, AND THE DIFFERENCE MATTERS.
   * `POST` defaults it because it is CREATING a row and a column needs a value.
   * A PATCH that defaulted it would write `premiumRail = false` on every
   * caption autosave and every drag-reschedule, silently clearing an opt-in the
   * composer set moments earlier. Absent must mean "leave the column alone".
   *
   * ⚠️ IGNORED ONCE THE ROW IS PUBLISHABLE — see `railLocked` below. That is
   * what stops a free re-rail of an already-charged (or already-uncharged)
   * post.
   */
  premiumRail: z.boolean().optional(),
  // Per-account TikTok + YouTube compliance settings keyed by
  // connectedAccountId. Required for every TIKTOK / YOUTUBE accountId
  // in `postToAccountIds` (no app defaults — TikTok CSG + COPPA).
  // Same shape POST /api/posts accepts; mirrored here so blank-draft
  // PATCH saves through the slideout don't strand targets with NULL
  // compliance fields.
  tiktokSettings: z.record(z.string(), tikTokSettingsSchema).optional(),
  youtubeSettings: z
    .record(
      z.string(),
      youtubePatchSettingsSchema,
    )
    .optional(),
  // Per-account Instagram settings keyed by connectedAccountId. Same shape
  // POST /api/posts accepts. OPTIONAL for every INSTAGRAM accountId — unlike
  // TikTok/YouTube there are no required IG fields; a missing entry simply
  // publishes a normal reel. trialReel=true publishes as an IG Trial Reel
  // (non-followers first) with the given graduation strategy.
  instagramSettings: z
    .record(
      z.string(),
      instagramSettingsSchema,
    )
    .optional(),
  // Manual status override from the Stages planner view. Only allows
  // moving between user-controllable states — never PUBLISHED /
  // PUBLISHING / FAILED (the worker owns those). SCHEDULED is the
  // "Filming + Editing" / draft state, CANCELLED ends the post.
  //
  // SECURITY (Codex F1/F2): PENDING_APPROVAL is NOT user-settable. A creator
  // can neither HOLD a post (move it into PENDING_APPROVAL — that's the
  // post-create / reschedule routing gate's job) nor RELEASE a held post
  // (PENDING_APPROVAL → SCHEDULED — that's brand-only, via /approve). The enum
  // therefore omits PENDING_APPROVAL entirely; the transition MATRIX
  // (lib/posts/status-transitions.ts, "user") is the second line of defense.
  status: z.enum(["SCHEDULED", "CANCELLED"]).optional(),
  // Planner-only creative-production phase. Drives the planner's section
  // grouping. Independent of `status` — any phase can be set from any
  // status (no transition matrix). The worker auto-syncs `POSTED` when
  // it flips status to PUBLISHED / PARTIALLY_PUBLISHED. The DB column is
  // non-null with default NOT_STARTED so we don't accept null here.
  // FEEDBACK is a legacy phase (brand approval removed) and renders folded into
  // EDITING, but it MUST stay accepted here: legacy rows still carry it, and a
  // planner drag onto/near such a row sends `creativePhase: "FEEDBACK"`.
  // Omitting it made zod reject the whole PATCH, surfacing as the generic
  // "Couldn't reorder post" toast when dragging a (posted) card.
  creativePhase: z
    .enum(["NOT_STARTED", "FILMING", "EDITING", "FEEDBACK", "ERROR", "POSTED"])
    .optional(),
  // When the user manually flips stage to POSTED, they can attach the
  // live IG / TikTok URLs. We persist them on the ScheduledPost so the
  // sync worker / PFM importer can pull engagement.
  manualPostUrls: z
    .object({
      instagram: z.string().url().optional(),
      tiktok: z.string().url().optional(),
    })
    .optional(),
  // FIX 4 — drag-and-drop sort order. The client picks a midpoint
  // between adjacent rows' sortOrders (see lib/planner/sort-order.ts)
  // and PATCHes the moved row. Cross-phase moves combine a sortOrder
  // with a creativePhase change in the SAME request — the server
  // applies both transactionally so the row never appears in the
  // wrong section. The editable-statuses gate (below) is BYPASSED for
  // sortOrder-only / sortOrder+creativePhase requests for the same
  // reason creativePhase is bypassed: reordering is independent of
  // the publishing pipeline.
  sortOrder: z.number().int().min(1).max(2_000_000_000).optional(),
  /** Creator footage workflow — structured phase transitions (see lib/footage/workflow.ts). */
  footageAction: z.enum(["HAND_OFF", "APPROVE", "REQUEST_REVISION"]).optional(),
  /**
   * HAND_OFF only — WHICH assigned editor gets these clips.
   *
   * A creator can hold assignments in several orgs at once and picks one on
   * the send surface (owner, 2026-08-19). Not persisted: there is no column
   * for it and the choice only has to survive this request, which is where the
   * notification is fired. Omitted keeps the old behaviour (every assigned
   * editor is told), so an older client still works.
   *
   * ⚠️ VALIDATED below against the EditorAssignment ROW, never trusted.
   */
  handOffEditorUserId: z.string().trim().min(1).max(64).optional(),
  /** Optional original brief for the pool job; never published as a caption. */
  handOffNotes: z.string().trim().max(5000).optional(),
  handOffVideoCount: z.number().int().min(1).max(20).optional(),
  /**
   * REQUEST_REVISION only — what the creator wants changed, in their words.
   *
   * It is NOT persisted on ScheduledPost: the EditorAssignment flow
   * has no revision-note column (the pool's `EditTask.revisionNote` belonged to the removed Ultra
   * pool), and adding one is a schema change this does not need. The note rides
   * the editor's notification body, which `notifyEditorsRevisionRequested`
   * already supports for the VA's identical "needs changes" note.
   *
   * ponytail: notification-only, so the note is not re-readable on the post
   * later. Give ScheduledPost a `revisionNote` column if the editor ever needs
   * to re-read it after the notification scrolls away.
   */
  revisionNote: z.string().trim().max(1000).optional(),
  // ─── RESUBMIT A DENIED POST FOR REVIEW ────────────────────────────────────
  //
  // The ONLY way out of REJECTED (2026-07-31). `USER_TRANSITIONS.REJECTED` is
  // now `[]`, so a denied post can no longer be laundered onto the schedule by
  // a plain `{ status: "SCHEDULED" }` — the owner's "if a reviewer denied it,
  // it shouldnt be allowed to be scheduled".
  //
  // An EXPLICIT INTENT FIELD rather than a status, deliberately. The old
  // resubmit expressed itself as a status move plus a `creatorRequireApproval`
  // flag that happened to make the gate re-hold the post; the re-hold was a
  // side effect of a field the client could simply omit. This names the action,
  // so the route can enforce all three of its rules (video must have changed,
  // always land at PENDING_APPROVAL, always leave an exit) instead of hoping a
  // client sent the right payload.
  //
  // `z.literal(true)` — there is no "resubmit: false" action; omit the field.
  resubmitForReview: z.literal(true).optional(),
});

type Params = { params: Promise<{ id: string }> };

// ─── Revenue calculation ──────────────────────────────────────────────────────
// PostPaySnapshot / CampaignPayFallback / ResolvedPostRate / resolveRate /
// CampaignPayRow / PayoutBreakdown / alignRevenueWithAggregate live in
// lib/pay-post.ts (imported above) — a route.ts module may export only its
// HTTP verb handlers + segment config, so the two value exports Next's
// generated types rejected (resolveRate, alignRevenueWithAggregate) had to
// move; the rest of this pure computation moved with them rather than split
// across a route/lib boundary mid-graph. See lib/pay-post.ts's docblock.

function pickOverride(snapshots: readonly PostPaySnapshot[]): number | null {
  for (const s of snapshots) {
    if (s.manualEarningsOverride !== null && s.manualEarningsOverride !== undefined) {
      return toNumOrNull(s.manualEarningsOverride);
    }
  }
  return null;
}

function calcRevenue(
  totalViews: number,
  rate: ResolvedPostRate
): { readonly base: number; readonly bonus: number; readonly cpm: number; readonly total: number } {
  // Base pay only applies once the post clears the campaign's view minimum.
  // A just-published post with ~0 views earns $0 base until it reaches
  // basePayMinViews (0 = no minimum). Without this gate a brand-new post
  // showed full base pay (e.g. $35) the instant it went live.
  const rawBase = rate.paymentPerVideo ?? 0;
  const base =
    rate.basePayMinViews > 0 && totalViews < rate.basePayMinViews ? 0 : rawBase;
  let bonus = 0;
  if (rate.viewBonuses && rate.viewBonuses.length > 0) {
    // viewBonuses sorted by views asc — pick the highest tier the post qualifies for
    for (const vb of rate.viewBonuses) {
      if (totalViews >= vb.views) bonus = vb.bonus;
    }
  }
  // CPM component (lib/pay-cpm.ts) — per-video on the qualifying views, NOT
  // gated by the base-pay min-views (the schedule applies its own cpmMinViews
  // floor), and never part of the bonus REPLACE max() comparison.
  const cpm = toNum(
    computeCpmPay(totalViews, {
      ratePerUnit: rate.cpmRate,
      viewUnit: rate.cpmViewUnit,
      capViews: rate.cpmCapViews,
      tiers: rate.cpmTiers,
      minViews: rate.cpmMinViews,
    })
  );
  const baseAndBonus =
    rate.viewBonusMode === "ADD"
      ? base + bonus
      : bonus > 0
        ? Math.max(base, bonus)
        : base;
  // cpmMode composition (mirrors lib/pay-aggregate computeAggregatePay):
  // ADD = CPM rides on top; REPLACE = the better of the two lanes.
  const total =
    rate.cpmMode === "REPLACE"
      ? Math.max(baseAndBonus, cpm)
      : baseAndBonus + cpm;
  return { base, bonus, cpm, total: roundCents(total) };
}

function computePayout(
  totalViews: number,
  snapshots: readonly PostPaySnapshot[],
  campaign: CampaignPayFallback | null
): { readonly base: number; readonly bonus: number; readonly cpm: number; readonly total: number; readonly isManualOverride: boolean } {
  const override = pickOverride(snapshots);
  if (override !== null) {
    return { base: override, bonus: 0, cpm: 0, total: override, isManualOverride: true };
  }
  const rate = resolveRate(snapshots, campaign);
  const { base, bonus, cpm, total } = calcRevenue(totalViews, rate);
  return { base, bonus, cpm, total, isManualOverride: false };
}

/**
 * Fetch the creator's full video set for `campaignId` and run the marginal
 * alignment above. One indexed query per post-detail GET; skipped entirely
 * for overridden posts.
 */
async function alignWithCampaignAggregate(
  campaignId: string,
  campaign: CampaignPayFallback,
  thisGroupRowIds: ReadonlySet<string>,
  perPost: PayoutBreakdown,
): Promise<PayoutBreakdown> {
  if (perPost.isManualOverride) return perPost;
  const rows = await prisma.platformPost.findMany({
    // disconnectedAt: null — the dashboard/finances/pay-cycle aggregates only
    // count posts on currently-connected accounts; a disconnected account's
    // old videos must not skew this post's bonus attribution either.
    where: { connectedAccount: { campaignId, disconnectedAt: null } },
    select: {
      id: true,
      viewCount: true,
      postedAt: true,
      excludeFromEarnings: true,
      // Canonical exclusion — must be folded into the combined CPM set (F6).
      markedIrrelevantAt: true,
      manualEarningsOverride: true,
      paymentPerVideoSnapshot: true,
      basePayMinViewsSnapshot: true,
      viewBonusesSnapshot: true,
      viewBonusModeSnapshot: true,
      cpmRateSnapshot: true,
      cpmViewUnitSnapshot: true,
      cpmCapViewsSnapshot: true,
      cpmTiersSnapshot: true,
      cpmModeSnapshot: true,
      cpmMinViewsSnapshot: true,
      tierEvaluationModeSnapshot: true,
      unifiedVideoLink: { select: { unifiedVideoId: true } },
    },
  });
  return alignRevenueWithAggregate(rows, thisGroupRowIds, campaign, perPost);
}

// ─── GET ──────────────────────────────────────────────────────────────────────

async function getHandler(_req: NextRequest, { params }: Params) {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  const { id } = await params;

  // REASSIGNMENT ESCAPE (codex F3-r4): the post's CAMPAIGN is tenant-scoped
  // below (~:713), but its `targets` serialize each target's connectedAccount
  // id/handle AND drive the per-target PlatformPost metrics/mediaUrl/permalink
  // lookup, and `engagementSessions.connectedAccount` serializes a handle too. A
  // target's / session's connectedAccount can be REASSIGNED to another org after
  // the post's campaign guard passes. Embed the scope as a RELATION predicate on
  // the connectedAccount at BOTH relation boundaries so its CURRENT campaign is
  // read ATOMICALLY with the child (no snapshot-set check/use race); a reassigned/
  // detached account drops out, and its PlatformPost is never queried (targetKeys
  // derive from the filtered targets). `null` off-impersonation → no-op
  // predicates, byte-identical self-access.
  const accountScopeWhere = impersonating
    ? await connectedAccountScopeWhere(scopeOrgId!, userId!)
    : null;

  const post = await prisma.scheduledPost.findFirst({
    where: { id, userId: userId! },
    include: {
      video: true,
      /**
       * The editor's DELIVERED cut, if there is one (ScheduledPost.editedVideoId).
       * Separate from `video`, which is the creator's own footage and is what
       * the publish path posts — see the schema comment. Surfacing it here is
       * the creator half of the round trip (owner 2026-08-18: *"when the editor
       * gets done and attaches it on their end it should show up on the
       * creator's end"*).
       */
      editedVideo: true,
      // The post owner's account-wide review-link kill switch
      // (lib/review-link/gate.ts), for deriving `reviewLink` below. Stripped
      // from the response — it is an account setting, not page data.
      user: { select: { reviewLinksDisabled: true } },
      campaign: {
        select: {
          id: true,
          name: true,
          color: true,
          paymentPerVideo: true,
          basePayMinViews: true,
          viewBonuses: true,
          viewBonusMode: true,
          cpmRate: true,
          cpmViewUnit: true,
          cpmCapViews: true,
          cpmTiers: true,
          cpmMode: true,
          cpmMinViews: true,
          tierEvaluationMode: true,
          // Stack 2: HIGHEST|COMBINED cross-platform view aggregation.
          viewAggregationMode: true,
          // brandId + brand.orgType feed isBrandSponsoredCampaign so the
          // creator's rejection-feedback card knows whether a brand reviewed it
          // ("Brand feedback") or the Ripple team did ("Ripple team feedback").
          brandId: true,
          brand: { select: { orgType: true } },
        },
      },
      targets: {
        // Response-safe connectedAccount projection: the enriched targets are
        // serialized into the post-detail JSON (this route is impersonation-
        // readable). A bare `include: { connectedAccount: true }` shipped EVERY
        // ConnectedAccount column — the AES-256-GCM ciphertexts (accessToken,
        // refreshToken, pageAccessToken, browserCookies), the residential
        // proxyUrl and the anti-detection fingerprintSeed — to the browser, a
        // cross-tenant account-takeover primitive. The creator post-detail UI
        // only reads id / platform / username off each target (see
        // app/posts/[id]/page.tsx PostTarget + PlannerSlideout), so select
        // exactly those.
        //
        // Reassignment escape (codex F3-r4): under View-as admit only targets
        // whose connectedAccount is STILL owned by the bound org, read atomically
        // via the relation predicate. `where: {}` off-impersonation → byte-identical.
        where: accountScopeWhere ? { connectedAccount: accountScopeWhere } : {},
        include: {
          connectedAccount: {
            select: { id: true, platform: true, username: true },
          },
          facebookCrosspostPlatformPost: {
            select: {
              id: true, platform: true, connectedAccountId: true, platformPostId: true,
              viewCount: true, likeCount: true, commentCount: true, mediaUrl: true,
              permalinkUrl: true, paymentPerVideoSnapshot: true,
              basePayMinViewsSnapshot: true, viewBonusesSnapshot: true,
              viewBonusModeSnapshot: true, cpmRateSnapshot: true,
              cpmViewUnitSnapshot: true, cpmCapViewsSnapshot: true,
              cpmTiersSnapshot: true, cpmModeSnapshot: true,
              cpmMinViewsSnapshot: true, tierEvaluationModeSnapshot: true,
              manualEarningsOverride: true,
            },
          },
        },
      },
      // Latest decided approval record — feeds the creator's "Brand feedback"
      // card (who/when rejected). Owner-only by construction: this whole query
      // is scoped `where: { id, userId }`. The reject REASON itself lives on
      // ScheduledPost.rejectionReason (single source of truth) and is already
      // in the spread payload.
      approvalRecords: {
        where: { status: { in: ["APPROVED", "REJECTED"] } },
        orderBy: { decidedAt: "desc" },
        take: 1,
        select: { status: true, decidedByName: true, decidedAt: true },
      },
      logs: { orderBy: { createdAt: "desc" } },
      // ⛳ THE AUTO-EDIT PUBLISH GATES (owner 2026-08-04). Two columns per
      // linked editing request, projected through the gate module's own select.
      // Feeds the derived `editGate` surface below, NOT the client — the raw
      // relation is stripped from the payload.
      //
      // This route is where the hold notification's link lands
      // (`/posts/<id>`), so it is the one surface that MUST be able to say why
      // the post did not go out. Empty for every row that never raised an
      // editing request, which is every row in production today.
      plannedEditRequests: { select: EDIT_GATE_REQUEST_SELECT },
      batchEditRequest: { select: EDIT_HOLD_REQUEST_SELECT },
      engagementSessions: {
        // Reassignment escape (codex F3-r4): `connectedAccount` here has the
        // same unchecked current-assignment relationship as targets — admit only
        // sessions on an account STILL owned by the bound org under View-as, read
        // atomically via the relation predicate. `connectedAccount` is required on
        // EngagementSession, so a reassigned account (now foreign) is excluded.
        // No-op off-impersonation.
        where: {
          recordingUrl: { not: null },
          ...(accountScopeWhere
            ? { connectedAccount: accountScopeWhere }
            : {}),
        },
        select: {
          id: true,
          platform: true,
          sessionType: true,
          status: true,
          recordingUrl: true,
          connectedAccount: {
            select: { username: true, platform: true },
          },
        },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  if (!post) {
    // Fall back to PlatformPost or UnifiedVideo (for synced videos from finances)
    return handlePlatformPostFallback(id, userId!, { impersonating, scopeOrgId });
  }

  // Impersonation scope (TENANT-BOUND): a leader "viewing as" a member M may not
  // read M's post detail (pay config, connected-account identifiers, scheduled
  // content) for a campaign owned by ANOTHER brand M happens to belong to. Admit
  // iff the post's CAMPAIGN is owned by the bound org (`scopeOrgId`). A post with
  // NO campaign linkage is denied under impersonation (fail-closed). 404 (never
  // reveal a foreign id exists), matching this route's not-found style. No-op /
  // byte-identical when not impersonating.
  if (impersonating) {
    if (
      !post.campaign ||
      !(await scopeControlledCampaignIds(scopeOrgId!, [post.campaign.id])).has(
        post.campaign.id,
      )
    ) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
  }

  // Fetch PlatformPost metrics for each published target.
  // CRITICAL: must scope by connectedAccountId AND platformPostId — `platformPostId`
  // alone is the external platform ID and is only unique per (account, post).
  // Facebook analytics share the Instagram owner, so also require the target platform.
  const targetKeys = post.targets
    .filter((t): t is typeof t & { platformPostId: string } => !!t.platformPostId)
    .map((t) => ({
      connectedAccountId: t.connectedAccountId,
      platformPostId: t.platformPostId,
      platform: t.connectedAccount.platform,
    }));

  const platformPosts = targetKeys.length > 0
    ? await prisma.platformPost.findMany({
        where: {
          OR: targetKeys.map((k) => ({
            connectedAccountId: k.connectedAccountId,
            platformPostId: k.platformPostId,
            platform: k.platform,
          })),
        },
        select: {
          id: true,
          connectedAccountId: true,
          platformPostId: true,
          viewCount: true,
          likeCount: true,
          commentCount: true,
          mediaUrl: true,
          permalinkUrl: true,
          paymentPerVideoSnapshot: true,
          basePayMinViewsSnapshot: true,
          viewBonusesSnapshot: true,
          viewBonusModeSnapshot: true,
          cpmRateSnapshot: true,
          cpmViewUnitSnapshot: true,
          cpmCapViewsSnapshot: true,
          cpmTiersSnapshot: true,
          cpmModeSnapshot: true,
          cpmMinViewsSnapshot: true,
          tierEvaluationModeSnapshot: true,
          manualEarningsOverride: true,
        },
      })
    : [];

  // Key by composite (account, platformPostId) so two accounts with the
  // same external ID don't collide.
  const metricsMap = new Map(
    platformPosts.map((pp) => [`${pp.connectedAccountId}:${pp.platformPostId}`, pp]),
  );
  const exactFacebookPost = (target: (typeof post.targets)[number]) =>
    target.connectedAccount.platform === "INSTAGRAM" &&
    target.igFacebookCrosspost === true &&
    target.facebookCrosspostPlatformPost?.platform === "FACEBOOK" &&
    target.facebookCrosspostPlatformPost.connectedAccountId === target.connectedAccountId
      ? target.facebookCrosspostPlatformPost
      : null;
  const facebookPlatformPosts = post.targets.flatMap((target) => {
    const row = exactFacebookPost(target);
    return row ? [row] : [];
  });
  const payoutPlatformPosts = [...platformPosts, ...facebookPlatformPosts];

  const providerTimes = await loadSwelloTargetDetails([{ ...post, visibleAccountIds: post.targets.map(t => t.connectedAccount.id) }], impersonating ? undefined : userId ?? undefined);
  // Build enriched targets with metrics
  const enrichedTargets = post.targets.map((t) => {
    const metrics = t.platformPostId
      ? metricsMap.get(`${t.connectedAccountId}:${t.platformPostId}`)
      : null;
    const facebookMetrics = exactFacebookPost(t);
    return {
      ...t,
      ...(providerTimes.get(post.id)?.get(t.connectedAccount.id) ?? { remoteScheduledFor: null }),
      metrics: metrics
        ? {
            viewCount: metrics.viewCount,
            likeCount: metrics.likeCount,
            commentCount: metrics.commentCount,
            mediaUrl: metrics.mediaUrl,
            // Canonical post URL captured at sync time — the client's
            // click-through PREFERS it over constructing (B3).
            permalinkUrl: metrics.permalinkUrl,
          }
        : null,
      facebookAnalytics: facebookMetrics
        ? {
            viewCount: facebookMetrics.viewCount,
            likeCount: facebookMetrics.likeCount,
            commentCount: facebookMetrics.commentCount,
            permalinkUrl: safeFacebookPostUrl(facebookMetrics.permalinkUrl),
          }
        : null,
      facebookCrosspostPlatformPost: undefined,
    };
  });

  // Compute total views across all targets — shown in the UI as the
  // post's combined reach.
  // `PostTarget.viewCount` is NOT a fallback here. PR #1553 deleted its only
  // writer, so the column is write-dead: 8301 of 8303 rows hold 0 and the two
  // that don't are QA fixtures. Reading it added nothing and, on
  // `bestPlatformViews` below, re-opened the money path #1553 closed —
  // `PlatformPost.viewCount` is the sole source of truth for views.
  const totalViews = enrichedTargets.reduce(
    (sum, t) => sum + (t.metrics?.viewCount ?? 0) + (t.facebookAnalytics?.viewCount ?? 0),
    0
  );

  // Per-platform view counts qualify the post for base pay + bonus tiers
  // using the HIGHEST single-platform count — never the cross-platform sum.
  // This matches the finances route and the campaign Revenue panel's
  // calcPay: two targets at 600 views each must NOT clear a 1000-view
  // minimum just because 600 + 600 = 1200.
  const bestPlatformViews = enrichedTargets.reduce(
    (max, t) => Math.max(max, t.metrics?.viewCount ?? 0, t.facebookAnalytics?.viewCount ?? 0),
    0
  );

  // Revenue: prefer per-post snapshot (locked at sync time), fall back to
  // campaign current values for legacy posts. Manual override wins outright.
  // Then align with the canonical campaign-level bonus aggregate — the view
  // bonus pays ONCE per campaign on summed views, never per post.
  const revenue = post.campaign
    ? await alignWithCampaignAggregate(
        post.campaign.id,
        post.campaign,
        new Set(payoutPlatformPosts.map((p) => p.id)),
        computePayout(bestPlatformViews, payoutPlatformPosts, post.campaign),
      )
    : null;

  // Use public S3 URL for video preview (no presigning overhead)
  let videoUrl: string | null = null;
  if (post.video) {
    try {
      videoUrl = getPublicUrl(post.video.storagePath);
    } catch {
      // Non-critical — video preview just won't load
    }
  }

  // Convert BigInt fields before JSON serialization
  const safeVideo = post.video
    ? { ...post.video, sizeBytes: post.video.sizeBytes.toString() }
    : null;
  const safeEditedVideo = post.editedVideo
    ? { ...post.editedVideo, sizeBytes: post.editedVideo.sizeBytes.toString() }
    : null;
  let editedVideoUrl: string | null = null;
  if (post.editedVideo) {
    try {
      editedVideoUrl = getPublicUrl(post.editedVideo.storagePath);
    } catch {
      // Non-critical — the preview just won't load; the row still says a
      // delivery exists, which is the fact that matters.
    }
  }

  // Ultra viral-script P3 (creator surface) — join TrendingFormat name +
  // description when this row's script-drop pick matched a published format
  // (P1 provenance, ScheduledPost.trendingFormatId). Single-row route, so
  // this is one lookup at most — never a per-row loop. Null for every row
  // with no trendingFormatId, and also for a stamped id whose TrendingFormat
  // has since been deleted/unpublished.
  const trendingFormat = post.trendingFormatId
    ? await prisma.trendingFormat.findUnique({
        where: { id: post.trendingFormatId },
        select: { name: true, description: true },
      })
    : null;

  // Spec §2.3/§2.7: a held Boosted post at Swello must be approved by this
  // instant (earliest jittered Swello time - 3h), shown as "approve by
  // <deadline ET>". `approvalTooLate`: an approval is refused now (the
  // deadline passed, or it was already taken off the schedule), as the list.
  const approval = await approvalDeadlineForPost(post).catch(() => null);

  return NextResponse.json({
    ...post,
    ...(approval ? { approvalDeadline: approval.approvalDeadline, approvalTooLate: approval.tooLate } : {}),
    trendingFormat,
    // ⛳ THE AUTO-EDIT HOLD, AS ONE OBJECT — the seam the planner slide-out and
    // this page render. `null` for every post the gates do not govern and for
    // every governed post that is simply going to publish, so a surface can
    // render it unconditionally and show nothing when there is nothing to say.
    //
    // DERIVED FROM THE ROW, never stored: the three facts it reads (the request
    // status, `videoId`, the review anchor) are already columns, and a fourth
    // column mirroring them is a second source of one truth. See
    // lib/posts/edit-gates.ts for the status-vs-derived argument in full.
    editGate: editGateSurface(post, post.plannedEditRequests ?? []),
    // The relation is stripped below, so the send control gets the one fact it
    // needs: a paid pool job is still out (reason 3 of the editor hold).
    openPaidEditRequest: hasOpenPaidEditRequest(post),
    approvalReady: isApprovalVideoReady(post),
    // The raw relation was selected only to compute the surface above. It is an
    // internal marketplace record, not something a post-detail payload should
    // start shipping.
    plannedEditRequests: undefined,
    // Share view for the brand-reviewer link. Derived from columns already
    // loaded on this row — no extra query, and no mint: a token comes into
    // existence on the video-ATTACH event (lib/review-link/auto-mint.ts) or
    // through an explicit POST to /api/brand/posts/[id]/review-link, never as
    // a side effect of a GET.
    reviewLink: buildReviewLinkSurface({
      videoId: post.videoId,
      autoFeedbackOverride: post.autoFeedbackOverride,
      ownerLinksDisabled: post.user?.reviewLinksDisabled ?? false,
      creativePhase: post.creativePhase,
      editedVideoId: post.editedVideoId,
      editClaimDueAt: post.editClaimDueAt,
      editDeliveryDueAt: post.editDeliveryDueAt,
      plannedEditRequests: post.plannedEditRequests,
      batchEditRequest: post.batchEditRequest,
      reviewPublicId: post.reviewPublicId,
      reviewLinkExpiresAt: post.reviewLinkExpiresAt,
      reviewLinkRevokedAt: post.reviewLinkRevokedAt,
    }),
    // `user` was selected only to feed the gate above.
    user: undefined,
    // The derived `reviewLink` above is the ONLY form of the link the client
    // gets. Until now `...post` shipped the raw `reviewPublicId` — a live
    // bearer token — on every post-detail GET, whether or not the link was
    // still valid. Strip the raw columns.
    ...REVIEW_LINK_RAW_COLUMNS,
    // Surface the latest decision (who/when) as a single object; drop the raw
    // relation array from the payload (`undefined` is stripped by JSON).
    approvalRecords: undefined,
    approvalDecision: post.approvalRecords[0] ?? null,
    // True only for a genuine brand-sponsored post — the rejection-feedback card
    // reads this to attribute feedback to the brand vs the Ripple team (VA).
    isBrandSponsored: isBrandSponsoredCampaign(post.campaign),
    // post.campaign.paymentPerVideo is a Decimal money column — serialize
    // it so the client receives a plain number, not a quoted string (P1-8).
    campaign: post.campaign
      ? {
          ...post.campaign,
          // The brand relation was selected only to compute isBrandSponsored
          // above; drop it (and keep brandId) from the client payload.
          brand: undefined,
          paymentPerVideo: toNumOrNull(post.campaign.paymentPerVideo),
          // cpmRate is the only other Decimal in the cpm field set — raw
          // Decimals stringify wrong in JSON (Bugbot).
          cpmRate: toNumOrNull(post.campaign.cpmRate ?? null),
        }
      : post.campaign,
    video: safeVideo,
    editedVideo: safeEditedVideo,
    editedVideoUrl,
    targets: enrichedTargets,
    totalViews,
    revenue,
    videoUrl,
  });
}

// ─── Fallback: PlatformPost / UnifiedVideo ───────────────────────────────────

async function handlePlatformPostFallback(
  id: string,
  userId: string,
  scope: { impersonating: boolean; scopeOrgId: string | null },
) {
  // Try as UnifiedVideo (cross-platform matched group)
  const unified = await prisma.unifiedVideo.findFirst({
    where: { id, userId },
    select: {
      id: true,
      label: true,
      links: {
        select: {
          id: true,
          platformPost: {
            select: {
              id: true,
              platform: true,
              platformPostId: true,
              caption: true,
              mediaUrl: true,
              permalinkUrl: true,
              viewCount: true,
              likeCount: true,
              commentCount: true,
              postedAt: true,
              paymentPerVideoSnapshot: true,
              basePayMinViewsSnapshot: true,
              viewBonusesSnapshot: true,
              viewBonusModeSnapshot: true,
              cpmRateSnapshot: true,
              cpmViewUnitSnapshot: true,
              cpmCapViewsSnapshot: true,
              cpmTiersSnapshot: true,
              cpmModeSnapshot: true,
              cpmMinViewsSnapshot: true,
              tierEvaluationModeSnapshot: true,
              manualEarningsOverride: true,
              connectedAccount: {
                select: {
                  id: true,
                  platform: true,
                  username: true,
                  campaign: {
                    select: {
                      id: true,
                      name: true,
                      color: true,
                      paymentPerVideo: true,
                      basePayMinViews: true,
                      viewBonuses: true,
                      viewBonusMode: true,
                      cpmRate: true,
                      cpmViewUnit: true,
                      cpmCapViews: true,
                      cpmTiers: true,
                      cpmMode: true,
                      cpmMinViews: true,
                      tierEvaluationMode: true,
                      // Stack 2: HIGHEST|COMBINED cross-platform view aggregation.
                      viewAggregationMode: true,
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  });

  if (unified && unified.links.length > 0) {
    const firstPost = unified.links[0].platformPost;
    const campaign = firstPost.connectedAccount.campaign;
    // Impersonation scope (TENANT-BOUND, P1-GATE2 F4): the fallback serializes
    // EVERY linked post's handle, metrics, media/permalink and payout inputs — so
    // it is NOT enough to gate the whole group on links[0]'s campaign. Account
    // reassignment (app/api/accounts/[id]/route.ts) can split a unified group
    // across orgs; a group whose FIRST link is org A but which also carries an
    // org-B link would then leak org B's row to a "View as" org-A leader. Admit
    // the group only if EVERY link's campaign is owned by the bound org
    // (`scopeOrgId`); any link with no campaign linkage, or any cross-org link,
    // denies the whole group (fail-closed). 404 — never reveal a foreign id
    // exists. No-op / byte-identical when not impersonating.
    if (scope.impersonating) {
      const linkCampaignIds = unified.links.map(
        (l) => l.platformPost.connectedAccount.campaign?.id ?? null,
      );
      if (linkCampaignIds.some((cid) => cid === null)) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
      const allowed = await scopeControlledCampaignIds(
        scope.scopeOrgId!,
        linkCampaignIds as string[],
      );
      if (!(linkCampaignIds as string[]).every((cid) => allowed.has(cid))) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
    }
    const allLinkedPosts = unified.links.map((l) => l.platformPost);

    const targets = unified.links.map((l) => ({
      id: l.platformPost.id,
      platformPostId: l.platformPost.platformPostId,
      status: "PUBLISHED",
      publishedAt: l.platformPost.postedAt.toISOString(),
      viewCount: l.platformPost.viewCount,
      linkId: l.id,
      unifiedVideoId: unified.id,
      connectedAccount: {
        platform: l.platformPost.platform,
        username: l.platformPost.connectedAccount.username,
      },
      metrics: {
        viewCount: l.platformPost.viewCount,
        likeCount: l.platformPost.likeCount,
        commentCount: l.platformPost.commentCount,
        mediaUrl: l.platformPost.mediaUrl,
        permalinkUrl: l.platformPost.permalinkUrl,
      },
    }));

    const posts = unified.links.map((l) => l.platformPost);
    const totalViews = Math.max(...posts.map((p) => p.viewCount));
    const revenue = campaign
      ? await alignWithCampaignAggregate(
          campaign.id,
          campaign,
          new Set(allLinkedPosts.map((p) => p.id)),
          computePayout(totalViews, allLinkedPosts, campaign),
        )
      : null;

    return NextResponse.json({
      id: unified.id,
      description: firstPost.caption,
      hashtags: null,
      firstComment: null,
      status: "PUBLISHED",
      scheduledAt: firstPost.postedAt.toISOString(),
      createdAt: firstPost.postedAt.toISOString(),
      video: null,
      campaign: campaign ? { id: campaign.id, name: campaign.name, color: campaign.color, paymentPerVideo: toNumOrNull(campaign.paymentPerVideo), viewBonuses: campaign.viewBonuses, cpmRate: toNumOrNull(campaign.cpmRate ?? null), cpmViewUnit: campaign.cpmViewUnit ?? 1000, cpmCapViews: campaign.cpmCapViews ?? null, cpmTiers: campaign.cpmTiers ?? null } : null,
      targets,
      logs: [],
      totalViews,
      revenue,
      videoUrl: null,
      _type: "synced",
    });
  }

  // Try as standalone PlatformPost.
  // CRITICAL: ownership filter must be in the WHERE clause — never query first
  // and check ownership after, that leaks one DB roundtrip and risks TypeError
  // if connectedAccount happens to be missing.
  const platformPost = await prisma.platformPost.findFirst({
    where: {
      id,
      connectedAccount: { userId },
    },
    select: {
      id: true,
      platform: true,
      platformPostId: true,
      caption: true,
      mediaUrl: true,
      permalinkUrl: true,
      viewCount: true,
      likeCount: true,
      commentCount: true,
      postedAt: true,
      paymentPerVideoSnapshot: true,
      basePayMinViewsSnapshot: true,
      viewBonusesSnapshot: true,
      viewBonusModeSnapshot: true,
      cpmRateSnapshot: true,
      cpmViewUnitSnapshot: true,
      cpmCapViewsSnapshot: true,
      cpmTiersSnapshot: true,
      cpmModeSnapshot: true,
      cpmMinViewsSnapshot: true,
      tierEvaluationModeSnapshot: true,
      manualEarningsOverride: true,
      connectedAccount: {
        select: {
          id: true,
          platform: true,
          username: true,
          userId: true,
          campaign: {
            select: {
              id: true,
              name: true,
              color: true,
              paymentPerVideo: true,
              basePayMinViews: true,
              viewBonuses: true,
              viewBonusMode: true,
              cpmRate: true,
              cpmViewUnit: true,
              cpmCapViews: true,
              cpmTiers: true,
              cpmMode: true,
              cpmMinViews: true,
              tierEvaluationMode: true,
              // Stack 2: HIGHEST|COMBINED cross-platform view aggregation.
              viewAggregationMode: true,
            },
          },
        },
      },
    },
  });

  if (platformPost) {
    const campaign = platformPost.connectedAccount.campaign;
    // Impersonation scope: admit the standalone synced post only if its campaign
    // is owned by the bound org (`scopeOrgId`). No campaign → denied under
    // impersonation (fail-closed). No-op for self.
    if (
      scope.impersonating &&
      (!campaign ||
        !(
          await scopeControlledCampaignIds(scope.scopeOrgId!, [campaign.id])
        ).has(campaign.id))
    ) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const targets = [{
      id: platformPost.id,
      platformPostId: platformPost.platformPostId,
      status: "PUBLISHED",
      publishedAt: platformPost.postedAt.toISOString(),
      viewCount: platformPost.viewCount,
      connectedAccount: {
        platform: platformPost.platform,
        username: platformPost.connectedAccount.username,
      },
      metrics: {
        viewCount: platformPost.viewCount,
        likeCount: platformPost.likeCount,
        commentCount: platformPost.commentCount,
        mediaUrl: platformPost.mediaUrl,
        permalinkUrl: platformPost.permalinkUrl,
      },
    }];

    const revenue = campaign
      ? await alignWithCampaignAggregate(
          campaign.id,
          campaign,
          new Set([platformPost.id]),
          computePayout(platformPost.viewCount, [platformPost], campaign),
        )
      : null;

    return NextResponse.json({
      id: platformPost.id,
      description: platformPost.caption,
      hashtags: null,
      firstComment: null,
      status: "PUBLISHED",
      scheduledAt: platformPost.postedAt.toISOString(),
      createdAt: platformPost.postedAt.toISOString(),
      video: null,
      campaign: campaign ? { id: campaign.id, name: campaign.name, color: campaign.color, paymentPerVideo: toNumOrNull(campaign.paymentPerVideo), viewBonuses: campaign.viewBonuses, cpmRate: toNumOrNull(campaign.cpmRate ?? null), cpmViewUnit: campaign.cpmViewUnit ?? 1000, cpmCapViews: campaign.cpmCapViews ?? null, cpmTiers: campaign.cpmTiers ?? null } : null,
      targets,
      logs: [],
      totalViews: platformPost.viewCount,
      revenue,
      videoUrl: null,
      _type: "synced",
    });
  }

  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

export const GET = routeHandler("posts/[id] GET", getHandler);

// ─── PATCH ────────────────────────────────────────────────────────────────────

/**
 * Thrown by the managed-reschedule CAS callback when the compare-and-set on the
 * `(id, status, publishJobId)` tuple read at the top of the handler matches 0
 * rows — i.e. a concurrent publish / retry roll-up changed the parent since the
 * read. Throwing rolls the advisory-locked snap transaction back (nothing is
 * written) so the route can surface a clean 409 instead of clobbering the row.
 */
class ConcurrentPublishConflictError extends Error {
  constructor() {
    super("post changed underneath the PATCH");
    this.name = "ConcurrentPublishConflictError";
  }
}

/**
 * The 409 returned when a parent-mutating PATCH loses the compare-and-set: the
 * post changed underneath the request (most likely it just published). The
 * client should refetch — it must not silently retry the same stale write.
 */
/**
 * ═══ THE KILL SWITCH FOR THE HUMAN RAIL, WIRED TO EVERY EXIT ════════════════
 *
 * A post handed to the staff Sheet leaves the schedule by FOUR routes — cancel,
 * hard delete, re-hold for approval, and video detach — and until now not one of
 * them touched the Sheet. The row stayed LIVE with a blank `rippleStatus`, so a
 * human published a post the creator had withdrawn, to their real audience.
 *
 * ⚠️ 2026-09-06: retracting now DELETES the row rather than annotating it —
 * owner: *"deleting a boosted post isnt getting rid of it from the google sheet
 * for some reaosn"*. Nothing on this side changed; see `retractLiveRows` in
 * `lib/sheets/handoff-writer.ts` for the new meaning and what it still spares.
 * (Hard delete was the worst: it also deletes the storage object the row points
 * at, so staff are left holding an instruction for a video that no longer
 * exists.)
 *
 * Written down ONCE because the four call sites must not drift: the RULE is the
 * same everywhere, and only the CONSEQUENCE of a failure differs (best-effort
 * for the three that leave the row in the database and therefore visible to the
 * write-back sweep; a hard 409 for the delete, which does not).
 *
 * ⛔ NEVER SILENT. A retraction that did not happen is exactly the class of bug
 * this seam has now shipped twice, so every failure alerts CRITICAL with the
 * post id an operator has to strike out of the Sheet by hand, and the boolean
 * this returns is the honest answer, never a shrug.
 *
 * `handoff == null` (`!=`, not `!==` — an absent column means "we do not know of
 * a handoff") short-circuits with `true`: an ordinary post has no Sheet row, and
 * making every cancel pay a Google round-trip would be a tax on the hot path.
 */
async function retractStaffSheetRow(
  postId: string,
  handoff: string | null | undefined,
  reason: string,
): Promise<{ ok: boolean; kind?: string; error?: string }> {
  if (handoff == null) return { ok: true };

  let result: Awaited<ReturnType<typeof retractHandoffSheetRowsForPost>>;
  try {
    result = await retractHandoffSheetRowsForPost(postId, reason);
  } catch (err) {
    // The writer promises never to throw; if that ever stops being true, an
    // escaped exception must not become a 500 that hides a live Sheet row.
    result = {
      ok: false,
      kind: "DB_UNAVAILABLE",
      error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
    };
  }
  if (result.ok) return { ok: true };

  console.error(
    `[posts] FAILED to retract the staff-Sheet row for ${postId} ` +
      `(${result.kind}): ${result.error}`,
  );
  await recordAlert({
    severity: "CRITICAL",
    source: ALERT_SOURCES.API_POSTS_UPDATE,
    code: ALERT_CODES.SHEET_HANDOFF_RETRACTION_FAILED,
    entityType: "ScheduledPost",
    entityId: postId,
    message:
      `Post ${postId} left the schedule (${reason}) but its staff-Sheet row could ` +
      `NOT be DELETED (${result.kind}). The row is STILL LIVE in ` +
      `front of staff with a blank Ripple-status cell — a human may publish a post ` +
      `the creator withdrew, to their real audience. Nothing sweeps this: find the ` +
      `row by Post ID and delete it by hand.`,
    context: { postId, handoff, reason, kind: result.kind },
  }).catch((err) =>
    console.error(`[posts] the retraction alert itself failed for ${postId}:`, err),
  );
  return { ok: false, kind: result.kind, error: result.error };
}

/**
 * ═══ THE QUESTION THE CLOCK CANNOT ANSWER: DID STAFF ALREADY POST IT? ══════
 *
 * `boostedChangeFrozenFrom` answers "could a human plausibly be mid-post right
 * now?" from `scheduledAt` alone. That is a PROXY, and outside its window the
 * proxy is silent — which is exactly where boosted-rail-10 lives:
 *
 *   Staff answer a row EARLY (or very late). The creator cancels. The freeze
 *   does not apply, so the cancel lands: the post is CANCELLED, the 0.5xN
 *   credits are refunded, `retractLiveRows` SKIPS the answered row on purpose
 *   ("their answer is the only record that the post went out") and reports
 *   `ok: true, retracted: 0`, and nobody is told anything. The video is live on
 *   the creator's real audience, Ripple believes it never went out, and the
 *   money came back. One `writeback.mts` tick in the QA lane showed exactly
 *   this: a CANCELLED row that staff had answered, silently skipped.
 *
 * Only ONE cell holds the truth — the staff-owned `post_link` — so this asks it.
 * `handoff == null` short-circuits: an ordinary post has no Sheet row and must
 * not pay a Google round-trip.
 *
 * An unavailable service, token or sheet is UNKNOWN, never confirmation that
 * staff have not published. Callers refuse mutations with a retryable response
 * before cancellation, refunds, account/time changes or asset deletion.
 *
 * ⚠️ AND IT IS A SNAPSHOT. Staff can paste a link in the seconds between this
 * read and the write it guards; `appendScheduledPostRow` re-asks under the write
 * for the reschedule path, and the cancel path's own retraction still refuses to
 * overwrite an answered row. This narrows the window, it does not close it.
 */
type StaffSheetAnswer =
  | { readonly answered: true; readonly postLink: string }
  | { readonly answered: false; readonly known: boolean };

async function staffSheetAnswerForPost(
  postId: string,
  handoff: string | null | undefined,
): Promise<StaffSheetAnswer> {
  if (handoff == null) return { answered: false, known: true };
  try {
    const config = getHandoffSheetConfig();
    if (!config.configured) return { answered: false, known: false };
    const token = await getHandoffAccessToken(config.value);
    if (!token.ok) return { answered: false, known: false };
    const rows = await fetchHandoffSheetRows(config.value, token.value);
    if (!rows.ok) return { answered: false, known: false };
    // ANY row for this post, at ANY slot — the same predicate
    // `appendScheduledPostRow`'s ALREADY_PUBLISHED guard uses. A post that was
    // rescheduled has rows at more than one key and staff may have answered the
    // one it is leaving; keying on the CURRENT slot would miss precisely that.
    const spoken = rows.value.find(
      (row) => row.postId === postId && row.postLink.length > 0,
    );
    return spoken
      ? { answered: true, postLink: spoken.postLink }
      : { answered: false, known: true };
  } catch (err) {
    console.error(
      `[posts] could not read the staff Sheet to see whether ${postId} was ` +
        `already posted; preserving the post until a retry:`,
      err,
    );
    return { answered: false, known: false };
  }
}

/**
 * The 409 for a post the partner ALREADY posted (boosted-rail-10).
 *
 * ⛔ NO REFUND, AND THE COPY SAYS SO. Every caller returns this BEFORE its
 * write, so `reconcilePremiumPostCharge` is never reached: the post went out, it
 * stays paid for. Saying that out loud is the point — a silent 409 next to a
 * charge the creator can see is what generates the support message.
 */
function staffPublishStateUnknownResponse(): NextResponse {
  return NextResponse.json(
    {
      error: "We could not confirm whether our partner has posted this video. Please try again shortly. Your post and credits have not changed.",
      reason: "boosted-publish-state-unknown",
    },
    { status: 503, headers: { "Retry-After": "60" } },
  );
}

function staffAlreadyPostedResponse(args: {
  postLink: string;
  /** What the creator was trying to do, as a verb phrase. */
  attempted: string;
}): NextResponse {
  return NextResponse.json(
    {
      error:
        `Our partner has already posted this for you, so it can no longer be ` +
        `${args.attempted}. It is live on your account: ${args.postLink}. The ` +
        `credits it cost stay spent, because the post went out.`,
      reason: "boosted-already-posted",
      postLink: args.postLink,
    },
    { status: 409 },
  );
}

/**
 * ═══ THE OTHER HALF OF THE KILL SWITCH: THE ROW THAT STAYS, BUT LIES ═══════
 *
 * `retractStaffSheetRow` above covers a post that LEAVES the schedule. This
 * covers the post that STAYS on it and changes underneath the row — a new
 * caption, a swapped cut, a different set of accounts. Nothing on that path
 * reached the Sheet, because the ONLY gate that does is `canEnqueue`, and
 * `canEnqueue` is a publish-QUEUE gate: it needs an `effectiveScheduledAt`,
 * which a content-only PATCH never sets. So staff kept an instruction naming
 * the old caption and the old cut.
 *
 * ⚠️ AND A RE-HANDOFF DOES NOT FIX IT EITHER, WHICH IS THE NON-OBVIOUS HALF.
 * A retarget DOES set `effectiveScheduledAt` (the C2 re-arm, ~line 3223) and so
 * DOES reach `writeScheduledPostToHandoffSheet` — but it reaches it with the
 * post's time UNCHANGED, so `handoffSheetRowKey` is the SAME key, the writer
 * correctly answers `alreadyPresent` and appends nothing, and the
 * `platform` / `account_handle` cells keep the accounts the creator just
 * removed. Editing the row in place is the only repair for a same-slot change.
 *
 * ⛔ NOT AN ALERT, AND THAT IS A KNOWN GAP, NOT A CHOICE. The operator-facing
 * surface this deserves is a new `ALERT_CODES.SHEET_HANDOFF_CONTENT_SYNC_FAILED`
 * in `lib/alerts/registry.ts`. Reusing `SHEET_HANDOFF_RETRACTION_FAILED` was
 * rejected: its own docblock scopes it to a post that LEFT the schedule, and an
 * alert whose text contradicts its registry entry is worse than none at 3am.
 * Until that code exists the failure is logged AND returned to the caller
 * (`handoffSheetStale` on the PATCH response) — loud, never silent, but not yet
 * paged.
 */
async function syncStaffSheetRow(
  postId: string,
  handoff: string | null | undefined,
): Promise<{ ok: boolean; kind?: string; error?: string }> {
  // `== null` — an absent column means "we do not know of a handoff", and an
  // ordinary post has no Sheet row to keep honest. Same rule as the retraction.
  if (handoff == null) return { ok: true };

  let result: Awaited<ReturnType<typeof syncHandoffSheetRowContent>>;
  try {
    result = await syncHandoffSheetRowContent(postId);
  } catch (err) {
    result = {
      ok: false,
      kind: "DB_UNAVAILABLE",
      error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
    };
  }
  if (result.ok) return { ok: true };

  console.error(
    `[posts] FAILED to bring the staff-Sheet row up to date for ${postId} ` +
      `(${result.kind}): ${result.error} — the row still shows the OLD video, ` +
      `caption or accounts and staff may post from it. Fix it by hand: find the ` +
      `row by Post ID.`,
  );
  return { ok: false, kind: result.kind, error: result.error };
}

/**
 * ═══ THE BOOSTED CHANGE FREEZE, AS A REFUSAL A CREATOR LEARNS THE RULE FROM ══
 *
 * `boostedChangeFrozenFrom` (lib/scheduling/destination.ts) decides WHETHER;
 * this decides what the creator reads. Written once because four routes refuse
 * for the same reason and the wording is the product here — a bare "not allowed"
 * teaches nothing and generates a support message.
 *
 * ⛔ SERVER-AUTHORITATIVE. The planner may grey these controls out, but this is
 * the check that counts: a stale tab, a retried request, or anything talking to
 * the API directly meets the same wall.
 *
 * Times are rendered in `HANDOFF_SHEET_TIMEZONE` via `utcToEtCells` — the same
 * wall clock the staff Sheet shows — so the creator and the person holding the
 * phone are reading one number. (The freeze WINDOW itself is instant arithmetic;
 * see that function's docblock for why that is what makes it DST-correct.)
 */
function boostedFreezeResponse(args: {
  frozenFrom: Date;
  scheduledAt: Date;
  reason: string;
  /** What the creator was trying to do, as a verb phrase. */
  attempted: string;
}): NextResponse {
  const from = utcToEtCells(args.frozenFrom);
  const live = utcToEtCells(args.scheduledAt);
  const hours = Math.round(BOOSTED_CHANGE_FREEZE_MS / 3_600_000);
  return NextResponse.json(
    {
      error:
        `Boosted posts are published by hand by our partner team, so they lock ` +
        `${hours} hours before go-live — by now someone may already have this ` +
        `video open on the device it posts from. This one locked at ` +
        `${from.postTimeEt} ET on ${from.postDate} and goes live at ` +
        `${live.postTimeEt} ET on ${live.postDate}, so it can no longer be ` +
        `${args.attempted}. Changes made this close either never reach the ` +
        `person posting it or reach them mid-post.`,
      reason: args.reason,
      frozenFrom: args.frozenFrom.toISOString(),
      scheduledAt: args.scheduledAt.toISOString(),
      // So the UI can describe the window without hardcoding "3 hours".
      freezeWindowMs: BOOSTED_CHANGE_FREEZE_MS,
    },
    { status: 409 },
  );
}

function concurrentPublishConflictResponse(): NextResponse {
  return NextResponse.json(
    {
      error:
        "This post changed while you were editing it. It may have just published. Refresh and try again.",
      reason: "stale-write",
    },
    { status: 409 },
  );
}

/**
 * ⛳ THE PROMOTION CHARGE'S COMPENSATION SLOT — the seam that makes "charged,
 * then thrown out of the handler" unrepresentable (2026-08-13).
 *
 * ═══ THE HOLE ══════════════════════════════════════════════════════════════
 * The promotion charge (~700 lines below `patchHandler`'s top) commits in its
 * OWN transaction — no `tx` is threaded there, by design, because it must fall
 * BEFORE every write so a 402 leaves the row exactly as unpublishable as it was
 * (read the PLACEMENT note on that block). The handoff marker lands ~1,900
 * lines later, at the `jobCas`. Between the two the handler can leave by
 * SEVENTEEN handler-level error returns — the brand-release 403, three
 * managed-snap conflicts, the parent CAS 409 and its 404, three TikTok
 * compliance 400s, the retarget transaction's 409 and 404, the settings-only
 * 400, the re-hold 409 and 404, and the release-from-hold 402/404/409 — plus
 * anything that throws. Every one of them answered an error to a creator
 * whose credits had already moved, on a post that reached NEITHER rail, and
 * nothing on the path gave them back: `refundUnplaceableScheduledPost` fires at the ENQUEUE seam,
 * which none of those returns reach.
 *
 * ═══ WHY A RECEIPT AND NOT N HAND-PLACED REFUND CALLS ══════════════════════
 * A refund next to each `return` is correct exactly until someone adds the
 * eighteenth return, and this handler has grown seventeen of them. The receipt
 * is armed ONCE, at the charge, and settled ONCE, at the export — so every exit that
 * exists today, and every exit added later, is covered by construction. The
 * only way to escape it is to return from outside `patchHandler`.
 *
 * ⛔ MOVING THE CHARGE DOWN TO COMMIT WITH THE MARKER WAS CONSIDERED AND IS
 * WRONG HERE. It is the stronger fix in general (it is what `lib/messaging`'s
 * approval path and the release-from-hold block below both do), but both of
 * those resolve their rail and mint their marker within a few lines. Here the
 * two are separated by the entire write half of the handler — the parent CAS,
 * the target swap, the re-hold, the release — so a transaction spanning them
 * would hold the row's write lock across `postQueue.add`, `cancelPostReminderJob`
 * and `writeScheduledPostToHandoffSheet`: a BullMQ round-trip and a Google
 * Sheets API call, inside a Postgres transaction. That trades an overcharge for
 * a lock-holding provider call, which is the failure mode this file already
 * documents as "no queue side effect precedes a successful compare-and-set".
 * It also re-opens the hole the PLACEMENT note names: a charge that late leaves a
 * REFUSED post already carrying its new video and targets, which
 * `recoverOverdueScheduledPosts` would then publish for free.
 *
 * ═══ WHAT IS AND IS NOT COMPENSATED ════════════════════════════════════════
 * Settlement is attempted on EVERY exit — a `res.ok` 200 no longer buys a
 * free pass. `canEnqueue` (the block that actually places the row on a rail,
 * ~1,900 lines below) gates on SEVEN conditions, and `!res.ok` only ever
 * covered the paths where one of them made the handler THROW or 4xx.
 * Nothing previously covered a request that satisfied every OTHER guard,
 * returned 200, and still failed one of `canEnqueue`'s conditions — a
 * `gainsVideo` PATCH with `effectiveScheduledAt` left `undefined` was exactly
 * that shape (fixed narrowly below; this receipt is the general form so the
 * next unnamed condition doesn't reopen the same hole).
 *
 * Settlement is always SAFE to attempt, because `refundUnplaceableScheduledPost`
 * re-derives "did it actually land" from the committed row (`publishHandoff`),
 * never from the response — so calling it on a row that DID reach the Sheet is
 * a verified no-op. The one thing it CANNOT know on its own is that a
 * railless, charged, 200-returning row was left that way ON PURPOSE:
 *
 *   · `isExistingTutorialPost` — never reaches this receipt at all
 *     (`promotesToPublishable` excludes tutorial rows from the charge
 *     outright), listed here only so the guard is a complete mirror of
 *     `canEnqueue`'s own exclusions.
 *     ⚠️ THE WORD "EXISTING" IS THE WHOLE OF IT (2026-08-13 — MONEY). This
 *     claim is true ONLY of a row that was ALREADY a tutorial row when the
 *     request arrived, because that is the value `promotesToPublishable`
 *     reads. It was written here as plain "isTutorialPost", and the guard was
 *     built from `updated.description` to match — the POST-write value. So a
 *     PATCH that promoted a targetless draft AND set
 *     `description: "[Tutorial] …"` in one body was charged (the pre-write
 *     description is ordinary, so `promotesToPublishable` held), then had its
 *     settlement suppressed (the post-write description is a tutorial one, so
 *     the receipt exempted it), and reached no rail. Credits gone, nothing
 *     delivered, nothing refunded — and `recoverOverdueScheduledPosts` has no
 *     tutorial exclusion, so the row was eventually republished on the FREE
 *     rail: paid premium, got free. An exception listed here may ONLY be
 *     derived from the same value the charge gate used.
 *   · `reHoldForApproval` — reaches this receipt with NOTHING TO SETTLE
 *     (2026-08-13). The promotion intent now passes
 *     `willPublish: !reHoldForApproval`, so a held finalize resolves to
 *     `PUBLISH_QUEUE` and `recordScheduledPostPublishable` returns at its
 *     first line without charging; the receipt is never armed. It pays later,
 *     at `handleApprovalDecision`, against the rail that is real THEN. Kept in
 *     this list as defence-in-depth: if some future path ever does charge and
 *     then hold, refunding here would make that later call see "unpaid" and
 *     either re-bill or hand out a premium rail nothing currently bills.
 *   · `releaseFromHold` — has its OWN charge + placement, resolved and
 *     committed together under the row's `FOR UPDATE` lock a few hundred
 *     lines below (see that block). By the time this handler returns, that
 *     block has already either placed the row or left it in a state a NAMED
 *     mechanism owns (`recoverPendingSheetHandoffs` for a pending Sheet
 *     write, the re-hold rollback, or the overdue sweep for a dropped queue
 *     job). Settling again here would double-refund a charge that block
 *     already accounted for.
 *
 * `receipt.legitimatelyDeferred` is set ONCE, after all three are known
 * (`patchHandler` computes them in order: `isExistingTutorialPost` — before the
 * body is even parsed — then `reHoldForApproval`, hoisted above the charge so
 * the charge can see it, then `releaseFromHold`), and is consulted ONLY on the
 * `res.ok` branch — a non-2xx or a throw still settles unconditionally,
 * matching the pre-existing behaviour exactly (a deferred charge that then
 * hits an unrelated later error is not this invariant's concern; the row's
 * `publishHandoff` gate is what keeps that safe too).
 *
 * And the charge must be THIS REQUEST'S: `recordScheduledPostPublishable`
 * reports `{ charged }`, so an "already paid" no-op never arms the receipt.
 * Without that, settling here would refund a debit some earlier, still-live
 * delivery is carrying.
 */
type PromotionChargeReceipt = {
  refundIfUnplaced?: () => Promise<void>;
  // ⛳ See the docblock above. Defaults to falsy (undefined), which is the
  // FAIL-SAFE direction: an exit this file's author never anticipated still
  // gets settlement attempted, and `refundUnplaceableScheduledPost`'s own row
  // read is what keeps that a no-op when the row actually did land.
  legitimatelyDeferred?: boolean;
  /** D1: a never-sent Boosted post handed back to Ripple for this save; the
   * wrapper re-reserves it for the pending sweep if the save did not. */
  swelloHandedBackPostId?: string;
};

async function settlePromotionCharge(
  receipt: PromotionChargeReceipt,
): Promise<void> {
  // `refundUnplaceableScheduledPost` NEVER THROWS — it swallows its own failure
  // and files a CRITICAL `SystemAlert` instead, precisely so a lost refund can
  // never replace the error a human is trying to debug. Nothing to guard here.
  await receipt.refundIfUnplaced?.();
}

function postTransportConflictResponse(): NextResponse {
  return NextResponse.json({ error: new PostTransportOwnedError().message, code: POST_TRANSPORT_OWNED_CODE }, { status: 409 });
}

/** Creator copy: a remote edit not confirmed yet (sent and not shown back,
 * uncertain, or stopped part-way), and a schedule whose outcome is unknown.
 * Never "Swello" to a creator. */
const EDIT_UNCONFIRMED_COPY = "The posting partner has not confirmed your change yet. Check the post again in a few minutes before changing it again.";
const SCHEDULE_UNCONFIRMED_COPY = "Your change was saved, but its schedule with the posting partner is not confirmed yet. This post will not be sent through another publisher.";

/** B11: Swello answered 409 needs_confirmation. The creator must confirm, and
 * the other accounts were not sent behind the warning, so never "sent".
 * ⚠️ Inline until integration swaps in confirmationRequiredWarning(results)
 * (lib/swello/confirmation-warning-codes.ts, commit 723971b4c). */
function confirmationRequiredCopy(operations: ReadonlyArray<{ result: { status: string } }>): string | null {
  if (!operations.some((op) => op.result.status === "CONFIRMATION_REQUIRED")) return null;
  const accepted = operations.some((op) => op.result.status === "RECEIPT_PENDING");
  return `The posting partner asked you to confirm this post first. Open the post in Ripple to review it and confirm, or pick a new time.${accepted ? "" : " Nothing posts until you confirm."}`;
}

const APPROVAL_CAMPAIGN_SELECT = { id: true, brandId: true, requireApproval: true, approvalMode: true, brand: { select: { orgType: true } } } as const;

/** B8: the toggle's answer, the fresh row plus the boosted outcome. */
async function swelloToggleResponse(id: string, outcome: { swello?: string; scheduleWarning?: string } = {}): Promise<NextResponse> {
  const row = await prisma.scheduledPost.findUnique({ where: { id } });
  if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const approval = row.status === "PENDING_APPROVAL" ? await heldApprovalSaveFields(id).catch(() => ({})) : {};
  return NextResponse.json({ ...row, ...REVIEW_LINK_RAW_COLUMNS, held: row.status === "PENDING_APPROVAL", ...approval, ...outcome });
}

/**
 * Spec §2.8 (owner, 2026-10-16): "'Require Approval' is not tied to Swello at
 * all." The toggle on a Boosted post owned by Swello (selected or scheduled
 * there) is a Ripple setting and never answers the transport-owned 409:
 *   OFF on a held post        releases it exactly like Approve
 *                             (handleApprovalDecision sends nothing new to a
 *                             post at Swello, and refuses after the approval
 *                             deadline), unless a brand still gates it;
 *   ON  on a scheduled post   holds it (PENDING_APPROVAL, targets too) WITHOUT
 *                             touching Swello, unless the approval deadline
 *                             has passed: then an honest refusal;
 *   anything else             saves the flag only.
 */
async function toggleSwelloPostApproval(post: ScheduledPost, next: boolean, userId: string): Promise<NextResponse> {
  const id = post.id;
  // The same editable statuses the legacy path guards: a published, publishing
  // or cancelled post has no approval left to change.
  if (!["SCHEDULED", "FAILED", "PENDING_APPROVAL", "REJECTED"].includes(post.status)) {
    return NextResponse.json({ error: post.status === "PUBLISHING" ? "This post is currently being published and cannot be edited" : "Only scheduled, pending, failed, or rejected posts can be edited" }, { status: 409 });
  }
  if (next === (post.creatorRequireApproval === true)) return swelloToggleResponse(id);
  const campaign = post.campaignId ? await prisma.campaign.findUnique({ where: { id: post.campaignId }, select: APPROVAL_CAMPAIGN_SELECT }) : null;
  let outcome: { swello?: string; scheduleWarning?: string } = {};
  if (!next) {
    // Same lock as the legacy path: a decided post keeps its approval.
    const locked = approvalToggleOffLockReason(post);
    if (locked) return NextResponse.json({ error: locked }, { status: 409 });
    if (post.status === "PENDING_APPROVAL" && !postNeedsApproval(campaign, { creatorRequireApproval: false })) {
      const actor = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
      const released = await handleApprovalDecision(id, null, "APPROVED", userId, actor?.name ?? "Creator");
      if (!released.success) {
        return NextResponse.json(
          { error: released.error, ...(released.code ? { code: released.code } : {}), ...(released.earliestAt ? { earliestAt: released.earliestAt } : {}) },
          { status: released.code === "BOOSTED_MIN_LEAD_TIME" ? 400 : 409 },
        );
      }
      outcome = { ...(released.swello ? { swello: released.swello } : {}), ...(released.scheduleWarning ? { scheduleWarning: released.scheduleWarning } : {}) };
    }
  } else if (post.status === "SCHEDULED" && postNeedsApproval(campaign, { creatorRequireApproval: true })) {
    const held = await prisma.$transaction(async (tx) => {
      // This file's lock order: User → Campaign → ScheduledPost.
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${post.userId} FOR UPDATE`;
      if (post.campaignId) await tx.$queryRaw`SELECT "id" FROM "Campaign" WHERE "id" = ${post.campaignId} FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "ScheduledPost" WHERE "id" = ${id} FOR UPDATE`;
      const fresh = await tx.scheduledPost.findUnique({ where: { id }, select: { status: true, publishTransport: true, scheduledAt: true } });
      if (!fresh || fresh.status !== "SCHEDULED" || fresh.publishTransport !== post.publishTransport) return "stale" as const;
      const ops = await tx.swelloOperation.findMany({ where: { scheduledPostId: id }, select: APPROVAL_DEADLINE_OP_SELECT, orderBy: { id: "asc" } });
      if (isApprovalTooLate(fresh, ops)) return "tooLate" as const;
      // A held Boosted post needs 4 hours (lead-time.ts heldBoostedLeadRefusal).
      const tooSoon = heldBoostedLeadRefusal(fresh.scheduledAt.getTime(), Date.now());
      if (tooSoon) return tooSoon;
      await tx.scheduledPost.updateMany({ where: { id, status: "SCHEDULED", publishTransport: post.publishTransport }, data: { status: "PENDING_APPROVAL", creatorRequireApproval: true } });
      await tx.postTarget.updateMany({ where: { scheduledPostId: id, status: "SCHEDULED", providerPostId: null, publishedAt: null }, data: { status: "PENDING_APPROVAL" } });
      return "held" as const;
    });
    if (held === "tooLate") {
      return NextResponse.json({
        error: "This post goes out too soon to hold it for approval now: the posting partner needs approval at least 3 hours before it posts. It stays scheduled.",
        code: BOOSTED_APPROVAL_TOO_LATE,
      }, { status: 409 });
    }
    if (held === "stale") return NextResponse.json({ error: swelloRefusalCopy("STATE_CHANGED"), code: "STATE_CHANGED" }, { status: 409 });
    if (held !== "held") return NextResponse.json(held, { status: 400 });
    publishPostEvent(id, { status: "PENDING_APPROVAL" });
  }
  await prisma.scheduledPost.updateMany({ where: { id, userId: post.userId }, data: { creatorRequireApproval: next } });
  await applyApprovalToggleToReviewLinkSafe(id, next);
  return swelloToggleResponse(id, outcome);
}

/**
 * A new time on a post whose Swello group is dead (refused, or cancelled) is
 * sent again as a new revision, and that re-open keeps a HELD post held
 * (lib/swello/remote-edit.ts). So a FAILED or CANCELLED post that still needs
 * approval is held FIRST. Returns the status it was held from, else null.
 */
async function holdDeadSwelloGroupForApproval(post: ScheduledPost): Promise<ScheduledPost["status"] | null> {
  const ops = await prisma.swelloOperation.findMany({ where: { scheduledPostId: post.id }, select: APPROVAL_DEADLINE_OP_SELECT, orderBy: { id: "asc" } });
  const { group } = currentSwelloScheduleGroup(ops);
  if (!group.length || !group.every((op) => isDeadSwelloSchedule(op, ops))) return null;
  const campaign = post.campaignId ? await prisma.campaign.findUnique({ where: { id: post.campaignId }, select: APPROVAL_CAMPAIGN_SELECT }) : null;
  if (!postNeedsApproval(campaign, { creatorRequireApproval: post.creatorRequireApproval })) return null;
  const held = await prisma.scheduledPost.updateMany({ where: { id: post.id, status: post.status, publishTransport: "SWELLO" }, data: { status: "PENDING_APPROVAL" } });
  return held.count === 1 ? post.status : null;
}

/** D1: where a never-sent Boosted post (SWELLO_PENDING, no SwelloOperation)
 * stays editable, the same statuses as the never-sent reschedule (B5). */
const SWELLO_HAND_BACK_STATUSES: PostStatus[] = ["SCHEDULED", "PENDING_APPROVAL", "FAILED"];

/** Hand a never-sent Boosted post back to Ripple for one save: SWELLO_PENDING
 * -> null under this file's lock order (User → Campaign → ScheduledPost), only
 * while no SwelloOperation exists. Swello authorization takes the same post
 * lock before it writes operations, and the pending sweep only picks
 * SWELLO_PENDING rows, so nothing can send it while this save holds it. */
async function handBackNeverSentSwelloPost(post: ScheduledPost): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${post.userId} FOR UPDATE`;
    if (post.campaignId) await tx.$queryRaw`SELECT "id" FROM "Campaign" WHERE "id" = ${post.campaignId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "ScheduledPost" WHERE "id" = ${post.id} FOR UPDATE`;
    const handed = await tx.scheduledPost.updateMany({
      where: { id: post.id, status: post.status, publishTransport: SWELLO_PENDING_TRANSPORT, publishJobId: null, publishHandoff: null, swelloOperations: { none: {} } },
      data: { publishTransport: null },
    });
    return handed.count === 1;
  });
}

/** The other half: a handed-back Boosted post the save did not select again
 * (a refusal, or an edit with no sending step) is reserved for the pending
 * sweep once more, so it never sits unowned. A no-op once it is selected. */
async function restoreHandedBackSwelloPost(id: string): Promise<void> {
  await prisma.scheduledPost.updateMany({
    where: { id, publishTransport: null, premiumRail: true, publishJobId: null, publishHandoff: null, status: { in: SWELLO_HAND_BACK_STATUSES }, swelloOperations: { none: {} } },
    data: { publishTransport: SWELLO_PENDING_TRANSPORT },
  }).catch(() => undefined);
}

/** A HAND_OFF lost to a job that committed while it waited for the row lock. */
class HandOffJobTakenError extends Error {}
const MISSING_HAND_OFF_REFERENCE = "Add a reference video before sending clips to an editor.";

/**
 * ⚠️ THE HAND_OFF CAS ALONE CANNOT SEE A POOL SEND THAT COMMITS UNDER IT.
 * `handOffJobWhere` compiles to ONE UPDATE with scalar clock terms plus
 * `NOT EXISTS (… "EditRequest" …)`. If a pool intake (which holds this row
 * FOR UPDATE, lib/editor/requests.ts) commits while the UPDATE waits on that
 * lock, READ COMMITTED's EvalPlanQual recheck re-reads the ROW but runs the
 * subquery on the statement's OLD snapshot: the new request is invisible and
 * both sends win (a paid pool job AND a named hand-off).
 *
 * So: take the row lock, then re-read the job with a FRESH statement (a new
 * snapshot, which sees the committed request), and refuse through the same
 * `planFootageTransition` rules the pre-read used. Call it right before the
 * guarded write, after any User/Campaign locks the transaction takes, to keep
 * this file's lock order (User → Campaign → ScheduledPost).
 */
async function recheckHandOffUnderLock(tx: Prisma.TransactionClient, id: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "ScheduledPost" WHERE "id" = ${id} FOR UPDATE`;
  const job = await tx.scheduledPost.findUnique({
    where: { id },
    select: {
      editorState: true,
      editClaimDueAt: true,
      editDeliveryDueAt: true,
      videoId: true,
      editedVideoId: true,
      referenceVideoId: true,
      plannedEditRequests: { select: EDIT_HOLD_REQUEST_SELECT },
      batchEditRequest: { select: EDIT_HOLD_REQUEST_SELECT },
    },
  });
  // A vanished row is reported by the guarded write's zero count.
  if (!job) return;
  if (!job.referenceVideoId?.trim()) throw new HandOffJobTakenError(MISSING_HAND_OFF_REFERENCE);
  const plan = planFootageTransition({ ...job, creativePhase: "", hasVideo: true }, "HAND_OFF");
  if (!plan.ok) throw new HandOffJobTakenError(plan.message);
}

async function legacyPostMutationConflict(id: string): Promise<NextResponse> {
  const owner = await prisma.scheduledPost.findUnique({ where: { id }, select: { publishTransport: true } });
  if (owner && owner.publishTransport !== null) throw new PostTransportOwnedError();
  return concurrentPublishConflictResponse();
}

async function patchHandler(
  req: NextRequest,
  { params }: Params,
  // Optional so the handler stays directly callable; the export always supplies
  // one. An un-armed receipt settles to a no-op.
  receipt: PromotionChargeReceipt = {},
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // ⛔ NOT WHILE LOGGED IN AS SOMEBODY ELSE (admin "Log in as").
  //
  // THIS DOOR SPENDS. It is the PROMOTION SEAM: a free `BATCH_PLAN` or
  // `CREATOR_DRAFT` row's deferred `PREMIUM_POST` debit falls due HERE, via
  // `recordScheduledPostPublishable`, the first time the creator actually
  // schedules it. Guarding `POST /api/posts` alone would leave the whole
  // charge reachable under act-as by the two-step "stage it free, then promote
  // it" — the free staging doors stay open on purpose (see the note on POST in
  // app/api/posts/route.ts), so this is the door that has to hold the line.
  //
  // ⚠️ THE WHOLE VERB, not the promoting branch only. A per-branch guard would
  // have to enumerate every field combination that can reach the seam through
  // ~4,000 lines of handler, and the next field added would silently bypass
  // it. A caption fix under act-as is a real cost of the coarse wall and it is
  // accepted: the recovery is the creator pressing their own button, exactly
  // as it is for the batch-plan confirm door.
  const impersonating = await guardAdminImpersonation();
  if (impersonating) return impersonating;

  const { id } = await params;
  const post = await prisma.scheduledPost.findFirst({
    where: { id, userId: userId! },
    // ⛳ THE ONE RELATION THIS HANDLER'S PUBLISH DECISION NEEDS (reason 3 of the
    // editor hold, editing-assignment-14). `canEnqueue` ~3,300 lines below has
    // to know whether a paid Ripple-pool edit is still out, and the row it
    // judges (`updated`) is a bare `ScheduledPost` with no relations — so the
    // answer has to come from a read that carries one. It comes from HERE, the
    // read the handler already makes on every PATCH, rather than from a fresh
    // query at the decision point: an `include` is part of this same call, it
    // is the indexed `EditRequest.scheduledPostId` lookup bounded to one row,
    // and — the reason that matters — it CANNOT introduce a new way for
    // `PATCH /api/posts/[id]` to fail. A query issued at the decision point
    // can, and did.
    include: {
      plannedEditRequests: { select: EDIT_HOLD_REQUEST_SELECT },
      batchEditRequest: { select: EDIT_HOLD_REQUEST_SELECT },
    },
  });
  if (!post) return NextResponse.json({ error: "Not found" }, { status: 404 });

  /**
   * ⛳ THE ROUTING DECISION FOR THIS REQUEST — RESOLVED AT MOST ONCE, THEN REUSED.
   *
   * ═══ THE RACE THIS CLOSES, AND WHY IT LIVES IN *THIS* HANDLER ═════════════
   * `patchHandler` is where a BATCH-PLANNED row's DEFERRED charge falls due.
   * `POST /api/posts/batch-plan` mints targetless, unenqueued, FREE rows; the
   * per-platform `PREMIUM_POST` debit happens later, here, when the creator
   * actually schedules one — and it rides the same promotion seam every other
   * path does. So this handler contains all three reads of the same mutable
   * state, ~1,400 lines apart in ONE request:
   *
   *   · `recordScheduledPostPublishable` (the promotion charge) — reloaded it;
   *   · `resolvePublishDestination` at the RESCHEDULE mint — reloaded it;
   *   · `resolvePublishDestination` at the RELEASE-FROM-HOLD mint — again.
   *
   * With stable inputs all three agree, which is why this was never a visible
   * downgrade. A plan or trial transition landing inside that window is what
   * splits them, and every split is a money bug: a debit with no partner
   * delivery and no refund, or a partner delivery with no debit.
   *
   * ═══ LAZY ON PURPOSE — IT MUST NOT TAX EVERY PATCH ════════════════════════
   * Most PATCHes are a caption edit or a sort-order drag and reach NONE of the
   * three consumers. Resolving eagerly would add a `User` read to every one of
   * them. Memoised, this is strictly cheaper than what it replaces: zero
   * queries when nothing needs a plan, one when anything does — where the old
   * code did one read PER CONSUMER and let them disagree.
   *
   * `null` means "no User row" and is the SAME sentinel both consumers already
   * use (`intent.plan ?? loadEffectivePlan(…)`), so it falls back to their own
   * fail-CLOSED database read rather than silently skipping a charge.
   *
   * ⚠️ `post.userId`, NOT the session user: the credit belongs to whoever owns
   * the row. They are the same here (the `findFirst` above matches on
   * `userId`), and naming the row owner keeps it true if that ever changes.
   */
  // ⛳ THE MEMO HOLDS THE ROW, NOT JUST THE TIER (2026-08-31). The promotion
  // trial gate below needs `trialEndsAt` / `trialDecisionMade` /
  // `stripeSubscriptionId`, which `EFFECTIVE_PLAN_SELECT` already carries and
  // `effectivePlan` then collapses away. Memoising the row instead of the tier
  // keeps this ONE query for both readers rather than adding a second `User`
  // read on the promotion path.
  let memoisedOwner: (EffectivePlanUser & { adminRole?: string | null }) | null | undefined;
  const requestOwner = async (): Promise<(EffectivePlanUser & { adminRole?: string | null }) | null> => {
    if (memoisedOwner === undefined) {
      // `?? null` so a mock (or a deleted row) that answers `undefined` still
      // STICKS in the memo — `undefined` is this memo's "not yet read" sentinel
      // and would otherwise re-query on every reader.
      memoisedOwner =
        (await prisma.user.findUnique({
          where: { id: post.userId },
          select: { ...EFFECTIVE_PLAN_SELECT, adminRole: true },
        })) ?? null;
    }
    return memoisedOwner;
  };
  const requestEffectivePlan = async (): Promise<PlanTier | null> => {
    const owner = await requestOwner();
    // Full admins exercise the ordinary MAX credit/Boosted path. Keep this
    // expression local to the route because its long-lived test harnesses mock
    // `effectivePlan`; the shared helper implements this exact role override.
    return owner
      ? owner.adminRole === "ADMIN"
        ? "MAX"
        : effectivePlan(owner)
      : null;
  };

  // Tutorial posts (description starts with "[Tutorial] ") are demo-only and
  // must never be converted into real schedulable posts. Only allow phase and
  // sort-order changes (planner cosmetic tweaks) on them; block any mutation
  // that could lead to a real publish (scheduledAt, videoId, postToAccountIds,
  // status, postNow) or a quota bypass (videoId attachment on a draft).
  const isExistingTutorialPost =
    typeof post.description === "string" &&
    post.description.startsWith("[Tutorial] ");

  // Parse FIRST so we can detect a creative-phase-only edit (which is
  // allowed from any status, including PUBLISHED) before the editable-
  // statuses guard rejects it. Per codex pre-design review: the creative
  // workflow is independent of publishing, so creators must be able to
  // tag a PUBLISHED post's phase or fix the phase on a CANCELLED post
  // without first having to un-publish or un-cancel it.
  // Malformed/empty request bodies (e.g. a client that sent no body at all)
  // must 400 here, not fall through to the uncaught throw JSON.parse raises —
  // parseJsonBody throws InvalidJsonBodyError, which routeHandler
  // maps to 400 instead of falling through to the generic 500.
  const body = await parseJsonBody(req);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { description, hashtags, script, scheduledAt, videoId, editedVideoId, postToAccountIds, status: nextStatus, creativePhase, manualPostUrls, sortOrder, postNow, tiktokSettings, youtubeSettings, instagramSettings, campaignId: nextCampaignId, footageAction, handOffEditorUserId, revisionNote, creatorRequireApproval: nextCreatorRequireApproval, resubmitForReview, premiumRail: requestedPremiumRail } = parsed.data;
  const requestsExplicitSwello = Object.values(tiktokSettings ?? {}).some(usesSwelloTikTokDefaults) || Object.values(youtubeSettings ?? {}).some(usesSwelloYouTubeDefaults) || Object.values(instagramSettings ?? {}).some(usesSwelloInstagram);
  if (footageAction && requestsExplicitSwello) return NextResponse.json({ error: "Save Boosted posting settings separately from a footage workflow action." }, { status: 400 });
  if (nextCampaignId !== undefined && nextCampaignId !== post.campaignId && requestsExplicitSwello) return NextResponse.json({ error: "Save Boosted posting settings after moving this post to its campaign." }, { status: 400 });

  // ═══ BOOSTED POSTS OWNED BY SWELLO (SWELLO_PENDING / SWELLO) ═════════════
  //
  // ⛳ B8: THE BOOSTED OUTCOME OF EVERY SAVE, RESCHEDULE AND TOGGLE BELOW. A
  // response for a post owned by Swello carries, beside its own fields:
  //   held             true = waiting for approval. It is STILL scheduled with
  //                    Swello: approval only gates posting (spec §2.1).
  //   swello           the Swello outcome: RECEIPT_PENDING (Swello took it) |
  //                    PENDING_CONFIRMATION | REFUSED | BLOCKED | DISABLED |
  //                    ERROR (a submit) | AT_SWELLO (unchanged there; nothing
  //                    new sent) | RESULTS (a remote edit, see swelloEdit)
  //   scheduleWarning  the sentence to show INSTEAD of a success toast; absent
  //                    when the outcome is a plain success
  // A refusal is { error: <a sentence>, code: <machine code> }. `error` is
  // never a raw code (B12: swelloRefusalCopy).
  const swelloOwned = post.publishTransport === "SWELLO" || post.publishTransport === SWELLO_PENDING_TRANSPORT;
  const sentKeys = Object.keys(parsed.data).filter((key) => parsed.data[key as keyof typeof parsed.data] !== undefined);
  // D1: true once a never-sent Boosted post was handed back for this save.
  let swelloHandedBack = false;

  // ⛳ THE PLAN MUST STILL COVER BOOSTED POSTING ON THE DEAL (owner, 2026-10-19:
  // *"u cant post more vids unless u switch it back to normal campaign"*).
  // Refused UP FRONT, before any write, for every save that moves a Boosted
  // post toward going out: a new time, Post Now, a rail switch to Boosted, new
  // accounts, a deal move, a status release or a resubmit. Caption-only edits,
  // deletes and cancels are untouched (cancel has no plan gate, on purpose), and
  // posts the posting partner already holds keep going out at their time.
  const boostedAfterSave = (requestedPremiumRail ?? post.premiumRail) === true;
  const movesBoostedPost =
    boostedAfterSave &&
    !["PUBLISHED", "PARTIALLY_PUBLISHED", "PUBLISHING"].includes(post.status) &&
    (scheduledAt !== undefined ||
      postNow === true ||
      requestedPremiumRail === true ||
      postToAccountIds !== undefined ||
      resubmitForReview === true ||
      (nextCampaignId != null && nextCampaignId !== post.campaignId) ||
      (nextStatus !== undefined && nextStatus !== post.status && ["SCHEDULED", "PENDING_APPROVAL"].includes(nextStatus)));
  const boostedDealId = nextCampaignId ?? post.campaignId;
  if (movesBoostedPost && boostedDealId) {
    const coverage = await loadBoostedDealCoverage(boostedDealId);
    if (!coverage.covered) {
      return NextResponse.json(boostedDealUncoveredBody(boostedDealId, coverage.reason), { status: 403 });
    }
  }

  // ⛳ SPEC §2.8 / B5 (owner, 2026-10-16: *"When I hit 'Require Approval,' it
  // gives me this toast notification error for some reason, but 'Require
  // Approval' is not tied to Swello at all."*). The toggle is a Ripple setting
  // and never answers the transport-owned 409.
  if (swelloOwned && nextCreatorRequireApproval !== undefined && sentKeys.every((key) => key === "creatorRequireApproval")) {
    return toggleSwelloPostApproval(post, nextCreatorRequireApproval, userId!);
  }

  // B5: a Boosted post that never reached Swello (SWELLO_PENDING, zero
  // operations): FAILED, still SCHEDULED, or held. "Reschedule" runs its own
  // checks and CAS without ever clearing SWELLO_PENDING, and schedules it with
  // Swello now; a held post stays held (see the helper).
  if (
    post.publishTransport === SWELLO_PENDING_TRANSPORT &&
    ["FAILED", "SCHEDULED", "PENDING_APPROVAL"].includes(post.status) &&
    scheduledAt &&
    sentKeys.every((key) => key === "scheduledAt")
  ) {
    const outcome = await rescheduleNeverSentPending({ scheduledPostId: id, userId: userId!, scheduledAt: new Date(scheduledAt) });
    if (outcome.status === "REFUSED") return NextResponse.json(outcome.body, { status: outcome.httpStatus });
    // Swello saw it since the read: say so plainly, never "managed by its provider".
    if (outcome.status === "NOT_ELIGIBLE") return NextResponse.json({ error: swelloRefusalCopy("STATE_CHANGED"), code: "STATE_CHANGED" }, { status: 409 });
    const held = outcome.held;
    publishPostEvent(id, { status: held ? "PENDING_APPROVAL" : "SCHEDULED" });
    const submit = outcome.submit;
    // A held save past its approval cutoff says so (approvalTooLate).
    const approval = held ? await heldApprovalSaveFields(id).catch(() => ({})) : {};
    if (submit.status === "RECEIPT_PENDING") return NextResponse.json({ success: true, rescheduled: true, held, ...approval, swello: submit.status });
    // Say what happened: the time is saved either way.
    if (submit.status === "REFUSED") return NextResponse.json({ error: submit.message, code: "SWELLO_REFUSED", held, swello: submit.status }, { status: 409 });
    if (submit.status === "DISABLED") return NextResponse.json({ error: "Your new time is saved, but sending to the posting partner is switched off right now.", code: "SWELLO_DISABLED", held, swello: submit.status }, { status: 503 });
    // B7: a BLOCKED reason in its own words; only a real retry says "tries again".
    // B11: a 409 needs_confirmation sent nothing for the other accounts: the
    // creator must confirm, so never say it was sent.
    const confirmFirst = submit.status === "PENDING_CONFIRMATION" ? confirmationRequiredCopy(submit.operations) : null;
    const scheduleWarning = confirmFirst
      ? `Your new time is saved. ${confirmFirst}`
      : submit.status === "PENDING_CONFIRMATION"
      ? "Sent to the posting partner. Waiting for them to confirm."
      : submit.status === "BLOCKED"
      ? `Your new time is saved, but it was not sent to the posting partner yet. ${swelloRefusalCopy(submit.reason)}`
      : "Your new time is saved, but it was not sent to the posting partner yet. Ripple tries again in a few minutes.";
    return NextResponse.json({ success: true, rescheduled: true, held, ...approval, swello: submit.status, scheduleWarning }, { status: 202 });
  }

  // Stored ownership, never the rollout flag, decides whether legacy mutation
  // code may run. Harmless board edits have no release/enqueue fallthrough.
  if (post.publishTransport !== null) {
    if (post.publishTransport === "SWELLO" && isSwelloRemoteEdit(parsed.data)) {
      // A denied post is never sent again by a new time: a reviewer saw THIS
      // cut and said no, and Swello posts cannot change their video here.
      if (scheduledAt && post.status === "REJECTED") {
        return NextResponse.json({ error: "This post was denied, so it cannot be scheduled again. Put a new cut in a new post to send it for review.", code: "POST_REJECTED" }, { status: 409 });
      }
      // A dead group (refused, or cancelled) is re-sent as a NEW revision by a
      // new time (remote-edit.ts). A post that still needs approval is held
      // FIRST, so the re-sent post stays behind its gate (spec §2.4).
      const preHeldFrom = scheduledAt && (post.status === "FAILED" || post.status === "CANCELLED") ? await holdDeadSwelloGroupForApproval(post) : null;
      // A held Boosted post needs 4 hours: refused before anything is sent or charged.
      const heldTooSoon = scheduledAt && (post.status === "PENDING_APPROVAL" || preHeldFrom !== null) ? heldBoostedLeadRefusal(new Date(scheduledAt).getTime(), Date.now()) : null;
      if (heldTooSoon) {
        if (preHeldFrom) await prisma.scheduledPost.updateMany({ where: { id, status: "PENDING_APPROVAL", publishTransport: "SWELLO" }, data: { status: preHeldFrom } });
        return NextResponse.json(heldTooSoon, { status: 400 });
      }
      try {
        const result = await editRemoteSwelloPost({ userId: userId!, scheduledPostId: id }, { ...(description !== undefined ? { description } : {}), ...(hashtags !== undefined ? { hashtags } : {}), ...(scheduledAt ? { scheduledAt } : {}) });
        const rows = result.results as Array<{ status: string; reason?: string }>;
        const accepted = rows.length > 0 && rows.every(row => row.status === "RECEIPT_CONFIRMED" || ("rescheduled" in result && row.status === "RECEIPT_PENDING"));
        const responseStatus = rows.length > 0 && rows.every(row => row.reason === "LOCKED") ? 423 : accepted ? 200 : 202;
        const refused = rows.find(row => row.status === "REFUSED" && row.reason);
        // An account Swello refused earlier stays off the post: say which.
        const off = "offAccounts" in result && result.offAccounts?.length ? swelloOffAccountsCopy(result.offAccounts) : null;
        const scheduleWarning = responseStatus === 200
          ? (off ? `${off}; the other accounts ${scheduledAt ? `moved to ${easternLabel(new Date(scheduledAt))}` : "got the change"}.` : undefined)
          : `${result.status === "DISABLED" ? swelloRefusalCopy("DISABLED")
            : refused ? swelloRefusalCopy(refused.reason)
            : EDIT_UNCONFIRMED_COPY}${off ? ` ${off}.` : ""}`;
        return NextResponse.json({
          swelloEdit: result,
          // A held post stays held, and a dead group re-sent for a post that
          // needs approval was held first (no extra read: both are known).
          held: post.status === "PENDING_APPROVAL" || preHeldFrom !== null,
          ...(post.status === "PENDING_APPROVAL" || preHeldFrom !== null ? await heldApprovalSaveFields(id).catch(() => ({})) : {}),
          swello: result.status,
          ...(scheduleWarning && responseStatus !== 423 ? { scheduleWarning } : {}),
          ...(responseStatus === 423 ? { error: swelloRefusalCopy("LOCKED"), code: "LOCKED" } : {}),
        }, { status: responseStatus });
      } catch (error) {
        if (preHeldFrom) await prisma.scheduledPost.updateMany({ where: { id, status: "PENDING_APPROVAL", publishTransport: "SWELLO" }, data: { status: preHeldFrom } });
        if (error instanceof SwelloEditRefusal) {
          // B12: one reason-to-copy map, never "Swello edit refused: <CODE>".
          // A held post at Swello is edited like a scheduled one (it stays
          // held), so TERMINAL here means it really went out, failed or ended.
          return NextResponse.json({ error: error.waitMs ? swelloWaitCopy(error.waitMs) : swelloRefusalCopy(error.reason), code: error.reason }, { status: error.reason === "LOCKED" ? 423 : 409 });
        }
        // A dead group is retired (refunded) before a new revision is sent; a
        // refusal there (credits drifted since it was charged) is a sentence, never a 500.
        if (error instanceof SwelloCancellationRefusal) return NextResponse.json({ error: swelloRefusalCopy(error.reason), code: error.reason }, { status: 409 });
        throw error;
      }
    }
    if (post.publishTransport === SWELLO_PENDING_TRANSPORT && nextStatus === "CANCELLED" && Object.keys(parsed.data).length === 1) {
      const cancelled = await cancelPendingSwelloPost({ userId: userId!, scheduledPostId: id });
      // B6/B12: each refusal in its own words, never the transport-owned 409.
      if (cancelled.status !== "CANCELLED") return NextResponse.json({ error: swelloRefusalCopy(cancelled.reason), code: cancelled.reason }, { status: cancelled.reason === "NOT_FOUND" ? 404 : 409 });
      publishPostEvent(id, { status: "CANCELLED" });
      return NextResponse.json({ success: true, cancelled: true, ...cancelled });
    }
    // B5: the caption of a post that never reached Swello (SWELLO_PENDING, no
    // operation) is still Ripple's to change: saved under the post lock while
    // no Swello operation exists, and the next submit (or the pending sweep)
    // sends the new caption. Held posts are the common case: approval no
    // longer waits to send them, so their captions must stay editable.
    if (
      post.publishTransport === SWELLO_PENDING_TRANSPORT &&
      (description !== undefined || hashtags !== undefined) &&
      sentKeys.every((key) => ["description", "hashtags", "script", "sortOrder", "creativePhase", "manualPostUrls"].includes(key))
    ) {
      if (typeof description === "string" && description.startsWith("[Tutorial] ")) {
        return NextResponse.json({ error: "Captions cannot start with \"[Tutorial] \" — that prefix is reserved for the onboarding demo." }, { status: 400 });
      }
      const saved = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${post.userId} FOR UPDATE`;
        if (post.campaignId) await tx.$queryRaw`SELECT "id" FROM "Campaign" WHERE "id" = ${post.campaignId} FOR UPDATE`;
        await tx.$queryRaw`SELECT "id" FROM "ScheduledPost" WHERE "id" = ${id} FOR UPDATE`;
        if ((await tx.swelloOperation.count({ where: { scheduledPostId: id } })) > 0) return 0;
        return (await tx.scheduledPost.updateMany({
          where: { id, userId: userId!, publishTransport: SWELLO_PENDING_TRANSPORT },
          data: {
            ...(description !== undefined ? { description } : {}),
            ...(hashtags !== undefined ? { hashtags } : {}),
            ...(script !== undefined ? { script: script ?? null } : {}),
            ...(sortOrder !== undefined ? { sortOrder } : {}),
            ...(creativePhase !== undefined ? { creativePhase } : {}),
            ...(manualPostUrls !== undefined ? { manualPostUrls: manualPostUrls as Prisma.InputJsonValue } : {}),
          },
        })).count;
      });
      if (saved !== 1) return NextResponse.json({ error: swelloRefusalCopy("OPERATIONS_EXIST"), code: "OPERATIONS_EXIST" }, { status: 409 });
      const row = await prisma.scheduledPost.findFirst({ where: { id, userId: userId! } });
      if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
      publishPostEvent(id, { status: row.status, creativePhase: row.creativePhase, sortOrder: row.sortOrder });
      return NextResponse.json({ ...row, ...REVIEW_LINK_RAW_COLUMNS, held: row.status === "PENDING_APPROVAL" });
    }
    if (!isPlannerOnlyPostMutation(parsed.data)) {
      // D1 (owner hit "This post is managed by its publishing provider" on a
      // held post's settings): SWELLO_PENDING with no SwelloOperation never
      // reached Swello, so it is still the creator's to edit (settings,
      // accounts, video, time with other fields). It is handed back to Ripple
      // for THIS save, which selects Swello again and sends it at save
      // (heldToSwello / rescheduleToSwello); the PATCH wrapper re-reserves it
      // for the pending sweep if the save did not. Live operations go through
      // the remote edit above; any other transport still refuses. A status
      // change keeps its own door (the never-sent cancel above).
      if (post.publishTransport !== SWELLO_PENDING_TRANSPORT || !SWELLO_HAND_BACK_STATUSES.includes(post.status) || nextStatus !== undefined) return postTransportConflictResponse();
      if (!(await handBackNeverSentSwelloPost(post))) return NextResponse.json({ error: swelloRefusalCopy("STATE_CHANGED"), code: "STATE_CHANGED" }, { status: 409 });
      post.publishTransport = null;
      swelloHandedBack = true;
      receipt.swelloHandedBackPostId = id;
    } else {
      const changed = await prisma.scheduledPost.updateMany({
        where: { id, userId: userId! },
        data: {
          ...(script !== undefined ? { script: script ?? null } : {}),
          ...(sortOrder !== undefined ? { sortOrder } : {}),
          ...(creativePhase !== undefined ? { creativePhase } : {}),
          ...(manualPostUrls !== undefined ? { manualPostUrls: manualPostUrls as Prisma.InputJsonValue } : {}),
        },
      });
      if (changed.count !== 1) return await legacyPostMutationConflict(id);
      const row = await prisma.scheduledPost.findFirst({ where: { id, userId: userId! } });
      if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
      publishPostEvent(id, { status: row.status, creativePhase: row.creativePhase, sortOrder: row.sortOrder });
      return NextResponse.json({ ...row, ...REVIEW_LINK_RAW_COLUMNS });
    }
  }

  // ── POSTING MAINTENANCE MODE (lib/posting/maintenance.ts) ────────────────
  // Refuse only the fields that COMMIT A POST TO PUBLICATION, never the
  // planning fields. `postToAccountIds` (choose destinations) and `postNow`
  // are sent only by the composer / planner-slideout "Schedule" and "Post now"
  // submits; a FAILED → SCHEDULED resubmission arrives as `status`.
  // Everything else a planner does — caption, hashtags, script, video attach,
  // creative phase, sort order, dragging a row to another day (`scheduledAt`
  // alone) — is untouched, so planning keeps working exactly as before.
  // Nothing is written before this point, so the row is unchanged.
  if (
    isPostingPaused() &&
    (postNow === true ||
      postToAccountIds !== undefined ||
      nextStatus === "SCHEDULED")
  ) {
    return NextResponse.json(postingPausedResponseBody(), {
      status: POSTING_PAUSED_STATUS,
    });
  }

  // ⛳ THE BOOSTED CHANGE FREEZE — REFUSED HERE, BEFORE ANY WRITE (2026-08-15).
  //
  // Owner: *"if a creator is posting with boosted they should be able to change
  // the posting time 3 hours before, after it's within 3 hours they can't cancel
  // or switch to normal posting or change the posting time"*. A boosted post is
  // published BY HAND by partner staff on a real device; inside the window a
  // person may already have it open. See `boostedChangeFrozenFrom`.
  //
  // PLACED IMMEDIATELY AFTER THE PARSE, ~1,100 lines above the first write, so
  // there is no half-applied edit to undo and no Sheet call to walk back. Every
  // refusal below carries its OWN `reason`, distinguishable from the CAS 409s,
  // the credits 402 and the rail-exit 409s that share this route.
  //
  // ⚠️ THE THREE THE OWNER NAMED, PLUS DELETE. A hard delete is a cancel that
  // also destroys the video the staff row points at, and leaving it open would
  // make the cancel refusal a formality the creator routes around with the next
  // button along. The other half of that pair is in `deleteHandler`.
  const boostedFrozenFrom = boostedChangeFrozenFrom(post);
  if (boostedFrozenFrom && post.scheduledAt && !isExistingTutorialPost) {
    const freeze = { frozenFrom: boostedFrozenFrom, scheduledAt: post.scheduledAt };
    if (scheduledAt !== undefined) {
      return boostedFreezeResponse({
        ...freeze,
        reason: "boosted-freeze-reschedule",
        attempted: "moved to a different time",
      });
    }
    if (nextStatus === "CANCELLED") {
      return boostedFreezeResponse({
        ...freeze,
        reason: "boosted-freeze-cancel",
        attempted: "cancelled",
      });
    }
    if (requestedPremiumRail === false) {
      return boostedFreezeResponse({
        ...freeze,
        reason: "boosted-freeze-unboost",
        attempted: "switched back to normal posting",
      });
    }
  }

  // ⛳ AND THE OTHER END OF THE SAME RULE: STAFF ALREADY POSTED IT (2026-09-05).
  //
  // boosted-rail-10 / -11. The freeze above is a CLOCK, and since it grew a
  // floor (`BOOSTED_FREEZE_GRACE_MS` — the owner's "if the staff doesn't post,
  // unfreeze the thing") it deliberately stops protecting a post whose slot is a
  // day old. That is right for the post nobody posted and WRONG for the post
  // somebody did: without this, a creator could cancel a live video, be refunded
  // for it, and see the retraction skip the answered row in silence.
  //
  // ⛳ HERE, BESIDE THE FREEZE, FOR THE SAME REASON THE FREEZE IS HERE: ~1,100
  // lines above the first write. That is what makes boosted-rail-11 true — a
  // retarget refused here has not created a PostTarget and has not charged the
  // 0.5 credits per added platform, whereas the writer's own ALREADY_PUBLISHED
  // guard only fires ~3,500 lines later, after the retarget transaction has
  // committed both.
  //
  // ⚠️ AFTER the freeze, never before: a frozen post is refused either way, and
  // ordering the cheap in-memory predicate first keeps a Google round-trip off
  // every cancel inside the window.
  //
  // ⚠️ `postToAccountIds` IS IN THE SET AND `description` IS NOT. This refuses
  // the four actions that change WHERE, WHETHER or WHEN the post goes out. A
  // caption or video edit is left to `syncHandoffSheetRowContent`, which already
  // leaves an answered row alone by itself.
  const attemptedOnHandedOffPost =
    scheduledAt !== undefined
      ? "moved to a different time"
      : nextStatus === "CANCELLED"
        ? "cancelled"
        : requestedPremiumRail === false
          ? "switched back to normal posting"
          : postToAccountIds !== undefined
            ? "sent to a different set of accounts"
            : null;
  if (
    attemptedOnHandedOffPost &&
    post.publishHandoff != null &&
    !isExistingTutorialPost
  ) {
    const staff = await staffSheetAnswerForPost(id, post.publishHandoff);
    if (!staff.answered && !staff.known) return staffPublishStateUnknownResponse();
    if (staff.answered) {
      return staffAlreadyPostedResponse({
        postLink: staff.postLink,
        attempted: attemptedOnHandedOffPost,
      });
    }
  }

  // ⛳ THE RAIL BELONGS TO THE CAMPAIGN. Per-post rail-exit is refused HERE,
  // BEFORE any write — same discipline as the freeze above and hooks.ts:310.
  if (
    requestedPremiumRail === false &&
    post.premiumRail &&
    !isExistingTutorialPost
  ) {
    if (await loadCampaignBoosted(post.campaignId)) {
      return NextResponse.json(
        {
          error:
            "This campaign is boosted, so this post stays on boosted posting. " +
            "Turn boosting off on the campaign first.",
          reason: "boosted-campaign-rail-locked",
        },
        { status: 409 },
      );
    }
  }

  // ═══ ⛳ THE FULFILMENT RAIL — WHEN A PATCH MAY STILL MOVE IT ═══════════════
  //
  // ONCE, BEFORE THE ROW IS PUBLISHABLE. After that it is frozen.
  //
  // ─── WHY THE FREEZE IS THE WHOLE OF THE SAFETY ARGUMENT ─────────────────
  // The PREMIUM_POST charge falls at PROMOTION (`promotesToPublishable`
  // below, and `enqueueScheduledPublish` for the other paths) — the moment a row
  // gains a video AND targets AND a publish job. Every LATER re-enqueue path
  // (reschedule, release-from-hold, brand approve, managed dispatch) re-resolves
  // the destination FROM THE ROW's `premiumRail` column and does NOT re-charge,
  // by design: `scheduledPostChargeKey` is a function of the post id, so a second
  // pass replay-acks. That design is only sound while the column cannot change
  // after the charge:
  //
  //   false → true on a charged-nothing row  =  a partner post, at ~$0.53 of the
  //           owner's money, for FREE. The reschedule path would hand it to the
  //           Sheet and nothing would ever bill it.
  //   true → false on a charged row          =  credits taken for an API post.
  //           There is no refund path for a rail the creator chose to leave.
  //
  // So the flag is honoured only while BOTH markers are still null — i.e. while
  // the row has never been enqueued (`publishJobId`) and never been handed off
  // (`publishHandoff`). That is exactly the window the two compose paths write
  // in: the blank-draft PATCH and the composer's finalize PATCH both promote the
  // row in the SAME request that carries the flag, so the charge below sees the
  // new value and the freeze costs the product nothing.
  //
  // IGNORED, NOT REFUSED, when the window has closed. A stray flag on a
  // drag-reschedule must not fail a paying customer's edit — the same fail-safe
  // direction `resolvePublishRouting` takes when it downgrades instead of
  // throwing. The rail simply stays what it was.
  //
  // ─── THE THIRD LOCK: A ROW THAT IS NO LONGER `SCHEDULED` ────────────────
  // A HELD row (PENDING_APPROVAL) carries `publishJobId = NULL` **and**
  // `publishHandoff = NULL`, so neither marker above catches it — yet the brand
  // /approve path (`handleApprovalDecision`, BYPASS SITE 4) re-resolves the
  // destination from `post.premiumRail` and mints the handoff WITHOUT charging,
  // because the charge already fell when the row was created or promoted.
  // Letting a later PATCH flip the column on a held row would therefore buy a
  // partner post for nothing. FAILED / REJECTED are locked for the same reason:
  // their re-queue path re-derives the rail from the row and does not re-charge.
  //
  // This costs the product nothing: both compose surfaces write the flag on the
  // request that FINALIZES a `SCHEDULED`, never-enqueued draft — the one shape
  // `isDraftFinalize` charges for — and neither renders the control on a row in
  // any other state.
  const railLocked =
    post.publishJobId !== null ||
    post.publishHandoff !== null ||
    post.status !== "SCHEDULED";
  // Request-derived only. A BOOSTED schedule write overwrites this later —
  // a missing or leftover-false field must not leave the freeze stamp off
  // while routing still uses the campaign. Caption autosaves stay omitted.
  let nextPremiumRail: boolean | undefined =
    requestedPremiumRail !== undefined && !railLocked
      ? requestedPremiumRail
      : undefined;
  /**
   * The rail this post will be on AFTER this write — the value the promotion
   * charge must be computed from. Reading `post.premiumRail` alone would charge
   * nothing for the request that OPTS IN, since the column is still false when
   * the charge runs (the parent write is ~700 lines below).
   */
  let effectivePremiumRail = nextPremiumRail ?? post.premiumRail;

  let footageWorkflowPatch: Record<string, unknown> | null = null;
  /** The editor a HAND_OFF named, once verified. Only this one is notified. */
  let handOffEditorChoice: string | null = null;
  /** True only when a footage action handed work to an editor. A plain column
   * change into Editing notifies nobody (owner, 2026-10-13). */
  let footageNotifyEditors = false;
  if (footageAction) {
    // "Has footage to hand over" is a VIDEO **or** staged clips. The clips
    // tray (PostEditAsset, #1368) is the whole point of the multi-file
    // hand-off: a creator drops five raw clips and no finished video, which is
    // exactly the Plan-flow case. `SendClipsToEditorButton` already enables on
    // `hasVideo || panelHasAssets`, so reading only `post.videoId` here made a
    // clips-only hand-off an enabled button that 409s — the enabled-then-error
    // shape this repo has now shipped three times. Counted only when there is
    // no video, so the common path costs no extra query.
    const hasStagedClips = post.videoId
      ? true
      : (await prisma.postEditAsset.count({
          where: { scheduledPostId: post.id },
          take: 1,
        })) > 0;
    const footagePlan = planFootageTransition(
      {
        creativePhase: post.creativePhase as string,
        editorState: post.editorState,
        hasVideo: hasStagedClips,
        footageApprovedAt: post.footageApprovedAt,
        editRevisionCount: post.editRevisionCount,
        // The job state HAND_OFF refuses on. The column is not one of them.
        editClaimDueAt: post.editClaimDueAt,
        editDeliveryDueAt: post.editDeliveryDueAt,
        videoId: post.videoId,
        editedVideoId: post.editedVideoId,
        plannedEditRequests: post.plannedEditRequests,
        batchEditRequest: post.batchEditRequest,
      },
      footageAction,
    );
    if (!footagePlan.ok) {
      return NextResponse.json({ error: footagePlan.message }, { status: footagePlan.status });
    }
    if (footageAction === "HAND_OFF") {
      if (!post.referenceVideoId?.trim()) {
        return NextResponse.json({ error: MISSING_HAND_OFF_REFERENCE, reason: "NO_REFERENCE_VIDEO" }, { status: 409 });
      }
      // Scope the gate to the post's OWN org. `resolveSendClipsAccess` used to
      // take the oldest EditorAssignment in ANY org, so a FREE creator with an
      // editor assigned by Community B could hand off a Brand A post and put
      // Brand A footage in front of Community B's editor.
      const handOffCampaign = post.campaignId
        ? await prisma.campaign.findUnique({
            where: { id: post.campaignId },
            select: { brandId: true },
          })
        : null;
      const access = await resolveSendClipsAccess(
        userId!,
        handOffCampaign?.brandId ?? null,
      );
      // `access.allowed` is `canUseEditing` — as of 2026-08-27, an
      // EditorAssignment row OR a pool-eligible plan (owner: *"it doesnt
      // matter if you have an assigned editor vs not, you as the creator
      // should be able to submit videos to either your assigned editor or to
      // Ripple editors"*). Neither arm ⇒ no destination at all, and the
      // sentence now names BOTH ways out rather than only the assignment.
      //
      // ⚠️ THE OLD SENTENCE WOULD NOW BE A LIE. Until 2026-08-27 the only way
      // to fail this was "no assigned editor", so
      // `SEND_CLIPS_NO_EDITOR_REASON` was exactly right. The creators who
      // reach it now are FREE/LITE, refused on their PLAN, and telling them to
      // chase an assignment sends them after something that would not unblock
      // the pool either. See SEND_CLIPS_NO_DESTINATION_REASON.
      //
      // The UI hides every hand-off control in this state, so reaching this is
      // a stale tab or a direct API call. It must still refuse.
      if (!access.allowed) {
        return NextResponse.json(
          // `reason` + `upgradeRequired` so this refusal is actionable like
          // POST /api/editing/requests' — a plan change IS a way out (owner,
          // 2026-09-04: *"Editing is only included in the Pro and Max plans"*).
          {
            error: SEND_CLIPS_NO_DESTINATION_REASON,
            reason: "PLAN_NOT_ELIGIBLE",
            upgradeRequired: true,
          },
          { status: 403 },
        );
      }
      // Omission is a legacy named-editor request, never an implicit pool
      // send. A pool-only plan passes `access.allowed`, but without the pool
      // sentinel it would fall through to EDITING with no job and no debit.
      if (!handOffEditorUserId && !access.hasAssignedEditor) {
        return NextResponse.json(
          {
            error: "Choose Ripple editors as the destination before sending your clips.",
            reason: "EDITOR_DESTINATION_REQUIRED",
          },
          { status: 400 },
        );
      }
      // ── DESTINATION 2 of 2: RIPPLE'S OWN EDITOR POOL ────────────────────
      //
      // Owner, 2026-08-27. The picker sends the shared sentinel
      // `RIPPLE_POOL_TARGET` (lib/editor/send-clips-copy.ts) in place of an
      // editor id — one field, one constant, so client and server cannot spell
      // the destination differently, and a cuid2 can never collide with it.
      //
      // ⚠️ IT IS A DIFFERENT RAIL, NOT A DIFFERENT RECIPIENT, AND THAT IS WHY
      // IT RETURNS EARLY. A named hand-off flips the POST to EDITING and
      // notifies that editor; there is nobody to notify for the pool and no
      // pool worker reads ScheduledPost, so taking the HAND_OFF path here
      // would mint silent, UNCHARGED work — the free-versus-4-credits
      // asymmetry this repo has already shipped once (batch send-to-editors).
      // The pool's real rail is `EditRequest`, and `createEditRequest` is the
      // ONLY door into it: it charges the 4 `EDIT` credits inside the same
      // transaction that creates the request, runs the plan gate, the
      // reference-video precondition and the Discord gate, and fans the job
      // out to every editor in scope. Nothing about the price is touched here.
      //
      // `scheduledPostId: post.id` is what makes the delivered cut come back
      // onto THIS row instead of minting a second one, and the deterministic
      // `clientKey` makes a double-press reuse one debit rather than charge 8.
      if (handOffEditorUserId === RIPPLE_POOL_TARGET) {
        const plan = await requestEffectivePlan();
        // Belt and braces over `access.allowed`: that is the OR, this is the
        // pool ARM on its own. An assigned FREE creator passes the OR and must
        // still not reach the pool. Fails closed on a missing User row.
        if (!isPoolEligiblePlan(plan)) {
          return NextResponse.json(
            {
              error: SEND_CLIPS_NO_DESTINATION_REASON,
              reason: "PLAN_NOT_ELIGIBLE",
              upgradeRequired: true,
            },
            { status: 403 },
          );
        }
        // ── ⚠️ THE DETERMINISTIC KEY HAD TO LEARN ABOUT CANCELLING ──────
        //
        // `post-handoff:<postId>` alone is what collapses a double press into
        // ONE request and ONE 4-credit debit: `createEditRequest` mints the
        // row id from it, finds the existing row, and returns
        // `duplicate: true` without charging again. That property is the
        // reason it exists and it is UNCHANGED below.
        //
        // But it also made the key permanent, and the creator can now CANCEL a
        // job (owner, 2026-08-27). A cancelled request keeps its row, so a
        // legitimate re-send would have hit the same id, been reported as a
        // duplicate of the CANCELLED request, and the creator could never
        // send that post to the pool again. Their credits came back and their
        // only way to spend them on this row was gone.
        //
        // So the key carries the number of ALREADY-CANCELLED requests on this
        // post. While a job is live that count does not move, so two presses a
        // frame apart still derive the SAME key and still collapse into one
        // debit; only a cancel (or a Q14 timeout, which cancels too) advances
        // it and opens a fresh id. `CANCELLED` is the one terminal status in
        // the four-value lifecycle — the DTO's WITHDRAWN / TIMED_OUT_* are all
        // `status = CANCELLED` with different `cancelReason`s, so counting the
        // status covers every way a job ends without a delivery.
        //
        // ⚠️ AND `DELIVERED` IS NOT ONE OF THEM, DELIBERATELY. The count above
        // reasons carefully about CANCELLED and MISSED the other terminal
        // shape: a DELIVERED request leaves the count at zero, so the key kept
        // resolving to the FINISHED request and `createEditRequest` kept
        // answering `duplicate: true` — a "success" that created nothing and
        // charged nothing, which the client rendered as "Clips sent to Ripple
        // editors". Verified on the owner's own row: one EditRequest, status
        // DELIVERED, 4 credits, and a success toast on every later press.
        //
        // It is NOT fixed by counting DELIVERED here. A fresh key would open a
        // SECOND 4-credit request for a re-cut that `requestEditRevision`
        // already does inside the one the creator paid for. The ruling is that
        // a delivered post is REFUSED, and it lives at the choke point every
        // door goes through — `resolveClientKeyCollision` in lib/editor/requests.ts
        // returns 409 REQUEST_ALREADY_FINISHED, which this branch forwards
        // through `created.status` below with no extra query here.
        const spentAttempts = await prisma.editRequest.count({
          where: {
            creatorUserId: userId!,
            scheduledPostId: post.id,
            status: EDIT_REQUEST_STATUS.CANCELLED,
          },
        });
        const created = await createEditRequest({
          creatorUserId: userId!,
          plan: plan as Plan,
          referenceVideoId: post.referenceVideoId,
          referenceVideoType: post.referenceVideoType as
            | "TREND_VIDEO"
            | "PUBLIC_CREATOR_VIDEO"
            | null,
          referenceVideoSnapshot:
            (post.referenceVideoSnapshot as Prisma.InputJsonValue) ?? null,
          brandId: handOffCampaign?.brandId ?? null,
          campaignId: post.campaignId,
          caption: post.description,
          notes: parsed.data.handOffNotes || null,
          videoCount: parsed.data.handOffVideoCount ?? 1,
          scheduledPostId: post.id,
          // Deterministic per post: pressing send twice on the same row is ONE
          // request and ONE 4-credit debit, forever.
          clientKey:
            spentAttempts === 0
              ? `post-handoff:${post.id}`
              : `post-handoff:${post.id}:${spentAttempts}`,
        });
        if (!created.ok) {
          return NextResponse.json(
            { error: created.message, reason: created.reason },
            { status: created.status },
          );
        }
        // A stale NAMED note from an earlier round is cleared inside
        // createEditRequest's transaction (the post-link write in
        // lib/editor/requests.ts), so this branch writes no ScheduledPost row.
        const currentPost = await prisma.scheduledPost.findUnique({
          where: { id: post.id },
          select: { creativePhase: true },
        });
        return NextResponse.json({
          poolRequest: true,
          editRequestId: created.editRequestId,
          creditsCharged: created.creditsCharged,
          duplicate: created.duplicate,
          creativePhase: currentPost?.creativePhase ?? post.creativePhase,
        });
      }
      // ── The chosen editor ───────────────────────────────────────────────
      //
      // `resolveSendClipsAccess` now offers EVERY assigned editor on every
      // surface, so this had to widen the same way or the client would light a
      // button the server then refuses (the enabled-then-403 shape PR #1364
      // fixed). It widens on the SAME fact the client widened on: an
      // EditorAssignment row for THIS creator and THIS editor. An editor the
      // creator is not assigned to is still refused, and a seat/team-role flag
      // is never what opens the door (PR #777).
      if (
        handOffEditorUserId &&
        !(await isEditorAssignedToCreator(userId!, handOffEditorUserId))
      ) {
        return NextResponse.json(
          { error: "That editor is not assigned to you." },
          { status: 403 },
        );
      }
      handOffEditorChoice = handOffEditorUserId ?? null;
    }
    footageWorkflowPatch = { ...(footagePlan.patch as Record<string, unknown>) };
    footageNotifyEditors = footagePlan.notifyEditors;
    if (footageAction === "HAND_OFF" && handOffEditorChoice) {
      footageWorkflowPatch.editedByUserId = handOffEditorChoice;
    }
    // Every non-pool hand-off (named, or the legacy omit-the-id one) writes the
    // note, so a blank or absent one CLEARS a stale note from an earlier round.
    // The pool branch returned above and keeps EditRequest.notes.
    if (footageAction === "HAND_OFF") {
      footageWorkflowPatch.editorHandOffNote = parsed.data.handOffNotes || null;
    }
    // ─── THE REMAKE UNHOOK ────────────────────────────────────────────────
    // Leaving `editedVideoId` set publishes the video the creator just asked
    // to be remade. The phase flip to EDITING holds the row (reason 1 of
    // lib/posts/editor-hold.ts) only until the editor finishes the NEXT round
    // — and FINISH accepts NO file (the cut may go over by Drive, see
    // app/api/editor/videos/[id]/route.ts). On that path the phase flips back
    // to FEEDBACK with the OLD `editedVideoId` still sitting there. If the
    // creator had already pressed "Use this video" then
    // `videoId === editedVideoId`, so `hasUnacceptedEdit` is false, nothing
    // holds the row, and Ripple publishes the rejected cut at its scheduled
    // time with no warning.
    //
    // Both pointers are cleared HERE and not in `planFootageTransition`: that
    // function is pure, does not know the ids, and is guarded by
    // lib/footage/__tests__/workflow.test.ts against writing any video
    // pointer. The `supersededVideoId` ledger row below reads the pre-read
    // `post.editedVideoId`, so the history survives the clear.
    //
    // The equality test is the whole guard on `videoId`: on a row where it
    // still holds the creator's OWN raw clips it does not match, and their
    // footage survives untouched.
    if (footageAction === "REQUEST_REVISION" && post.editedVideoId) {
      footageWorkflowPatch.editedVideoId = null;
      footageWorkflowPatch.editorDeliveredAt = null;
      if (post.videoId === post.editedVideoId) {
        footageWorkflowPatch.videoId = null;
      }
    }
    if (footagePlan.setFootageApproved) {
      footageWorkflowPatch.footageApprovedAt = new Date();
    }
    if (footagePlan.clearFootageApproved) {
      footageWorkflowPatch.footageApprovedAt = null;
    }
  }

  // ── EDITING IS A COLUMN; A HAND-OFF IS A JOB ──────────────────────────────
  // Owner, 2026-10-13: *"I should be able to drag whatever I want to editing,
  // it's just a stage"*. A phase-only PATCH writes the column and nothing else:
  // no clock, no notification, no hold (lib/posts/editor-hold.ts).
  //
  // ⚠️ TWO SENDS AT ONCE. From an Editing card HAND_OFF does not change the
  // column, so the write must be conditional on the job state the plan read:
  // no clock and no open paid request. The second of two simultaneous sends
  // matches zero rows, answers 409, and notifies nobody.
  const handOffJobWhere: Prisma.ScheduledPostWhereInput = footageAction === "HAND_OFF"
    ? { editClaimDueAt: null, editDeliveryDueAt: null, ...NO_OPEN_PAID_EDIT_REQUEST_WHERE }
    : {};

  // Durable "iterations per brand" ledger (owner directive 2026-07-10): only
  // REQUEST_REVISION bumps editRevisionCount (HAND_OFF resets it to 0; APPROVE
  // never touches it), so resolve the post's denormalized brand ONLY for that
  // action — a single cheap lookup, done once, outside the write transaction
  // below (the transaction itself only needs to WRITE, not join Campaign).
  let revisionEventBrandId: string | null = null;
  if (footageAction === "REQUEST_REVISION" && post.campaignId) {
    const revisionCampaign = await prisma.campaign.findUnique({
      where: { id: post.campaignId },
      select: { brandId: true },
    });
    revisionEventBrandId = revisionCampaign?.brandId ?? null;
  }

  // Determine the OTHER fields the caller is also trying to change. The
  // editable-statuses guard is BYPASSED only when the request is
  // creativePhase-only (or creativePhase + manualPostUrls — manualPostUrls
  // is tied to the manual "Posted" flow and only makes sense alongside a
  // creativePhase change). A URL-only PATCH on a PUBLISHED post would
  // sidestep the guard with no business reason — gate it.
  // (Codex review pass 2 — P2.)
  //
  // FIX 4: sortOrder is treated like creativePhase — purely a planner
  // affordance, independent of publishing. A POSTED row can still be
  // reordered within its phase section without 409ing.
  // Codex HIGH 3: `postNow` and `campaignId` were missing — a crafted
  // PATCH could sneak `{ postNow: true, scheduledAt: ... }` past the
  // editable-statuses guard against a PUBLISHED row, since neither field
  // triggered `editsOtherFields`. Treat both like the rest of the
  // mutating payload so a PUBLISHED/PUBLISHING/CANCELLED post can't be
  // reposted or reassigned to another campaign without going through the
  // normal SCHEDULED/PENDING/FAILED/REJECTED workflow.
  const editsOtherFields =
    description !== undefined ||
    hashtags !== undefined ||
    script !== undefined ||
    scheduledAt !== undefined ||
    videoId !== undefined ||
    postToAccountIds !== undefined ||
    nextStatus !== undefined ||
    postNow !== undefined ||
    nextCampaignId !== undefined ||
    // Same reasoning as postNow/campaignId above: this one decides whether the
    // post publishes at all, so it must not slip past the editable-statuses
    // guard on a PUBLISHED / CANCELLED row.
    nextCreatorRequireApproval !== undefined ||
    // Same reasoning: clearing the editor's delivered cut RELEASES the publish
    // hold (lib/posts/editor-hold.ts), so it decides whether the post
    // publishes and must not slip past the editable-statuses guard.
    editedVideoId !== undefined ||
    // Same reasoning again: this one moves the post's STATUS (→
    // PENDING_APPROVAL), so it must not slip past the editable-statuses guard
    // onto a PUBLISHED / PUBLISHING / CANCELLED row.
    resubmitForReview !== undefined ||
    // And again for the rail: it decides which pipeline publishes the post and
    // whether it costs credits, so it must not slip past the editable-
    // statuses guard onto a PUBLISHED / PUBLISHING / CANCELLED row. `railLocked`
    // already neutralises it on any row that has been enqueued or handed off —
    // this is the second, independent line, in the same belt-and-braces spirit
    // as the Codex HIGH 3 note above.
    requestedPremiumRail !== undefined ||
    tiktokSettings !== undefined ||
    youtubeSettings !== undefined ||
    instagramSettings !== undefined ||
    (manualPostUrls !== undefined && creativePhase === undefined && footageAction === undefined);

  // Tutorial-post guard: tutorial rows must never be converted into real
  // publishable posts or used to bypass the daily quota. Allow only cosmetic
  // planner edits (creativePhase, sortOrder). Any other mutation — including
  // rescheduling, account retargeting, videoId changes, or status overrides —
  // is blocked here. This closes the PATCH-retarget exploit: an attacker
  // cannot PATCH a tutorial post's scheduledAt/accounts to enqueue it for real
  // publishing (canEnqueue also guards this, but defence-in-depth applies).
  if (isExistingTutorialPost && (editsOtherFields || footageAction !== undefined)) {
    return NextResponse.json(
      { error: "Tutorial posts cannot be edited or published. Use the tutorial cleanup to remove them." },
      { status: 403 },
    );
  }

  // ⛳ `[Tutorial] ` IS A SYSTEM-OWNED PREFIX — a creator may not mint one
  // (2026-08-13 — MONEY). `patchSchema.description` is a bare
  // `z.string().max(2200)`, so any caption could claim it, and the whole file
  // treats the prefix as a FACT ABOUT THE ROW that two predicates read from two
  // different sources: `isExistingTutorialPost` from `post.description` (the
  // pre-write value, which gates the CHARGE) and `isTutorialPost` from
  // `updated.description` (the post-write value, which gates ENQUEUE and used
  // to gate the settlement receipt). A single PATCH that both promoted a row
  // and renamed it `[Tutorial] …` made them disagree — charged by the first,
  // deferred by the second, refunded by neither.
  // Rejecting the write is the boundary half of that fix: after this, the two
  // sources cannot diverge, because the prefix can only ever be introduced by
  // the tutorial seeder that owns it. A tutorial row keeping its own prefix is
  // untouched (`isExistingTutorialPost` is already true there, and the 403
  // above owns that case).
  if (
    !isExistingTutorialPost &&
    typeof description === "string" &&
    description.startsWith("[Tutorial] ")
  ) {
    return NextResponse.json(
      { error: "Captions cannot start with \"[Tutorial] \" — that prefix is reserved for the onboarding demo." },
      { status: 400 },
    );
  }

  // Statuses the creator can still edit / move out of via this PATCH route.
  // REJECTED is included so the creator can fix-and-requeue (matrix allows
  // REJECTED → SCHEDULED, re-held by the gate if the campaign requires it).
  // PENDING_APPROVAL is editable so a creator can still CANCEL a held post (the
  // only forward move the user matrix allows from PENDING_APPROVAL) — they can
  // NOT release it to SCHEDULED (brand-only, via /approve — Codex F2).
  // Bypass when the request only touches creativePhase (independent axis).
  const editableStatuses = ["SCHEDULED", "FAILED", "PENDING_APPROVAL", "REJECTED"];
  if (editsOtherFields && !editableStatuses.includes(post.status)) {
    return NextResponse.json(
      { error: post.status === "PUBLISHING"
        ? "This post is currently being published and cannot be edited"
        : "Only scheduled, pending, failed, or rejected posts can be edited" },
      { status: 409 }
    );
  }
  // ─── THE VIDEO ANCHOR: which cut the recorded decision was about ──────────
  //
  // `ScheduledPost.reviewDecidedVideoId` is stamped with the post's videoId in
  // the same atomic statement that records a decision (lib/review-link/
  // actions.ts). Everything below is derived from ONE comparison against it,
  // which is the whole reason it is a column rather than two heuristics.
  //
  // `effectiveVideoId` is the video the post will have AFTER this write, so a
  // request that replaces the video and resubmits in one shot is judged on what
  // it is actually asking for, not on what the row used to hold.
  const effectiveVideoId = videoId !== undefined ? videoId : post.videoId;
  // What a boosted YouTube title follows (youtubeTargetFields): the caption this
  // write leaves, else the filename of the video it leaves. The video is read
  // only when a Swello YouTube entry needs it. Call it before a transaction opens.
  const youtubeTitleSources = async (settings: typeof youtubeSettings) => ({
    caption: description ?? post.description,
    videoName: effectiveVideoId && Object.values(settings ?? {}).some(usesSwelloYouTubeDefaults)
      ? (await prisma.video.findFirst({ where: { id: effectiveVideoId, userId: post.userId }, select: { filename: true } }))?.filename ?? null
      : null,
  });

  // ─── RESUBMIT: refuse unless the video genuinely changed ──────────────────
  //
  // Owner 2026-07-31, verbatim: "for resubmitting for review it should make the
  // user change the video and reuplaod a new one, right now I just hit resubmit
  // without doing anything and it worked".
  //
  // THIS IS THE AUTHORITY. Both creator surfaces also disable the button and
  // say why, but that is a courtesy: a crafted request, a stale tab, or a
  // client that skipped the check all land here. Both sides call the SAME
  // predicate so the copy and the rule cannot drift.
  if (resubmitForReview) {
    if (post.status !== "REJECTED") {
      return NextResponse.json(
        {
          error:
            post.status === "PENDING_APPROVAL"
              ? "This post is already waiting for review."
              : "Only a denied post can be resubmitted for review.",
        },
        { status: 409 },
      );
    }
    const gate = resubmitGateFor({
      videoId: effectiveVideoId,
      reviewDecidedVideoId: post.reviewDecidedVideoId,
    });
    if (!gate.allowed) {
      return NextResponse.json({ error: gate.reason }, { status: 409 });
    }
  }

  // ─── A VIDEO SWAP SUPERSEDES THE DECISION ON THE OLD VIDEO ────────────────
  //
  // The mirror image of the resubmit rule, and the more dangerous half: after an
  // APPROVAL the post sits at SCHEDULED carrying the approval stamp. Replacing
  // the video rotated the review LINK (`reviewLinkVideoId`,
  // lib/review-link/auto-mint.ts) but re-held NOTHING — so the row kept a stamp
  // describing a video that is no longer attached, rendered the green "Accepted"
  // tag on the strength of it, and the worker published a cut no reviewer had
  // ever seen.
  //
  // GATED ON THE ANCHOR, NOT ON "THE VIDEO CHANGED". `reviewDecidedVideoId` is
  // non-null ONLY on a row somebody actually decided. Without that half this
  // would re-hold an ordinary post on every video swap — a far worse regression
  // than the bug it fixes, and the reason it is the first thing the tests probe.
  const supersedesPriorDecision =
    videoId !== undefined &&
    post.reviewDecidedVideoId != null &&
    videoId !== post.reviewDecidedVideoId;

  // Re-hold only from a PUBLISHABLE status. A post at PENDING_APPROVAL or
  // REJECTED is already held — the worker skips both — so there is nothing to
  // re-hold and forcing one would only strand it. A DETACH (`videoId: null`)
  // supersedes the decision too but must NOT re-hold into a "pending" state:
  // there is nothing left to publish or to review.
  const isSupersededVideoReHold =
    supersedesPriorDecision && videoId !== null && post.status === "SCHEDULED";

  // The two paths that must land at PENDING_APPROVAL *unconditionally* — not
  // "if the gate says so". Both are cases where a human review demonstrably has
  // to happen again, so the campaign's own approval settings are not the
  // question being asked.
  const forcesReviewHold = Boolean(resubmitForReview) || isSupersededVideoReHold;

  // ─── THE APPROVAL TOGGLE LOCKS ONCE A REVIEWER HAS DECIDED ────────────────
  //
  // Owner 2026-08-20: "I already scheduled the post and someone already
  // approved the video so I shouldnt be able to turn this off after the fact".
  //
  // THIS IS THE AUTHORITY, not the disabled prop on the toggle. A disabled
  // control is a hint; a stale tab, a crafted request, or a client that skipped
  // the check all land here. Both sides read `approvalToggleOffLockReason` so
  // the copy and the rule cannot drift.
  //
  // Placed AFTER `supersedesPriorDecision` on purpose: that branch is what
  // CLEARS the anchor, so a request that swaps the video in the same call is
  // judged on `post.reviewDecidedVideoId` as it stands BEFORE the swap. Which
  // is correct — the swap has not happened yet, and once it has, the anchor is
  // null and the toggle is free again.
  //
  // SKIPPED ON A FORCED HOLD, because there the client's `false` is INERT:
  // `forcesReviewHold` writes `true` over it a few lines down, so there is no
  // "switching approval off" happening to refuse. Refusing anyway would 409 an
  // ordinary resubmit of a DENIED post, which carries a decision anchor by
  // definition — and the resubmit CLEARS that anchor, so the lock would be
  // guarding a decision the same request is about to invalidate.
  //
  // Only the OFF direction. Turning approval back ON can only ADD a hold.
  if (!forcesReviewHold && nextCreatorRequireApproval === false) {
    const lockReason = approvalToggleOffLockReason(post);
    if (lockReason) {
      return NextResponse.json({ error: lockReason }, { status: 409 });
    }
  }

  const newDate = scheduledAt ? new Date(scheduledAt) : undefined;

  // Reschedule path: FAILED → SCHEDULED retry. Only treat the request as a
  // reschedule when the caller actually expresses retry intent — i.e.
  // provides a new scheduledAt OR explicitly sends `status: SCHEDULED`.
  // Without the `(newDate || explicit SCHEDULED)` guard, a `creativePhase`-
  // only edit on a FAILED post would fall through to the "new scheduledAt
  // required" branch and 400 — codex-review pass on creativePhase merge
  // caught this. The creative-phase axis is independent of publishing so
  // creators must be able to tag/move the phase of a FAILED post without
  // rescheduling it.
  const isReschedule =
    post.status === "FAILED" &&
    (nextStatus === "SCHEDULED" ||
      (nextStatus === undefined && newDate !== undefined));

  // ─── Status transition validation ────────────────────────────────────────
  //
  // The reschedule path overrides nextStatus to SCHEDULED unconditionally
  // (see the update payload below), so only validate when we're actually
  // going to honour the caller-supplied status. A no-op (from === to) is
  // silently ignored downstream by the `nextStatus &&` guard combined with
  // an explicit check here — the user re-saving the same status shouldn't
  // 409 their edit of unrelated fields.
  if (nextStatus && !isReschedule && nextStatus !== post.status) {
    const from = post.status as PostStatus;
    const to = nextStatus as PostStatus;
    if (!isValidStatusTransition(from, to, "user")) {
      return NextResponse.json(
        {
          error: explainBlockedTransition(from, to, "user"),
          phase: "status-transition",
          from,
          to,
        },
        { status: 409 },
      );
    }
  }

  // Cancelling from Editing is one server operation. An AVAILABLE pool job or
  // named job that has not started is withdrawn in the same transaction as the
  // post. CLAIMED/started work stays protected.
  const cancelsPost = nextStatus === "CANCELLED" && nextStatus !== post.status;
  const plannedEditRequests = post.plannedEditRequests ?? [];
  const availableEditRequestIds = cancelsPost
    ? plannedEditRequests
        .filter(request => request.status === EDIT_REQUEST_STATUS.AVAILABLE)
        .map(request => request.id)
    : [];
  const hasClaimedEditRequest = cancelsPost && plannedEditRequests.some(
    request => request.status === EDIT_REQUEST_STATUS.CLAIMED,
  );
  const cancelsNamedEditorHold = cancelsPost && isOutAtEditor(post);
  if (cancelsPost && (hasClaimedEditRequest || (cancelsNamedEditorHold && (post.editorState !== "NOT_STARTED" || Boolean(post.editedVideoId))))) {
    return NextResponse.json({
      error: "Your editor has already started on this post, so it cannot be cancelled here.",
      code: "EDITOR_JOB_ACTIVE",
    }, { status: 409 });
  }

  // Evaluated after AVAILABLE requests are cancelled in the transaction below.
  // A concurrent claim/start makes the parent CAS lose and rolls that back.
  const cancelWithoutEditorWhere: Prisma.ScheduledPostWhereInput = cancelsPost
    ? {
        ...NO_OPEN_PAID_EDIT_REQUEST_WHERE,
        ...(cancelsNamedEditorHold
          ? {
              creativePhase: post.creativePhase,
              editorState: "NOT_STARTED",
              editedVideoId: null,
              editClaimDueAt: post.editClaimDueAt,
              editDeliveryDueAt: post.editDeliveryDueAt,
            }
          : NOT_OUT_AT_EDITOR_WHERE),
      }
    : {};
  const cancelNamedEditorPatch = cancelsNamedEditorHold
    ? {
        creativePhase: post.creativePhase === "EDITING" ? "FILMING" : post.creativePhase,
        editorState: "NOT_STARTED",
        editedByUserId: null,
        editStartedAt: null,
        editDoneAt: null,
        ...finishDeadlinePatch(),
      }
    : {};

  // Buffer logic: a SCHEDULED post only needs ~30 sec for the queue to pick
  // it up (or 10 sec when Post Now is on). Approval was removed, so there's
  // no longer a 5-minute reviewer buffer.
  //
  // `postNow` mirrors POST /api/posts: drops the buffer from 30s → 10s
  // so a blank-draft slideout save with the Post Now toggle on always
  // clears the buffer (the slideout rounds to the next minute mark +15s
  // ahead which is only sometimes ≥ 30s in the future).
  //
  // ⚠️ AND BOOSTED OVERRIDES BOTH (owner, 2026-08-31). `effectivePremiumRail`
  // is the rail this post will be on AFTER this write, resolved ~550 lines
  // above — so a request that FLIPS the rail to boosted is judged against the
  // 3-hour floor, not against the rail the row is leaving. That is the
  // toggle-flip case: a time picked 30 minutes out on the normal rail cannot
  // be carried onto the boosted rail by a PATCH.
  const lead = scheduleLeadTime({ boosted: effectivePremiumRail, postNow });
  const minBufferMs = lead.ms;
  // ⚠️ THE FLIP WITH NO NEW DATE IS THE ONE THAT GETS THROUGH OTHERWISE.
  // A creator can PATCH `premiumRail: true` and send NO `scheduledAt` at all,
  // leaving a time 30 minutes out sitting on the boosted rail — the exact
  // "silently submit it" outcome the ruling names. So when, and ONLY when, this
  // request is what MOVES the post onto the boosted rail, the row's existing
  // time is judged too. A caption autosave on a post already near its time is
  // untouched, because it neither carries a date nor flips the rail.
  const railFlippingToBoosted =
    nextPremiumRail === true && post.premiumRail !== true;
  const judgedDate =
    newDate ?? (railFlippingToBoosted ? post.scheduledAt : undefined);
  if (judgedDate && judgedDate.getTime() - Date.now() < minBufferMs) {
    const nowMs = Date.now();
    return NextResponse.json(
      {
        error: leadTimeRefusal(lead, nowMs),
        code: effectivePremiumRail ? "BOOSTED_MIN_LEAD_TIME" : undefined,
        earliestAt: new Date(earliestScheduleMs(lead, nowMs)).toISOString(),
      },
      { status: 400 }
    );
  }

  // ═══ ⛳ BOOSTED MAY NOT BE MOVED PAST THE TRIAL (owner, 2026-09-06) ═══════
  //
  // Verbatim: *"for boosted posting it should know if a person is scheudlign a
  // post outside of their trial period and prevent them from doing that"*. The
  // sibling half of the same gate in `POST /api/posts`; both spell the rule
  // through `unpaidTrialOverAt` (lib/trial-gate.ts) so there is one authority.
  //
  // ⛳ IT REUSES `judgedDate`, WHICH IS WHY THE FLIP CASE IS COVERED FOR FREE.
  // That variable exists ten lines up for exactly this hazard on the lead-time
  // rule: a creator can PATCH `premiumRail: true` and send NO `scheduledAt`,
  // moving an already-booked time onto the boosted rail. `judgedDate` is
  // "the time this request puts on the boosted rail" — the new date if there is
  // one, else the ROW's existing date when this request is what flips the rail
  // — so both the reschedule and the bare flip are judged, and a caption
  // autosave (no date, no flip) is not.
  //
  // ⛔ SCOPED TO BOOSTED, LIKE THE RULING. An ordinary post moved past the
  // trial is not refused here; the worker pauses it at publish time instead
  // (lib/posts/trial-hold.ts). Refusing every trial creator's planner move
  // would be a much larger behaviour change than the owner asked for.
  //
  // ⛳ ABOVE EVERY WRITE AND EVERY CHARGE. The parent write, the rail stamp and
  // the `PREMIUM_POST` promotion debit are all ~500+ lines below, so a refused
  // creator is never billed first — the same ordering the promotion trial gate
  // and the rail-mismatch refusal were placed for.
  //
  // The `await` is inside the `effectivePremiumRail && judgedDate` guard, so an
  // ordinary PATCH adds no `User` read at all; on the boosted path
  // `requestOwner()` is the memo the promotion gate already fills.
  if (effectivePremiumRail && judgedDate) {
    const scheduleOwner = await requestOwner();
    if (
      scheduleOwner &&
      scheduleOwner.adminRole !== "ADMIN" &&
      unpaidTrialOverAt(scheduleOwner, judgedDate)
    ) {
      return NextResponse.json(
        {
          error: boostedBeyondTrialReason(),
          code: BOOSTED_BEYOND_TRIAL_CODE,
          upgradeRequired: true,
          // The instant, so the browser can say the date in the creator's zone.
          trialEndsAt: scheduleOwner.trialEndsAt?.toISOString(),
        },
        { status: 403 },
      );
    }
  }

  // Rescheduling a failed post requires a new date
  if (isReschedule && !newDate) {
    return NextResponse.json(
      { error: "A new scheduledAt is required when rescheduling a failed post" },
      { status: 400 }
    );
  }

  // Validate video ownership if replacing.
  //
  // ONE exception: this post's own delivered cut. The editor's Video row is
  // owned by the EDITOR (app/api/editor/videos/[id]/route.ts 403s unless
  // `delivered.userId === editorUserId`), so "Use this video" — an ordinary
  // PATCH { videoId: editedVideoId } from EditorDeliveryCard — could never
  // satisfy `userId: creator` and always 404'd. Combined with the publish
  // hold (#1352, which holds a post until `videoId === editedVideoId`), that
  // left every post with a delivered cut unpublishable.
  //
  // The exception cannot widen: `post` was loaded above with
  // `where: { id, userId: userId! }`, so `post.editedVideoId` is the cut
  // recorded on THIS post, owned by THIS creator. Another post's cut, another
  // creator's footage, and any stranger's video all still fall through to the
  // ownership query and 404.
  if (videoId && videoId !== post.editedVideoId) {
    const video = await prisma.video.findFirst({
      where: { id: videoId, userId: userId! },
    });
    if (!video) {
      return NextResponse.json({ error: "Video not found" }, { status: 404 });
    }
  }

  // Gate: draft → real post transition (null videoId → non-null videoId).
  // A pure draft has no videoId and is excluded from the daily quota; once
  // a videoId is attached the post counts against the limit. Check here so
  // an over-quota user cannot bypass the gate by creating a draft and then
  // PATCHing a videoId onto it.
  if (videoId && !post.videoId) {
    // ⛳ THE ACCOUNTS GATE (owner, 2026-08-14) — see
    // lib/posts/require-linked-account-campaign.ts. This is the draft→real
    // transition, the OTHER moment a planner shell becomes a genuine post
    // (POST /api/posts/draft covers the shell's own creation). Same gate as
    // every other creation route, and it belongs here specifically because
    // a videoless draft is exempt from it — attaching a video is where a
    // row starts being able to publish, which is the thing this gate exists
    // to stop for an unlinked creator.
    const linkedAccountRefusal = await requireLinkedAccountCampaign(userId!);
    if (linkedAccountRefusal) return linkedAccountRefusal;

    const planCheck = await canCreatePost(userId!);
    if (!planCheck.allowed) {
      return NextResponse.json(
        { error: planCheck.reason, upgradeRequired: true },
        { status: 403 },
      );
    }
  }

  // Validate campaign ownership if reassigning. nextCampaignId === null
  // means "detach"; that needs no ownership check. archivedAt: null is
  // required so a post can never be reassigned INTO a soft-archived
  // campaign — archived campaigns are excluded from the plan count, so
  // accepting posts there would let a downgraded user schedule outside
  // their limit. Matches the create-path gate in posts/route.ts.
  // ⛳ THE FINAL CAMPAIGN'S FULFILMENT, resolved at most once, reused by the
  // boosted-campaign refusal right below AND threaded into the promotion
  // charge / destination re-resolutions further down this handler — so a
  // creator can never be told "not boosted" here and then charged/handed off
  // as if it were, or the reverse.
  let finalCampaignFulfilment: string | null = null;
  if (nextCampaignId) {
    const campaign = await prisma.campaign.findFirst({
      where: { id: nextCampaignId, ...plannableCampaignWhere(userId!) },
      select: { id: true, userId: true, brandId: true, fulfilment: true },
    });
    // Dual-account F1: an `isCreatorEnabled` brand owner's session userId IS the
    // brand id, so this ownership match ALSO matches the org's ROOT program
    // campaign (userId === brandId). A post must never be REASSIGNED into it —
    // once published there it would mint a pay-cycle entry with creatorId ===
    // brandId. Reject with the SAME 404 as not-found (no enumeration signal).
    // Mirrors the create-path guard in posts/route.ts.
    if (!campaign || !isCreatorScopedCampaign(campaign)) {
      return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
    }
    finalCampaignFulfilment = campaign.fulfilment;
  } else if (post.campaignId) {
    // campaignId is NOT changing in this request — read the row's EXISTING
    // campaign. Only needed when the premium check below actually runs (a
    // fresh `nextPremiumRail === true`); a plain caption edit never reaches
    // this branch's result.
    if (nextPremiumRail === true) {
      const existingCampaign = await prisma.campaign.findUnique({
        where: { id: post.campaignId },
        select: { fulfilment: true },
      });
      finalCampaignFulfilment = existingCampaign?.fulfilment ?? null;
    }
  }

  // ⛳ THE BOOSTED-CAMPAIGN GATE (owner, 2026-08-12, verbatim): "premium posts
  // are boosted posts from boosted campaigns enabled, if it's a normal
  // campaign it shouldnt allow the premium boosted posting only the api
  // posting". EXPLICIT REFUSAL — this fires only when THIS PATCH is turning
  // the rail ON (or re-affirming it while the window is still open;
  // `nextPremiumRail` is `undefined` once `railLocked`, so an already-
  // resolved row can never be "refused" by a caption edit that never touched
  // the toggle). No final campaign at all ⇒ nothing backs a boost either.
  if (
    nextPremiumRail === true &&
    finalCampaignFulfilment !== CAMPAIGN_FULFILMENT.BOOSTED
  ) {
    return NextResponse.json(
      {
        error:
          "Boosted posting is only on boosted UGC deals. Boost this UGC deal, or " +
          "turn off Boosted posting to post the normal way.",
        code: "PREMIUM_REQUIRES_BOOSTED_CAMPAIGN",
      },
      { status: 400 },
    );
  }

  // ─── Auto Feedback re-hold gate (Codex F2) ───────────────────────────────
  //
  // When a creator RE-QUEUES a post (reschedules a FAILED post, or re-queues a
  // REJECTED post via REJECTED → SCHEDULED), and the destination campaign still
  // force-enables brand approval, the post must RE-ENTER PENDING_APPROVAL — it
  // must NOT land at SCHEDULED and publish. A creator can never push their own
  // post past the brand's approval gate. The hold decision is made HERE by the
  // routing (postNeedsApproval), never by a user-supplied status (the user
  // matrix already blocks → PENDING_APPROVAL and PENDING_APPROVAL → SCHEDULED).
  //
  // The "final" campaign is the one being reassigned to (nextCampaignId) when
  // present, else the post's existing campaign. Detach (nextCampaignId === null)
  // means no campaign ⇒ never held. Fails closed: a campaign that can't be
  // loaded with brand.orgType routes to SCHEDULED (see lib/approval/gate.ts).
  const isRequeueToScheduled =
    isReschedule ||
    (nextStatus === "SCHEDULED" &&
      !isReschedule &&
      nextStatus !== post.status);
  // Bugbot (HIGH — "Campaign move bypasses approval"): the re-hold gate above
  // only fires on a FAILED reschedule or an explicit → SCHEDULED re-queue. But
  // a creator can also PATCH `campaignId` to MOVE an already-SCHEDULED post
  // onto a brand campaign that force-enables approval WITHOUT touching status
  // or scheduledAt. Without this branch the post stays SCHEDULED, its existing
  // publish job keeps running, and it publishes past the brand's gate. Treat a
  // campaign change on a holdable post as a re-hold trigger too. PENDING_APPROVAL
  // is included because a held post re-pointed at another approval campaign must
  // stay held (and re-notify the new destination). Only an actual campaign
  // change counts — `nextCampaignId === post.campaignId` is a no-op, and a
  // detach (`null`) drops the post out of every campaign so it can't be held.
  const isCampaignMoveWhileHoldable =
    nextCampaignId !== undefined &&
    nextCampaignId !== null &&
    nextCampaignId !== post.campaignId &&
    (post.status === "SCHEDULED" || post.status === "PENDING_APPROVAL");
  // ─── BLANK-DRAFT FINALIZE — the third hold trigger ────────────────────────
  //
  // `PLANNER_OPTIMISTIC_DRAFTS` defaults ON (lib/feature-flags.ts), so the
  // planner's "+ Add" pre-creates a SCHEDULED, videoless, TARGETLESS row and
  // the composer finalizes it with a PATCH carrying `postToAccountIds`. That
  // request matches NEITHER branch above — it is not a FAILED reschedule, not
  // an explicit → SCHEDULED status change, and not a campaign move — so
  // without this the approval gate never ran on the Auto Poster's PRIMARY
  // compose path and the toggle would appear to do nothing for most posts.
  //
  // "First targets on a draft" is the precise shape: zero existing targets AND
  // no publish job. Both are true only before a row has ever been finalized, so
  // this can never re-fire on an ordinary retarget edit of a live post. The
  // count runs only when targets are actually being written, so an unrelated
  // PATCH (caption autosave, sortOrder) costs no extra query.
  const isDraftFinalize =
    postToAccountIds !== undefined &&
    post.status === "SCHEDULED" &&
    post.publishJobId == null &&
    (await prisma.postTarget.count({ where: { scheduledPostId: id } })) === 0;

  // ═══ HYPER CREDITS — THE PROMOTION CHARGE (owner spec Q1/Q3/Q6) ═══════════
  //
  // The `canCreatePost` gate further up has enforced the OLD daily quota on
  // draft→real promotion since long before credits existed. This is the same
  // event seen by the NEW metering system, and it has to live in this handler
  // for the same reason: a videoless shell becoming a publishable post is a row
  // UPDATE, so it reaches no row-CREATION hook and the create-time charge in
  // `lib/scheduling/hooks.ts` structurally cannot see it. See `PROMOTION_SEAM`
  // there. `app/api/posts/draft/route.ts:113-117` claimed the old quota was
  // "enforced via PATCH /api/posts/[id]" and no such call ever existed, so this
  // transition was free under BOTH regimes.
  //
  // ─── PLACEMENT: STILL BEFORE EVERY WRITE ────────────────────────────────
  // Nothing in this handler has been persisted at this point — the parent write
  // is ~800 lines below. A refusal therefore answers 402 having changed NOTHING,
  // so the row stays exactly as unpublishable as it already was and cannot be
  // picked up by `recoverOverdueScheduledPosts` and published for free. Placing
  // the charge next to the `publishJobId` mint at the bottom of the handler
  // would leave a refused post already carrying its new video and targets,
  // which that sweep WOULD eventually re-enqueue.
  //
  // It sits here rather than beside the quota gate purely to REUSE
  // `isDraftFinalize` (computed directly above): "first targets on a draft" is
  // already this route's tested name for one of the two promotion shapes, and
  // its `postTarget.count` is already paid for.
  //
  // ─── THE PREDICATE: A TRANSITION, NOT A STATE ───────────────────────────
  // Deliberately narrow. It fires on the two shapes that actually promote a row
  // and on nothing else, so ordinary edits — caption autosave, reorder,
  // reschedule, retarget — never touch the credit path:
  //
  // ⛔ "APPROVE/RELEASE" USED TO BE ON THAT LIST, AND IT WAS THE BUG (2026-08-12).
  // A premium post held for approval is not charged at creation (it has no rail
  // yet), so "release never touches the credit path" meant the partner delivered
  // it for nothing, permanently. The release-from-hold block further down now
  // takes the charge inside its own locked transaction. This predicate stays
  // exactly as narrow as it was, because a release is not a PROMOTION — it is a
  // second, independent moment at which a rail is chosen.
  //
  //   isDraftFinalize  a SCHEDULED, never-enqueued row receiving its FIRST
  //                    targets. Covers `EDIT_REQUEST_DELIVERY`, which lands
  //                    WITH a video and no targets and whose 1 POST credit
  //                    lib/scheduling/types.ts:64-75 says falls due at exactly
  //                    this moment (the 4 EDIT credits were taken at submission).
  //   gainsVideo       a `CREATOR_DRAFT` shell (null videoId) receiving one, on
  //                    a row that already has targets. Same condition as the
  //                    quota gate above, so the extra count runs only on that
  //                    path.
  //
  // `publishJobId == null` on both makes this fire at most once in a post's
  // life. Correctness does not rest on the predicate being tight, only on it
  // being a superset of the real transition: the debit is keyed on
  // `scheduledPostChargeKey(post.id)`, so a post that already paid at creation
  // replays as an ack and is never charged twice.
  //
  // Tutorial posts are excluded for the same reason the quota gate excludes
  // them — demo rows must never become real posts.
  // ═══ ⛔ OWNERSHIP IS VALIDATED **BEFORE** THE CHARGE, NOT 750 LINES AFTER IT ═
  //
  // `postToAccountIds` is `z.array(z.string()).min(1).optional()` — no `max()`,
  // no ownership constraint — and the promotion charge below prices from its
  // LENGTH. While this check lived down at the retarget block, a PATCH carrying
  // `premiumRail: true` and N bogus or unowned account ids:
  //
  //   1. priced the premium post at N × 0.5 credits;
  //   2. committed that debit (the promotion charge opens its OWN transaction —
  //      there is no `tx` to ride at this point in the handler);
  //   3. THEN reached this validation and answered 400.
  //
  // Nothing refunded it: `refundUnplaceableScheduledPost` fires on the enqueue
  // seam, which this path never reaches. The attacker-controlled version is the
  // loud one, but the SAME shape strands a real creator's credits on any
  // legitimate 400 here (an account revoked in another tab), which is why the
  // fix is to move the validation rather than to bound the array.
  //
  // Hoisted whole, and its result is threaded down to the retarget block rather
  // than re-read, so the ids that were PRICED are byte-for-byte the ids that get
  // WRITTEN. A pure read with no side effects, so moving it earlier changes
  // nothing else: an unowned id now 400s before any credit table is touched.
  const ownedAccountsForRetarget = postToAccountIds
    ? await prisma.connectedAccount.findMany({
        where: { id: { in: postToAccountIds }, userId: userId! },
        select: { id: true, platform: true, username: true },
      })
    : null;
  if (
    ownedAccountsForRetarget &&
    ownedAccountsForRetarget.length !== postToAccountIds!.length
  ) {
    return NextResponse.json({ error: "One or more accounts not found" }, { status: 400 });
  }

  // ⛳ HOISTED ABOVE THE PROMOTION CHARGE (2026-08-13). This gate used to sit
  // ~200 lines BELOW the charge, so the charge could not know whether the post
  // it was billing was about to be parked at PENDING_APPROVAL. See the
  // `willPublish` argument on `promotionDestination` / `promotionIntent` below,
  // and `isChargeableScheduleIntent`s docblock (lib/scheduling/hooks.ts ~318),
  // which names the two harms that ordering caused. It is a PURE READ (one
  // `campaign.findUnique`) whose every input is resolved above this point, so
  // moving it earlier changes nothing but what the charge can see.
  // ─── CREATOR FLAG RAISE — the fourth hold trigger ─────────────────────────
  //
  // Owner bug 2026-07-30: #1198 shipped the creator "Require approval before
  // publishing" toggle, but the three triggers above are all about a post
  // ARRIVING somewhere (a re-queue, a campaign move, a draft being finalized).
  // None of them fires when the only thing that changed is the creator's
  // INTENT on a post that already exists. So flipping the toggle on a live
  // SCHEDULED post persisted the column (`baseUpdateData` below has always
  // written it) and changed nothing else: the row stayed SCHEDULED, its publish
  // job stayed queued, and the post's public review page kept reporting "No
  // approval needed". The toggle was inert exactly where a creator most expects
  // it to work.
  //
  // Shape: a RISING EDGE (null/false → true) on a HOLDABLE row. Both halves
  // matter. Requiring a rising edge makes a re-send of `true` on an
  // already-held post a no-op instead of a second demote + a second stale-job
  // sweep. Requiring `SCHEDULED` is what keeps this conservative — it is the
  // only status from which a hold is both meaningful and safe:
  //   - PENDING_APPROVAL is already held (and a brand-held row must not be
  //     re-held by a creator flag);
  //   - FAILED / REJECTED are not publishing, and their re-queue path already
  //     re-derives the hold from the persisted column via isRequeueToScheduled;
  //   - PUBLISHED / PUBLISHING / CANCELLED never reach here (the
  //     editable-statuses guard 409s them, because `nextCreatorRequireApproval`
  //     counts as `editsOtherFields`).
  // The hold DECISION itself is still made by the routing below via
  // `postNeedsApproval`, never by a user-supplied status — so `USER_TRANSITIONS`
  // stays untouched and a creator still cannot PATCH their way to
  // PENDING_APPROVAL directly.
  const isCreatorHoldRaiseWhileHoldable =
    nextCreatorRequireApproval === true &&
    post.creatorRequireApproval !== true &&
    post.status === "SCHEDULED";
  // ─── CAMPAIGN DETACH OFF A HELD ROW — the trigger-list gap ────────────────
  //
  // `isCampaignMoveWhileHoldable` above requires `nextCampaignId !== null`, so a
  // bare DETACH (`{ campaignId: null }`) off a PENDING_APPROVAL row matched NONE
  // of the four triggers: not a re-queue (no status in the body), not a draft
  // finalize or a flag raise (both require `post.status === "SCHEDULED"`), and
  // not a move (the destination is null). `reHoldForApproval` therefore kept its
  // `false` DEFAULT — never computed, not decided — while `releaseFromHold`
  // below reads it as though the gate had answered.
  //
  // For a BRAND-held row that default happens to be the right answer (detaching
  // drops the post out of every campaign, so no brand gate remains — the release
  // the block at `isCampaignChangeOffHeld` documents). For a row the CREATOR
  // held with their own toggle it was WRONG: `postNeedsApproval(null, { true })`
  // holds, but the un-run gate said release, so a creator detaching a campaign
  // silently cleared their own hold and left the contradictory tuple
  // `(SCHEDULED, creatorRequireApproval = true)` — the toggle defeated by an
  // edit that never mentioned it.
  //
  // Adding the detach shape to the trigger list makes the gate RUN on every
  // release candidate. It is a strict addition: when `nextCampaignId` is
  // non-null `isCampaignMoveWhileHoldable` already covered the same rows, so
  // only the detach case newly reaches the gate, and there the gate returns
  // exactly `post.creatorRequireApproval === true` — brand-held detaches still
  // release, byte for byte.
  //
  // `post.campaignId !== null` because a `null → null` write is a no-op that
  // `isCampaignChangeOffHeld` itself ignores (`nextCampaignId !== post.campaignId`).
  const isCampaignDetachOffHeld =
    post.status === "PENDING_APPROVAL" &&
    nextCampaignId === null &&
    post.campaignId !== null;
  let reHoldForApproval = false;
  // ─── THE EXIT COLUMN, for the two FORCED holds ────────────────────────────
  //
  // `true` ⇒ this write must persist `creatorRequireApproval: true`.
  //
  // A forced hold parks the post at PENDING_APPROVAL whatever the campaign
  // says, so the campaign can no longer be relied on to provide the way OUT.
  // Exactly one of two things must be true of every held row:
  //   - a BRAND genuinely gates it → the brand's /approve is the exit, and
  //     writing the creator column would be a second door onto the brand's
  //     queue. Write nothing.
  //   - otherwise → the creator's own POST /api/posts/[id]/self-approve is the
  //     only exit, and it 404s on `creatorRequireApproval !== true`. That null
  //     flag IS the stranded shape. Write `true`.
  //
  // The brand test below reads RAW COLUMNS (brandId / requireApproval /
  // approvalMode), matching /self-approve's rule 3 and the PATCH release path
  // verbatim — NOT `isBrandSponsoredCampaign`, which returns false when
  // `brand.orgType` was not selected. That is the right failure direction for a
  // HOLD decision and the wrong one for deciding who may RELEASE, and the two
  // predicates must agree or a row lands where neither door opens.
  let forcedCreatorHold = false;
  if (
    isRequeueToScheduled ||
    isCampaignMoveWhileHoldable ||
    isCampaignDetachOffHeld ||
    isDraftFinalize ||
    isCreatorHoldRaiseWhileHoldable ||
    forcesReviewHold
  ) {
    const finalCampaignId =
      nextCampaignId !== undefined ? nextCampaignId : post.campaignId;
    // The per-post creator intent for THIS write: the value the composer just
    // sent, else the one already on the row. Reading the row back matters for
    // the re-queue paths — a self-held post that was rejected and re-queued
    // must NOT silently un-hold just because the client omitted the field.
    const creatorIntent = {
      // A forced hold asserts the creator intent rather than reading it: the
      // client's flag (or its absence) must not be able to decide whether a
      // resubmitted or superseded post is reviewed again.
      creatorRequireApproval: forcesReviewHold
        ? true
        : (nextCreatorRequireApproval ?? post.creatorRequireApproval),
    };
    /** Does a BRAND currently own the gate on the post's FINAL campaign? */
    let brandOwnsGate = false;
    if (finalCampaignId) {
      const finalCampaign = await prisma.campaign.findUnique({
        where: { id: finalCampaignId },
        select: {
          id: true,
          brandId: true,
          requireApproval: true,
          approvalMode: true,
          brand: { select: { orgType: true } },
        },
      });
      reHoldForApproval = postNeedsApproval(finalCampaign, creatorIntent);
      brandOwnsGate =
        finalCampaign?.brandId != null &&
        finalCampaign.requireApproval === true &&
        finalCampaign.approvalMode !== "NONE";
    } else {
      // No campaign at all (never had one, or an explicit detach). The brand
      // branch cannot apply; the creator self-hold still can.
      reHoldForApproval = postNeedsApproval(null, creatorIntent);
    }
    if (forcesReviewHold) {
      // UNCONDITIONAL. `postNeedsApproval` answers "does this campaign's policy
      // require a hold", which is a different question from the one being asked
      // here — a denied post being resubmitted, or an approved one whose video
      // was swapped, needs a human to look again REGARDLESS of policy. Note the
      // gate can genuinely return false for both forced cases (an own campaign
      // with the creator flag null, or a brand campaign with approval switched
      // off), which is exactly the hole this closes.
      reHoldForApproval = true;
      forcedCreatorHold = !brandOwnsGate;
    }
  }

  const gainsVideo = videoId != null && post.videoId == null;
  // ⛳ THE PROMOTION CHARGE'S PER-PLATFORM UNIT COUNT (2026-08-12). Only
  // evaluated when `gainsVideo` is true — same laziness as before, just with
  // the count captured instead of discarded, so `promotesToPublishable` and
  // the debit below read the SAME query result rather than two.
  const gainsVideoTargetCount = gainsVideo
    ? await prisma.postTarget.count({ where: { scheduledPostId: id } })
    : 0;
  const promotesToPublishable =
    !isExistingTutorialPost &&
    post.publishJobId == null &&
    effectiveVideoId != null &&
    (isDraftFinalize || (gainsVideo && gainsVideoTargetCount > 0));

  // ═══ ⛳ A LAPSED TRIAL MAY NOT PROMOTE. FILED 2026-08-31, CLOSED HERE. ═════
  //
  // The last trial leak. Every OTHER door a row can become publishable through
  // already asks: `POST /api/posts` and the `videoId && !post.videoId` branch
  // ~400 lines above both call `canCreatePost`; `POST /api/posts/batch-plan`
  // was gated the same day. But a BATCH-PLANNED row arrives WITH its video, so
  // that branch never fires for it — and this seam, which writes the targets,
  // charges the credits and enqueues the publish, asked NOTHING. "Plan the rows
  // during the trial, publish them forever after it lapses" was the hole.
  //
  // ⛔ IT SITS HERE, ABOVE THE RAIL STAMP AND FAR ABOVE THE DEBIT. Everything
  // below this line is a side effect: the premium-rail stamp, the
  // `PREMIUM_POST` charge, the enqueue. A refused creator must never be charged
  // first — the same ordering the rail-mismatch refusal directly below was
  // placed for.
  //
  // ⛔ WHY `needsTrialDecision`, NOT `canCreatePost`. Same predicate, same
  // single authority (lib/trial-gate.ts), so no second trial rule is spelled
  // here. What is deliberately NOT reused is `canCreatePost`'s BOOLEAN, which
  // folds the trial rule together with the FREE DAY CAP: a paying creator who
  // has merely hit today's quota gets that cap's own answer from the gate ~400
  // lines above, and must not be told to pick a plan by this one.
  //
  // A LIVE trial promotes and publishes freely — that is the whole trial.
  const promotionOwner = promotesToPublishable ? await requestOwner() : null;
  if (
    promotionOwner &&
    promotionOwner.adminRole !== "ADMIN" &&
    needsTrialDecision(promotionOwner)
  ) {
    return NextResponse.json(
      { error: trialEndedReason(), upgradeRequired: true },
      { status: 403 },
    );
  }

  // The platform count this promotion is priced at. There are exactly TWO
  // admissible sources, and `premiumPostUnitCount` (lib/scheduling/hooks.ts
  // ~564) names both: the caller's OWN validated set, or a count read INSIDE
  // the charge's transaction. This picks between them and never invents a
  // third.
  //
  // ⛳ THE OWNERSHIP-VALIDATED SET, NEVER THE RAW REQUEST. `ownedAccountsForRetarget`
  // is the result of the `userId`-scoped `findMany` above, so its length counts
  // only accounts this creator actually owns — and it is the SAME list the
  // `PostTarget` rows are built from further down. Pricing from
  // `postToAccountIds.length` (the raw, unbounded, unowned-tolerant request
  // array) is what made the debit attacker-controlled. The length is exact by
  // then: the check directly above 400s unless every requested id resolved.
  //
  // ⛔ AND IT IS THE SET THIS REQUEST IS ABOUT TO **WRITE**, NOT THE ONE IT IS
  // ABOUT TO THROW AWAY (2026-08-14 — MONEY, AND NO RACE IS NEEDED TO SEE IT).
  // This used to read `gainsVideoTargetCount` — an UNFENCED `postTarget.count`
  // of the row's OLD targets — whenever `isDraftFinalize` was false. But
  // `isDraftFinalize` requires ZERO existing targets, so the ordinary composer
  // PATCH that carries BOTH a `videoId` (→ `gainsVideo`) and `postToAccountIds`
  // took that branch and priced the targets the retarget block ~1,000 lines
  // below was about to DELETE. A one-target shell finalized onto four platforms
  // billed 0.5 credits and handed four platforms to the partner: 1.5 credits
  // short, ~$0.60 of partner cost unbilled, every time.
  //
  // Passing that stale number as `intent.targetCount` also defeated the fence on
  // purpose — an explicit count short-circuits the in-transaction read that
  // exists so the price and the delivery cannot disagree. So when this request
  // writes no target set of its own it now passes NOTHING and lets the seam read
  // the count under the row lock (see the transaction on the charge below).
  // Billable Boosted targets (every platform, Snapchat included), the same count POST /api/posts charges.
  const promotionTargetCount = ownedAccountsForRetarget ? billableBoostedTargetCount(ownedAccountsForRetarget.map((a) => a.platform)) : undefined;

  // ⛳ THE RAIL AT FINALIZE — THE SAME ONE DERIVATION `POST /api/posts` USES.
  //
  // ═══ THIS BRANCH FORCED `true` FROM 2026-08-15 TO 2026-08-30 ══════════════
  // It read "A missing or leftover-false request field must not win — routing
  // already follows the campaign", which was correct while a boosted deal had
  // exactly one rail. SUPERSEDED by the owner on 2026-08-29: *"for boosted
  // camapigns they should be able to post normally with api or boosted, with
  // boosted posting being defualt on toggle"*.
  //
  // ⚠️ AND IT IS THE PATH MOST POSTS TAKE. `PLANNER_OPTIMISTIC_DRAFTS` defaults
  // ON, so both compose surfaces FINALIZE a pre-created draft with a PATCH.
  // Forcing `true` here made the new per-post toggle a control that changed
  // nothing and charged anyway — the exact "wired into only one of the two
  // verbs" trap this route's `premiumRail` docblock already warns about.
  //
  // `stampPremiumRail` is that docblock's own answer: `boosted && (requested ??
  // true)`. An ABSENT field still means "follow the campaign" (so a caption
  // autosave, a drag-reschedule, and every caller not taught the toggle keep
  // today's behaviour exactly); only an EXPLICIT `false` leaves the rail.
  // Un-boosting an ALREADY-STAMPED row stays the 409 above.
  if (promotesToPublishable && !railLocked) {
    const campaignIdForStamp =
      nextCampaignId !== undefined ? nextCampaignId : post.campaignId;
    const campaignBoostedForStamp =
      finalCampaignFulfilment != null
        ? finalCampaignFulfilment === CAMPAIGN_FULFILMENT.BOOSTED
        : await loadCampaignBoosted(campaignIdForStamp);
    if (campaignBoostedForStamp) {
      const stamped = stampPremiumRail(
        campaignBoostedForStamp,
        requestedPremiumRail,
      );
      nextPremiumRail = stamped;
      effectivePremiumRail = stamped;
    }
  }

  // ═══ ⛳ SWELLO'S POSTING WINDOW AND SPACING (incident 2026-10-04) ═════════
  // A boosted post Swello would refuse or question (`outside_posting_window`,
  // `posts_too_close`) is refused here, with the next allowed slot. Judged
  // against the FINAL rail (after the campaign re-stamp directly above) when
  // this request sets the time, puts the post on the boosted rail, or changes
  // the accounts, and never on a cancel. The 3-hour lead rule still applies;
  // the unfreeze-after-slot ruling is untouched (it only lifts the freeze).
  // Checked here, before any write or charge, for a fast answer, then again
  // under BOOSTED_SLOT_LOCK inside every write transaction that sets the time
  // or the targets.
  const boostedSlot =
    effectivePremiumRail &&
    !cancelsPost &&
    !["PUBLISHING", "PUBLISHED", "PARTIALLY_PUBLISHED", "CANCELLED", "REJECTED"].includes(post.status) &&
    (newDate !== undefined || post.premiumRail !== true || postToAccountIds !== undefined)
      ? {
          connectedAccountIds:
            postToAccountIds ??
            (await prisma.postTarget.findMany({ where: { scheduledPostId: id }, select: { connectedAccountId: true } })).map((t) => t.connectedAccountId),
          scheduledAt: newDate ?? post.scheduledAt,
          excludePostId: id,
          limits: await getBoostedLimits(),
        }
      : null;
  // ⛳ A TOO-SOON BOOSTED RELEASE FROM HOLD, judged before any write. Dropping
  // the hold on a held post whose slot has passed re-times it to now + 5 min
  // (the release block far below); a slot under 3 hours away keeps its time.
  // On the boosted rail both are inside the lead Swello needs, so the post was
  // released into a certain FAIL (B1, owner 2026-10-16: "I already approved it
  // but it went back into this state"). The release is refused HERE, with the
  // next slot that clears every rule, and nothing (hold, flag, campaign,
  // charge) is written. Same predicate as `releaseFromHold` below, read from
  // inputs that are final at this line.
  // ⛳ A HELD BOOSTED POST NEEDS 4 HOURS (lead-time.ts heldBoostedLeadRefusal),
  // judged here because `reHoldForApproval` is final at this line and nothing
  // is written, sent or charged yet. Judged: the new time of a post that stays
  // or becomes held, and the existing time of one this request newly holds
  // (draft finalize, toggle ON, re-queue, campaign move) or flips to Boosted.
  // A caption edit on a post already held is not judged.
  const releasesHold =
    (nextCampaignId !== undefined && nextCampaignId !== post.campaignId) ||
    (post.creatorRequireApproval === true && nextCreatorRequireApproval === false);
  const heldAfterWrite = reHoldForApproval || (post.status === "PENDING_APPROVAL" && !releasesHold);
  const heldJudgedAt =
    newDate ??
    ((reHoldForApproval && post.status !== "PENDING_APPROVAL") || railFlippingToBoosted ? post.scheduledAt : undefined);
  const heldTooSoon =
    effectivePremiumRail && heldAfterWrite && heldJudgedAt
      ? heldBoostedLeadRefusal(heldJudgedAt.getTime(), Date.now())
      : null;
  if (heldTooSoon) return NextResponse.json(heldTooSoon, { status: 400 });
  const releaseAt = newDate ?? post.scheduledAt;
  const releasesBoostedPastDue =
    effectivePremiumRail &&
    post.status === "PENDING_APPROVAL" &&
    !reHoldForApproval &&
    ((nextCampaignId !== undefined && nextCampaignId !== post.campaignId) ||
      (post.creatorRequireApproval === true && nextCreatorRequireApproval === false)) &&
    !isPostingPaused() &&
    Boolean(videoId ?? post.videoId) &&
    releaseAt.getTime() - Date.now() < BOOSTED_PIPELINE_MIN_LEAD_MS;
  if (releasesBoostedPastDue) {
    const nowMs = Date.now();
    const lead = scheduleLeadTime({ boosted: true });
    const earliest = new Date(earliestScheduleMs(lead, nowMs));
    const next = await checkBoostedSlot({
      connectedAccountIds:
        postToAccountIds ??
        (await prisma.postTarget.findMany({ where: { scheduledPostId: id }, select: { connectedAccountId: true } })).map((t) => t.connectedAccountId),
      scheduledAt: earliest,
      excludePostId: id,
      limits: boostedSlot?.limits ?? (await getBoostedLimits()),
    });
    return NextResponse.json(
      {
        error: releaseAt.getTime() <= nowMs
          ? `This boosted post's time has passed, so releasing it would send it now. ${leadTimeRefusal(lead, nowMs)} Pick a new time, then release it.`
          : `This boosted post is due in under 3 hours, so releasing it now would miss the posting partner. ${leadTimeRefusal(lead, nowMs)} Pick a new time, then release it.`,
        code: "BOOSTED_MIN_LEAD_TIME",
        earliestAt: earliest.toISOString(),
        nextAllowedAt: next?.nextAllowedAt ?? earliest.toISOString(),
      },
      { status: 400 },
    );
  }
  if (boostedSlot) {
    const problem = await checkBoostedSlot(boostedSlot);
    if (problem) {
      const refusal = new BoostedSlotRefusal(problem);
      return NextResponse.json(refusal.body(), { status: refusal.status });
    }
  }

  // ⛳ THE TARGETS MUST BE ON THE STAMPED RAIL — see
  // lib/connected-account/rail-mismatch.ts for why, and the twin guard in
  // POST /api/posts. `ownedAccountsForRetarget` is resolved by OWNERSHIP ONLY.
  //
  // ⚠️ IT SITS HERE, NOT BESIDE THAT QUERY, FOR TWO REASONS: the rail is not
  // final until the stamp block directly above has run, and the promotion
  // charge is directly below — the refusal must land BEFORE any credit is
  // debited, the same ordering the ownership check itself was hoisted for.
  if (ownedAccountsForRetarget) {
    const onRailIds = new Set(
      (
        await prisma.connectedAccount.findMany({
          where: {
            id: { in: postToAccountIds! },
            userId: userId!,
            ...sameRailWhere(!effectivePremiumRail),
          },
          select: { id: true },
        })
      ).map((a) => a.id),
    );
    if (onRailIds.size !== ownedAccountsForRetarget.length) {
      // MIXED refuses whole — silently dropping the off-rail half would
      // publish to fewer places than the creator chose.
      return NextResponse.json(
        railMismatchRefusal(
          effectivePremiumRail,
          ownedAccountsForRetarget.filter((a) => !onRailIds.has(a.id)),
        ),
        { status: 400 },
      );
    }
  }

  // ⛳ ONE RESOLUTION FOR THE PROMOTION: THE RAIL *AND* ITS PRICE.
  //
  // The promotion charge used to re-derive premium-ness inside the seam, from
  // its own plan read and its own `campaignBoosted` read, while
  // `resolvePublishDestination` — the function that decides where the post
  // actually goes — derived it separately further down the same handler. This
  // resolves it ONCE and hands the verdict to the charge, so a campaign
  // un-boosted mid-request can no longer route one way and bill the other.
  //
  // Resolved only when something is actually being promoted: an ordinary
  // caption edit must not pay for a `campaign` lookup.
  const promotionDestination = promotesToPublishable
    ? await resolvePublishDestination({
        origin: "CREATOR_DRAFT",
        userId: post.userId,
        hasVideo: true,
        // ⛳ NOT A HARDCODED `true` ANY MORE — see `promotionIntent.willPublish`
        // below. The destination and the charge must answer "is a rail being
        // chosen for this post RIGHT NOW" with the SAME value, or a held post
        // routes one way and bills the other.
        willPublish: !reHoldForApproval,
        premiumRail: effectivePremiumRail,
        campaignId:
          nextCampaignId !== undefined ? nextCampaignId : post.campaignId,
        plan: await requestEffectivePlan(),
      })
    : "PUBLISH_QUEUE";

  if (promotesToPublishable) {
    try {
      // ⛳ HOISTED OUT OF THE CALL so the compensation can be posted against the
      // IDENTICAL intent the charge was posted against.
      // `refundUnplaceableScheduledPost` mirrors the charge's gates (rail,
      // shape, plan), and re-typing them from a second read could decline to
      // refund a debit that DID commit — the third split
      // `resolvePublishDestination`'s docblock enumerates. Annotated rather than
      // inferred: out of argument position the literal loses its contextual
      // type and `origin: string` no longer satisfies `ScheduleOrigin`.
      const promotionIntent: ScheduleIntent = {
        // Names the SEAM (a draft-shaped row being finalized), not the row's
        // birth origin — which this handler does not know and does not need
        // to. Origin is deliberately NOT consulted by the publish seam's
        // charge decision; it reaches only the ledger memo and the 402 below.
        origin: "CREATOR_DRAFT",
        // The ROW OWNER, not the acting session user. They are the same here
        // (the `findFirst` at the top matches on `userId`), but the credit
        // belongs to whoever owns the post.
        userId: post.userId,
        // ⛳ THE FINAL campaign — `nextCampaignId` when THIS request is also
        // reassigning it, else the row's own. Using `post.campaignId`
        // unconditionally here (the pre-2026-08-12 shape) would charge/route
        // a simultaneous campaign move against the OLD campaign's boost
        // status instead of the one the post is actually about to belong to.
        campaignId:
          nextCampaignId !== undefined ? nextCampaignId : post.campaignId,
        hasVideo: true,
        hasTargets: true,
        // ⛳ PER-PLATFORM PRICING (2026-08-12) — see `promotionTargetCount`
        // above. Without this the promotion charge would default to 1
        // credit regardless of how many platforms the row actually targets.
        // `undefined` when this request writes no target set of its own, which
        // routes the count to the fenced in-transaction read instead.
        targetCount: promotionTargetCount,
        // ⛳ THE HOLD, AND IT IS WHY THIS CHARGE IS NOT ALWAYS TAKEN HERE
        // (2026-08-13). This was a hardcoded `true` while `reHoldForApproval`
        // was still ~200 lines BELOW it, so an approval-gated premium finalize
        // was DEBITED, landed PENDING_APPROVAL with no rail, and had its
        // settlement suppressed by `legitimatelyDeferred` — then lost the money
        // either way the hold resolved:
        //   · the brand REJECTS → the reject branch writes only
        //     `{ status: "REJECTED" }`; no refund path exists for a scheduled
        //     post outside `refundUnplaceableScheduledPost`. Paid for nothing.
        //   · the brand APPROVES after the campaign is un-boosted or the plan
        //     lapses → the destination resolves `PUBLISH_QUEUE`, and
        //     `recordScheduledPostPublishable` returns at its FIRST line
        //     without charging AND without refunding. Paid premium, got free.
        // `isChargeableScheduleIntent`s docblock (lib/scheduling/hooks.ts ~318)
        // names both of those as the reason `willPublish` exists at all, and
        // `POST /api/posts` has always passed `willPublish: !needsApproval`
        // (app/api/posts/route.ts:686) — the identical business event was free
        // there and billed here. A held post has no destination yet; it pays at
        // `handleApprovalDecision` (lib/messaging/index.ts ~726), which resolves
        // the rail from what is true THEN and charges NET under `FOR UPDATE`.
        willPublish: !reHoldForApproval,
        // ⛳ THE RAIL, AND IT IS WHAT MAKES THIS CHARGE NON-ZERO AT ALL.
        //
        // Until this line the intent omitted `premiumRail`, so
        // `isPremiumRailIntent` was false for every promotion and this whole
        // block charged NOTHING — correct while no UI could opt in, and a
        // free partner rail the moment one could. `effectivePremiumRail` is
        // the post-write value (this request's flag when the window is still
        // open, else the row's), so the request that OPTS IN is the request
        // that pays.
        //
        // The eligibility and Sheet-availability halves are NOT re-derived
        // here — `recordScheduledPostPublishable` resolves the effective plan
        // itself and routes through `resolvePublishRouting`, the same
        // predicate the DESTINATION uses. A downgraded opt-in therefore
        // costs nothing here AND lands on the publish queue there, which is
        // the invariant that stops a creator paying for a rail they did not
        // get.
        premiumRail: effectivePremiumRail,
        // ⛳ THE ONE DECISION. Supplying it stops this charge and the two
        // `resolvePublishDestination` calls further down this same handler
        // from each reading the plan independently — see
        // `requestEffectivePlan` at the top of `patchHandler`.
        plan: await requestEffectivePlan(),
      };
      // ⛳ THE CHARGE RIDES A TRANSACTION, UNDER THE ROW LOCK (2026-08-14).
      //
      // Without a `tx` and without a `targetCount`, `premiumPostUnitCount`
      // fails CLOSED — it refuses to price a premium post from a count it
      // cannot fence to the delivery. That is the contract, and this is the
      // side of it this call site owes: the count is read inside the same
      // transaction the debit commits in, holding the SAME `FOR UPDATE` lock
      // the retarget block takes, so a concurrent retarget lands entirely
      // before the price or entirely after it.
      //
      // ⚠️ THE `tx` GOES ON THE CHARGE'S COPY ONLY. `promotionIntent` stays
      // transaction-free because `refundIfUnplaced` below is posted against it
      // AFTER this transaction has committed — a dead handle there would break
      // the compensation. Nothing else about the intent differs, so the refund
      // still mirrors the charge's gates exactly (rail, shape, plan).
      const { charged } = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "ScheduledPost" WHERE "id" = ${id} FOR UPDATE`;
        const owner = await tx.scheduledPost.findUnique({ where: { id }, select: { publishTransport: true } });
        if (!owner || owner.publishTransport !== null) throw new PostTransportOwnedError();
        // New explicit consent is validated and saved by the later atomic
        // target transaction; its debit belongs to Swello authorization.
        const requestedDefaults = Object.values(tiktokSettings ?? {}).some(usesSwelloTikTokDefaults) || Object.values(youtubeSettings ?? {}).some(usesSwelloYouTubeDefaults) || Object.values(instagramSettings ?? {}).some(usesSwelloInstagram);
        const existingDefaults = await tx.postTarget.findMany({ where: { scheduledPostId: id, ...explicitSwelloIntentWhere }, select: { connectedAccountId: true } });
        const retainedDefaults = existingDefaults.some(target => (!postToAccountIds || postToAccountIds.includes(target.connectedAccountId)) && !tiktokSettings?.[target.connectedAccountId] && !youtubeSettings?.[target.connectedAccountId] && !instagramSettings?.[target.connectedAccountId]);
        if (effectivePremiumRail || requestedDefaults || retainedDefaults) return { charged: false };
        return recordScheduledPostPublishable(
          { ...promotionIntent, tx },
          id,
          // ⛳ THE RESOLVED RAIL — see `promotionDestination` above. The seam no
          // longer decides this for itself.
          promotionDestination,
        );
      });
      // ⛳ ARM THE COMPENSATION — see `PromotionChargeReceipt` at the top of
      // this file. From here to the handoff marker ~1,900 lines below, ANY
      // non-2xx exit (or throw) hands the credits back, and only if the row
      // reached no rail. `charged` is what keeps this honest: an "already paid"
      // no-op must never arm it, or a failure here would refund a debit an
      // EARLIER, still-live delivery is carrying.
      if (charged) {
        receipt.refundIfUnplaced = () =>
          refundUnplaceableScheduledPost(promotionIntent, id, promotionDestination);
      }
    } catch (err) {
      // Owner spec Q6: block, and hand the UI every number the buy-top-ups
      // upsell needs as typed fields. Same shape as POST /api/posts.
      if (isScheduleCreditsRefusedError(err)) {
        return NextResponse.json(
          {
            error: err.message,
            reason: err.reason,
            requiredCredits: err.requiredCredits,
            balanceCredits: err.balanceCredits,
            shortfallCredits: err.shortfallCredits,
            buyCreditsUrl: "/pricing",
          },
          { status: 402 },
        );
      }
      throw err;
    }
  }

  // Bugbot (MEDIUM — "Campaign move leaves held posts stuck"): the SYMMETRIC
  // case of the re-hold gate. A creator can MOVE an already-HELD post
  // (PENDING_APPROVAL) onto a campaign that NO LONGER needs approval — an own
  // campaign, a community campaign, a non-approval brand campaign — or DETACH it
  // entirely (campaignId → null). The re-hold branches above only ever PIN to
  // PENDING_APPROVAL; nothing here clears the hold, so the post stays
  // PENDING_APPROVAL with PENDING_APPROVAL targets, no brand approve path (the
  // new campaign isn't approval-managed), and no publish job → permanently
  // stuck unless the creator cancels. RELEASE it: the post must drop back to
  // SCHEDULED, its targets flip to SCHEDULED, and a publish job is enqueued
  // against its existing scheduledAt (mirroring the brand /approve release in
  // handleApprovalDecision — 5-min buffer if the scheduled time already passed).
  // Only fires on an ACTUAL campaign change/detach off a HELD post; a held post
  // moved onto another approval campaign is caught by reHoldForApproval above
  // and stays held, and a no-op campaignId write (=== post.campaignId) is
  // ignored. A bare edit that never touches campaignId leaves the hold intact.
  const isCampaignChangeOffHeld =
    post.status === "PENDING_APPROVAL" &&
    nextCampaignId !== undefined &&
    nextCampaignId !== post.campaignId;
  // ─── CREATOR FLAG DROP — the release counterpart of the fourth trigger ─────
  //
  // The symmetric half of `isCreatorHoldRaiseWhileHoldable`. A creator who held
  // their own post and then changes their mind turns the toggle back OFF; that
  // must RELEASE the post, not merely clear a column while the row sits held
  // forever. It is the same transition `POST /api/posts/[id]/self-approve`
  // performs, and it runs through the SAME locked release block below that a
  // campaign-move-off-approval already used — there is deliberately no second
  // implementation of "PENDING_APPROVAL → SCHEDULED + re-enqueue" added here.
  //
  // FALLING EDGE only (`true → false`), and only off a row the CREATOR held
  // (`post.creatorRequireApproval === true` — the same column /self-approve
  // requires). A post held by a BRAND carries that column null/false, so this
  // predicate cannot even see it.
  const isCreatorHoldDropOffHeld =
    post.status === "PENDING_APPROVAL" &&
    post.creatorRequireApproval === true &&
    nextCreatorRequireApproval === false;
  // Belt AND braces, mirroring rule 3 of the /self-approve docblock: even for a
  // row that DOES carry the creator flag, refuse if the campaign it will sit on
  // after this write currently has a LIVE brand gate. A creator must never be
  // able to clear a brand's hold by unticking their own checkbox.
  //
  // Read RAW COLUMNS (`brandId`, `requireApproval`, `approvalMode`) rather than
  // `isBrandSponsoredCampaign`, for the reason that route spells out:
  // `isBrandSponsoredCampaign` needs `brand.orgType` loaded and returns false
  // when it is missing — the right failure direction for a HOLD decision and
  // the WRONG one for a RELEASE decision. Raw columns cannot be widened by a
  // forgotten select.
  //
  // This cannot strand a post. The gate's creator branch only holds when
  // `campaign == null || campaign.brandId == null`; this refuses only when
  // `brandId != null`. The two sets are disjoint, so hold-condition ≡
  // release-condition and every self-held post stays self-releasable. A row
  // that reaches the refusal gained its brand AFTER the hold — and in exactly
  // that case the brand's own /approve now matches on brandId and the post is
  // in the brand approval queue, so it still is not stuck.
  //
  // Runs BEFORE any write (the parent CAS is far below), so a refusal leaves
  // the hold, the targets, and the flag exactly as they were.
  if (isCreatorHoldDropOffHeld) {
    const gateCampaignId =
      nextCampaignId !== undefined ? nextCampaignId : post.campaignId;
    const gatingCampaign = gateCampaignId
      ? await prisma.campaign.findUnique({
          where: { id: gateCampaignId },
          select: { brandId: true, requireApproval: true, approvalMode: true },
        })
      : null;
    if (
      gatingCampaign?.brandId != null &&
      gatingCampaign.requireApproval === true &&
      gatingCampaign.approvalMode !== "NONE"
    ) {
      return NextResponse.json(
        {
          error:
            "This post is awaiting brand approval: only the brand can release it.",
        },
        { status: 403 },
      );
    }
  }
  const releaseFromHold =
    (isCampaignChangeOffHeld || isCreatorHoldDropOffHeld) && !reHoldForApproval;
  // The status the re-queue paths persist: PENDING_APPROVAL when the gate holds
  // it, else SCHEDULED. Used for BOTH the explicit REJECTED → SCHEDULED move and
  // the FAILED reschedule path so neither can publish past an approval gate.
  const requeueStatus: PostStatus = reHoldForApproval
    ? "PENDING_APPROVAL"
    : "SCHEDULED";

  // The SINGLE status the parent row will HOLD after this PATCH's write — the
  // one place the status-transition branches are resolved (later wins):
  // a validated caller status → FAILED-reschedule requeueStatus → campaign-move
  // re-hold. `undefined` means "leave post.status unchanged". NOTE: held-post
  // RELEASE is intentionally NOT resolved here (see the F5 note below) — it flips
  // to SCHEDULED inside its own locked transaction so status + fresh job commit
  // together and the row is never observable as (SCHEDULED, stale-job).
  // BOTH consumers read this one value: the parent write (baseUpdateData.status
  // below) AND the new target rows (targetRows.status in the retarget path), so
  // the parent and its targets can never be written to divergent statuses.
  let resolvedStatusUpdate: PostStatus | undefined;
  if (nextStatus && !isReschedule && nextStatus !== post.status) {
    resolvedStatusUpdate = nextStatus === "SCHEDULED" ? requeueStatus : nextStatus;
  }
  if (isReschedule) {
    resolvedStatusUpdate = requeueStatus;
  }
  if (isCampaignMoveWhileHoldable && reHoldForApproval && !isReschedule) {
    resolvedStatusUpdate = "PENDING_APPROVAL";
  }
  // Blank-draft finalize that the gate held: the row is SCHEDULED today (the
  // planner pre-created it that way), so nothing above would move it. Pin it to
  // PENDING_APPROVAL here — the retarget path's `targetRows.status` reads the
  // same resolvedStatus, so the new targets are born held too, and `canEnqueue`
  // is already gated on `!reHoldForApproval` so no publish job is minted.
  if (isDraftFinalize && reHoldForApproval && !isReschedule) {
    resolvedStatusUpdate = "PENDING_APPROVAL";
  }
  // Creator flag raised on a live SCHEDULED post: like the draft finalize, the
  // row is SCHEDULED today and nothing above would move it. Pin it here so the
  // locked re-hold block below demotes the targets and clears the LIVE publish
  // job under the parent lock — the one thing that must not be skipped, since a
  // row reading "Pending approval" while its publish job is still queued would
  // publish anyway.
  if (isCreatorHoldRaiseWhileHoldable && reHoldForApproval && !isReschedule) {
    resolvedStatusUpdate = "PENDING_APPROVAL";
  }
  // ─── THE TWO FORCED HOLDS — last, and they win ────────────────────────────
  //
  // A RESUBMIT off REJECTED, or a video swap that superseded an approval on a
  // SCHEDULED row. Neither is reachable by any branch above: the resubmit sends
  // no `status` at all (REJECTED → SCHEDULED is no longer in USER_TRANSITIONS),
  // and the swap is an ordinary field edit that moves no status.
  //
  // Written HERE rather than left to the gate for the same reason the two
  // branches above are: those rows are SCHEDULED/REJECTED today and nothing
  // else would move them. Pinning it here also feeds the retarget path's
  // `targetRows.status`, so new targets are born held, and `canEnqueue` is
  // gated on `!reHoldForApproval` so no publish job is minted. The locked
  // re-hold block below then demotes existing targets and clears any live
  // publish job under the parent lock — the step that must not be skipped for
  // the swap case, since the approved post still has a job queued.
  if (forcesReviewHold) {
    resolvedStatusUpdate = "PENDING_APPROVAL";
  }
  // Codex F5 (release gap): the held-post RELEASE deliberately does NOT flip the
  // parent status here. If it did, the #752 parent write would commit the row as
  // SCHEDULED while still carrying its stale pre-hold publishJobId (baseUpdateData
  // never touches publishJobId), and in the gap before the fresh job is minted a
  // retained old job could claim the now-SCHEDULED parent (the PENDING_APPROVAL
  // early-return no longer protects it). Instead the release flips status AND mints
  // the fresh job in ONE locked transaction below, so the row is never observable
  // as (SCHEDULED, stale-job). The parent write therefore leaves a release at
  // post.status (PENDING_APPROVAL) until that tx commits.
  const resolvedStatus: PostStatus = resolvedStatusUpdate ?? post.status;

  // ─── RESUBMIT CLEARS THE PRIOR DECISION ───────────────────────────────────
  //
  // Owner 2026-07-30: a denied post is fixed and "resubmit[ted] ... for review".
  // That re-queue is the REJECTED → SCHEDULED move already handled above; what
  // was missing is that it left the LAST decision on the row. Four columns
  // survived, and each one is a live lie about a post nobody has re-judged:
  //
  //   rejectionReason   — the creator's own UI (and BrandFeedbackCard, and the
  //                       campaign feedback feed) reads it as "this post was
  //                       rejected, and here is why";
  //   reviewFeedback    — echoed to the anonymous review page as
  //                       `submittedFeedback` whenever the stamp below says
  //                       PUBLIC_LINK, so the NEXT reviewer would open the link
  //                       and be shown the PREVIOUS reviewer's notes as if they
  //                       were their own;
  //   reviewDecidedVia  — the provenance the whole #1173 honesty story rests on.
  //   reviewDecidedAt     Left stamped, a resubmitted post that lands back at
  //                       PENDING_APPROVAL is carrying proof of a decision on a
  //                       video that decision was never about — and the moment
  //                       it reaches SCHEDULED again by ANY route it would read
  //                       as "Accepted" on the strength of a stamp belonging to
  //                       a superseded cut (see lib/review-link/decision-record).
  //
  // Clearing them is not a new convention: `handleApprovalDecision` already
  // nulls `rejectionReason` on its APPROVED arm for exactly this reason
  // ("feedback from a PREVIOUS reject → re-queue cycle can't linger"). This
  // applies the same rule to the re-queue itself and to the three columns that
  // arm the review surfaces.
  //
  // Scoped to a genuine re-queue OFF a decided row — never a bare edit. A
  // FAILED reschedule (`isReschedule`) also passes through `isRequeueToScheduled`
  // and is included deliberately: a FAILED row that was previously judged is in
  // the same position, and a row with no decision on it has all four columns
  // null already, so this is a no-op for it.
  //
  // The TOKEN is deliberately NOT touched here. Whether the link rotates is
  // `reviewLinkVideoId`'s job and its alone (lib/review-link/auto-mint.ts):
  // replace the video and the token rotates because the artefact genuinely
  // changed; resubmit the same cut and the URL the reviewer already holds keeps
  // working. Rotating on re-queue would break a link for a video that did not
  // change — and inventing a second rotation trigger next to that column is the
  // exact parallel mechanism its schema comment warns against.
  //
  // 2026-07-31: the REJECTED half of this is now reached through
  // `resubmitForReview` rather than `isRequeueToScheduled`, because REJECTED →
  // SCHEDULED is no longer a transition a user can ask for at all. The FAILED
  // reschedule arm is unchanged. `reviewDecidedVideoId` joins the cleared set —
  // leaving the anchor behind would let the NEXT resubmit be refused against a
  // decision that has already been wiped.
  const clearsPriorDecision =
    Boolean(resubmitForReview) ||
    (isRequeueToScheduled && post.status === "FAILED");

  // The base update payload — EVERYTHING the PATCH mutates EXCEPT scheduledAt.
  // scheduledAt is written per-path below so a VA-grid-managed reschedule can
  // SNAP it to the grid under the advisory lock (D1), while every other path
  // keeps writing the raw client time byte-for-byte.
  const baseUpdateData: Prisma.ScheduledPostUncheckedUpdateInput = {
    // Codex HIGH 4: use `!== undefined` so an explicit empty string
    // clears the description (matches the hashtags/script pattern
    // below). The truthy check would silently drop "" → keep prior.
    ...(description !== undefined ? { description } : {}),
    ...(hashtags !== undefined ? { hashtags: hashtags ?? null } : {}),
    ...(script !== undefined ? { script: script ?? null } : {}),
    // `!== undefined` (not truthy) so an explicit `videoId: null` persists
    // the detach — the truthy check used to silently drop it and leave the
    // prior videoId (and its live review link) attached. Matches the
    // description/hashtags/script/nextCampaignId pattern above.
    ...(videoId !== undefined ? { videoId } : {}),
    // "Keep my original": clear the editor's delivered cut so the row leaves
    // the delivered-but-not-accepted hold and publishes the creator's own
    // footage. The Video row itself is untouched; only the link is dropped.
    ...(editedVideoId !== undefined ? { editedVideoId: null } : {}),
    // Campaign reassignment — typically used by the blank-draft save
    // when the user picks a campaign in the slideout. Validate
    // ownership before writing (a crafted request must not bind one
    // user's post to another user's campaign).
    ...(nextCampaignId !== undefined ? { campaignId: nextCampaignId } : {}),
    // Per-post creator self-hold. Persisted so a later re-queue re-derives the
    // same hold decision from the row (see the gate block above). Only written
    // when the client actually sent it — an omitted field leaves the column
    // untouched rather than clearing a hold the composer set earlier.
    ...(nextCreatorRequireApproval !== undefined
      ? { creatorRequireApproval: nextCreatorRequireApproval }
      : {}),
    // ⛳ PERSIST THE RAIL. The four paths that later mint a publish job for this
    // row (brand approval, release-from-hold, reschedule, managed dispatch) all
    // re-resolve the destination FROM THE ROW and have no intent to read the
    // choice from — without the column an opted-in post would silently return
    // to the free API rail after the creator had already paid for the partner
    // one. Same reasoning as `buildCreateData` in POST /api/posts.
    //
    // `nextPremiumRail` is already `undefined` on a locked row and on a request
    // that did not mention the flag, so an omitted field leaves the column
    // exactly as it was rather than clearing an opt-in.
    //
    // ═══ ⛔ TURNING IT **ON** REQUIRES THIS REQUEST TO HAVE PAID FOR IT ══════
    // `railLocked` closes the window at the first `publishJobId` / `publishHandoff`,
    // which covers every row the pipeline actually leaves behind. It does NOT
    // cover a row that is SCHEDULED, has a video AND targets, and has no job —
    // there, `promotesToPublishable` is false (neither `isDraftFinalize`, which
    // needs zero targets, nor `gainsVideo`, which needs a null video), so a bare
    // `{ premiumRail: true }` PATCH would flip the column with NO charge, and the
    // next reschedule would re-resolve the destination from the row and hand the
    // post to the partner for free.
    //
    // So the rule is the invariant restated as a write condition: the flag may
    // only become `true` on a request that ALSO ran the promotion charge for it.
    // Both compose surfaces already satisfy it — they set the flag on the same
    // PATCH that finalizes the draft — so this costs the product nothing.
    // Turning it OFF stays unconditional: un-opting-in owes nobody anything, and
    // refunds nothing (see `alreadyChargedForPost` in lib/scheduling/hooks.ts).
    ...(nextPremiumRail !== undefined &&
    (nextPremiumRail === false || promotesToPublishable)
      ? { premiumRail: nextPremiumRail }
      : {}),
    // ─── The forced hold's EXIT column — deliberately AFTER the client's ────
    //
    // A forced hold (resubmit, or a video swap that superseded an approval)
    // parks the row at PENDING_APPROVAL, and a row parked there with this
    // column null is the STRANDED shape: /self-approve 404s on it and the PATCH
    // release path keys on the same column, so nobody can free it. Writing it
    // here — after, so it OVERRIDES a client that sent `false` in the same
    // request — is what makes "always lands at PENDING_APPROVAL" safe to say.
    //
    // Suppressed when a BRAND owns the gate (see `forcedCreatorHold`): there the
    // brand's /approve is the exit and this column would be a second door onto
    // the brand's queue.
    ...(forcedCreatorHold ? { creatorRequireApproval: true } : {}),
    // Manual status override from Stages planner — zod-restricted to
    // SCHEDULED / CANCELLED so users can't force PUBLISHED / PENDING_APPROVAL.
    // Reschedule path still sets status below; it takes precedence over a
    // passed-in status to avoid contradictory intents on the same request.
    // Transition rules are enforced above by isValidStatusTransition — only a
    // validated forward move reaches here. No-ops (from === to) are skipped to
    // avoid a pointless write + SSE fan-out.
    //
    // F2 re-hold: a REJECTED → SCHEDULED re-queue on an approval-required
    // campaign is rewritten to PENDING_APPROVAL (requeueStatus) so the creator
    // can't publish past the brand gate. Otherwise the user-supplied SCHEDULED
    // / CANCELLED is honoured verbatim.
    // Status transition — resolved ONCE above into resolvedStatusUpdate (caller
    // status → FAILED-reschedule requeueStatus → campaign-move re-hold).
    // `undefined` leaves post.status unchanged (this includes a held-post RELEASE,
    // which stays PENDING_APPROVAL here and flips to SCHEDULED inside its own
    // locked tx). The retarget path's targetRows.status reads the SAME
    // resolvedStatus so they never diverge.
    ...(resolvedStatusUpdate !== undefined ? { status: resolvedStatusUpdate } : {}),
    // Creative-production phase. Independent of status — purely a
    // content-creation workflow tag. No transition matrix; any value
    // accepted (zod restricts the literal set). The worker auto-syncs
    // `POSTED` on full publish and `ERROR` on partial publish.
    ...(footageWorkflowPatch ?? {}),
    ...(creativePhase !== undefined && footageAction === undefined
      ? {
          creativePhase,
          ...(creativePhase !== "FEEDBACK" ? { footageApprovedAt: null } : {}),
        }
      : {}),
    // FIX 4 — planner DnD sort order. The client computes a midpoint
    // between adjacent rows and PATCHes the moved row; the server
    // just persists the integer. Cross-phase moves combine `sortOrder`
    // with `creativePhase` in the SAME request so the move appears
    // atomically in the destination section.
    ...(sortOrder !== undefined ? { sortOrder } : {}),
    // Manual "Posted" URLs: persisted as JSON for the sync worker.
    ...(manualPostUrls ? { manualPostUrls: manualPostUrls as object } : {}),
    // Resubmit wipes the superseded verdict — see `clearsPriorDecision` above
    // for what each column would otherwise go on claiming.
    ...(clearsPriorDecision
      ? {
          rejectionReason: null,
          reviewFeedback: null,
          reviewDecidedVia: null,
          reviewDecidedAt: null,
          reviewDecidedVideoId: null,
        }
      : {}),
    // ─── A VIDEO SWAP RETIRES THE STAMP THAT NAMED THE OLD VIDEO ────────────
    //
    // The provenance describes a video that is no longer attached, so it is a
    // lie in exactly the way #1173 was about: `recordedReviewDecision` reads
    // this pair (plus the status) and would render the green "Accepted" tag for
    // a cut nobody reviewed. Clear it whenever the anchor proves the decision
    // was about a different video — including on a DETACH, where the row also
    // stops being publishable.
    //
    // `rejectionReason` / `reviewFeedback` are NOT cleared on a REJECTED row,
    // and that is a deliberate departure from clearing "all five". On a DENIED
    // post those two columns hold the reviewer's instructions — the very text
    // the creator is reading while they replace the video. Wiping them mid-fix
    // would (a) destroy the feedback at the moment it is most in use, (b) make
    // ReviewOutcomePanel print "No feedback was left with this decision." on a
    // denial that plainly carried one, and (c) silently delete a recorded
    // rejection reason from the campaign feedback feed and BrandFeedbackCard,
    // which read `rejectionReason` directly. They are cleared at the honest
    // moment instead — the resubmit, via `clearsPriorDecision` above. On a NON
    // denied row (the approval case this branch exists for) there is no such
    // text to protect, and an approval's note describes the cut that is gone,
    // so it goes with the stamp.
    ...(supersedesPriorDecision
      ? {
          reviewDecidedVia: null,
          reviewDecidedAt: null,
          reviewDecidedVideoId: null,
          ...(post.status === "REJECTED"
            ? {}
            : { rejectionReason: null, reviewFeedback: null }),
        }
      : {}),
  };

  // `effectiveScheduledAt` is the time actually written + used for the publish-job
  // re-enqueue: the SNAPPED grid slot for a managed row, else the raw client time.
  let updated: ScheduledPost;
  let tikTokSettingsApplied = false;
  let scheduleWarning: string | undefined;
  // B8: the Swello outcome of this save, reported with `held` (see the
  // boosted-outcome note at the top of this handler).
  let swelloSubmitStatus: string | undefined;
  const submitSelectedSwello = async () => {
    // This marker already excludes every legacy publisher. Neither a refusal
    // nor an uncertain persistence result grants permission to fall back.
    // A BLOCKED reason is persisted and announced once by the submit itself
    // (lib/swello/ready-post.ts, B7); the pending sweep retries the row.
    try {
      const result = await submitReadySwelloPost({ userId: updated.userId, scheduledPostId: id });
      swelloSubmitStatus = result.status;
      // Same as POST /api/posts: a plain receipt is a plain success (no
      // warning), and creator copy names the posting partner, never Swello.
      const confirmFirst = result.status === "PENDING_CONFIRMATION" ? confirmationRequiredCopy(result.operations) : null;
      scheduleWarning = result.status === "REFUSED" ? result.message : result.status === "RECEIPT_PENDING"
        ? undefined
        : result.status === "BLOCKED"
        ? `Your change was saved, but it is not confirmed with the posting partner yet. ${swelloRefusalCopy(result.reason)}`
        : confirmFirst
        ? `Your change was saved. ${confirmFirst}`
        : SCHEDULE_UNCONFIRMED_COPY;
    } catch {
      swelloSubmitStatus = "ERROR";
      scheduleWarning = SCHEDULE_UNCONFIRMED_COPY;
    }
    updated = await prisma.scheduledPost.findUnique({ where: { id } }) ?? updated;
  };
  // ⛳ WHAT ACTUALLY MOVED, FOR THE UI. Owner: *"make it obvious in the UI,
  // refund or charge more"*. Silent money movement is the thing he is objecting
  // to, so the response carries the real figures rather than leaving the client
  // to re-derive them from a target count it would have to guess the price of.
  // Declared at handler scope because the money moves inside the retarget
  // transaction and is reported at the response, ~1,900 lines apart.
  let creditsAdjustment: PremiumPostReconciliation | undefined;
  let editingCreditsRefunded = 0;
  let effectiveScheduledAt: Date | undefined = newDate;
  // The accounts-retarget path (postToAccountIds present) folds its parent write
  // INTO the FOR UPDATE transaction below (so the row lock covers the parent
  // write AND the target swap), and assigns `updated` from its result. Every
  // other path writes the parent here, compare-and-set on the
  // (id, status, publishJobId) tuple read at the top of the handler.
  if (postToAccountIds === undefined) {
    // Regular (non-managed, non-retarget) parent write — compare-and-set on the
    // (id, status, publishJobId) tuple read at the top of the handler. If a
    // concurrent publish / retry roll-up landed since that read, updateMany
    // matches 0 rows and we 409 BEFORE any target write, job removal, or enqueue
    // (there are none before this point). This closes the live
    // "published-but-still-SCHEDULED" bug: a retry that rolled the parent up to
    // PUBLISHED first can no longer be overwritten back to SCHEDULED here.
    const casData = {
      ...baseUpdateData,
      ...(newDate ? { scheduledAt: newDate } : {}),
    };
    // Durable "iterations per brand" ledger (owner directive 2026-07-10): a
    // CREATOR self-revision (footageAction REQUEST_REVISION) bumps
    // editRevisionCount via the SAME footage state machine the VA's
    // brand-decision revision path uses (lib/footage/workflow.ts). Wrap the
    // guarded parent write + the event write in ONE transaction so a crash
    // between the two can never orphan the counter bump without its event.
    // CONCERN: footageAction is only ever sent ALONE by the current UI
    // (components/posts/FootageWorkflowActions.tsx) — the managed-snap
    // (line ~1503) and retarget (below, folded into its own tx) branches are
    // NOT instrumented; a REQUEST_REVISION combined with a schedule/campaign
    // move or an account retarget in the same PATCH would commit the revision
    // without an event. Not reachable from any current UI, but the API
    // accepts the combination.
    let cas: { count: number };
    if (cancelsPost) {
      try {
        cas = await prisma.$transaction(async tx => {
          if (availableEditRequestIds.length > 0) {
            const requests = await tx.editRequest.updateMany({
              where: {
                id: { in: availableEditRequestIds },
                scheduledPostId: id,
                creatorUserId: userId!,
                status: EDIT_REQUEST_STATUS.AVAILABLE,
                editorUserId: null,
              },
              data: {
                status: EDIT_REQUEST_STATUS.CANCELLED,
                cancelledAt: new Date(),
                cancelReason: EDIT_REQUEST_CANCEL_REASON.CREATOR,
                deliveryDeadlineAt: null,
              },
            });
            if (requests.count !== availableEditRequestIds.length) throw new ConcurrentPublishConflictError();
          }
          const result = await tx.scheduledPost.updateMany({
            where: { id, status: post.status, publishJobId: post.publishJobId, ...handOffJobWhere, ...cancelWithoutEditorWhere, publishTransport: null },
            data: { ...casData, ...cancelNamedEditorPatch },
          });
          // Throwing is what rolls the request withdrawal above back.
          if (result.count !== 1) throw new ConcurrentPublishConflictError();
          return result;
        });
      } catch (err) {
        if (err instanceof ConcurrentPublishConflictError) {
          return NextResponse.json({
            error: "This post changed or an editor picked it up just now. Refresh and try again.",
            code: "EDITOR_JOB_ACTIVE",
          }, { status: 409 });
        }
        throw err;
      }
    } else if (footageAction === "REQUEST_REVISION") {
      try {
        cas = await prisma.$transaction(async (tx) => {
          if (boostedSlot) await assertBoostedSlotInTx(tx, boostedSlot);
          const res = await tx.scheduledPost.updateMany({
            where: { id, status: post.status, publishJobId: post.publishJobId, publishTransport: null },
            data: casData,
          });
          if (res.count === 1) {
            // The ROUND NUMBER and the SUPERSEDED CUT come from
            // `revisionEventCreateData` (lib/editor/revisions.ts) — the single
            // authority this path shares with the VA's brand-decision writer —
            // called INSIDE this transaction so the row can never carry a
            // number the `casData` bump did not commit.
            await tx.postRevisionEvent.create({
              data: revisionEventCreateData({
                scheduledPostId: id,
                source: "CREATOR",
                note: null,
                requestedByUserId: userId!,
                brandId: revisionEventBrandId,
                // PRE-bump count, read at the top of the handler. The module
                // derives the round (count + 1) so the `+1` lives in one place.
                currentEditRevisionCount: post.editRevisionCount,
                // The editor's delivered cut this round sends back. Without it
                // the next FINISH overwrites `editedVideoId` and round N's cut
                // becomes unidentifiable.
                supersededVideoId: post.editedVideoId,
              }),
            });
          }
          return res;
        });
      } catch (err) {
        // THE DOUBLE-SUBMIT, caught at the index: two revision requests that
        // both read `editRevisionCount = n` both try to open round n + 1, and
        // `@@unique([scheduledPostId, revisionNumber])` lets exactly one
        // through. The loser is a conflict, not a crash — without this it left
        // the route as an uncaught P2002 and the boundary turned it into a 500.
        // Anything else still propagates: a real DB failure must stay loud.
        if (isDuplicateRevisionRound(err)) {
          return NextResponse.json(
            {
              error: "This revision was already sent.",
              reason: "revision-already-sent",
            },
            { status: 409 },
          );
        }
        throw err;
      }
    } else if (tiktokSettings || youtubeSettings || instagramSettings) {
      if (Object.values(tiktokSettings ?? {}).some(settings => !usesSwelloTikTokDefaults(settings) && settings.isBrandedContent && settings.privacyLevel === "SELF_ONLY")) return NextResponse.json({ error: "TikTok branded content cannot use the private (Only Me) privacy level." }, { status: 400 });
      const youtubeSources = await youtubeTitleSources(youtubeSettings);
      cas = await prisma.$transaction(async tx => {
        if (boostedSlot) await assertBoostedSlotInTx(tx, boostedSlot);
        const defaultsIds = swelloTikTokDefaultsAccountIds(tiktokSettings, Object.keys(tiktokSettings ?? {}));
        const youtubeDefaultsIds = swelloYouTubeDefaultsAccountIds(youtubeSettings, Object.keys(youtubeSettings ?? {}));
        const instagramIds = swelloInstagramAccountIds(instagramSettings, Object.keys(instagramSettings ?? {}));
        await lockSwelloTikTokDefaultsInTx(tx, { userId: post.userId, campaignId: post.campaignId, premiumRail: effectivePremiumRail, expectedPremiumRail: post.premiumRail, accountIds: defaultsIds, scheduledPostId: id });
        await lockSwelloYouTubeDefaultsInTx(tx, { userId: post.userId, campaignId: post.campaignId, premiumRail: effectivePremiumRail, expectedPremiumRail: post.premiumRail, accountIds: youtubeDefaultsIds, scheduledPostId: id });
        await lockSwelloInstagramInTx(tx, { userId: post.userId, campaignId: post.campaignId, premiumRail: effectivePremiumRail, expectedPremiumRail: post.premiumRail, accountIds: instagramIds, scheduledPostId: id, settings: instagramSettings ?? {} });
        if (footageAction === "HAND_OFF") await recheckHandOffUnderLock(tx, id);
        const result = await tx.scheduledPost.updateMany({ where: { id, status: post.status, publishJobId: post.publishJobId, ...handOffJobWhere, publishTransport: null }, data: { ...casData, updatedAt: new Date() } });
        if (result.count !== 1) return result;
        const targets = await tx.postTarget.findMany({ where: { scheduledPostId: id }, include: { connectedAccount: true } });
        swelloTikTokDefaultsAccountIds(tiktokSettings, targets.filter(t => t.connectedAccount.platform === "TIKTOK" && t.status !== "PUBLISHED" && t.status !== "PUBLISHING").map(t => t.connectedAccountId));
        swelloYouTubeDefaultsAccountIds(youtubeSettings, targets.filter(t => t.connectedAccount.platform === "YOUTUBE" && t.status !== "PUBLISHED" && t.status !== "PUBLISHING").map(t => t.connectedAccountId));
        swelloInstagramAccountIds(instagramSettings, targets.filter(t => t.connectedAccount.platform === "INSTAGRAM" && t.status !== "PUBLISHED" && t.status !== "PUBLISHING").map(t => t.connectedAccountId));
        for (const target of targets) {
          if (target.status === "PUBLISHED" || target.status === "PUBLISHING") continue;
          const settings = tiktokSettings?.[target.connectedAccountId];
          if (settings && target.connectedAccount.platform === "TIKTOK") await tx.postTarget.update({ where: { id: target.id }, data: tikTokTargetFields(settings) });
          const yt = youtubeSettings?.[target.connectedAccountId];
          if (yt && target.connectedAccount.platform === "YOUTUBE") await tx.postTarget.update({ where: { id: target.id }, data: youtubeTargetFields(yt, youtubeSources) });
          const ig = instagramSettings?.[target.connectedAccountId];
          if (ig && target.connectedAccount.platform === "INSTAGRAM") await tx.postTarget.update({ where: { id: target.id }, data: instagramTargetFields(ig, { boosted: effectivePremiumRail }) });
        }
        tikTokSettingsApplied = true;
        if (defaultsIds.length || youtubeDefaultsIds.length || instagramIds.length) await selectSwelloTransportInTx(tx, { userId: post.userId, scheduledPostId: id });
        return result;
      });
    } else if (boostedSlot) {
      cas = await prisma.$transaction(async (tx) => {
        await assertBoostedSlotInTx(tx, boostedSlot);
        if (footageAction === "HAND_OFF") await recheckHandOffUnderLock(tx, id);
        return tx.scheduledPost.updateMany({
          where: { id, status: post.status, publishJobId: post.publishJobId, ...handOffJobWhere, publishTransport: null },
          data: casData,
        });
      });
    } else if (footageAction === "HAND_OFF") {
      // Only a hand-off pays for the lock; every other plain PATCH stays a
      // single guarded UPDATE.
      cas = await prisma.$transaction(async (tx) => {
        await recheckHandOffUnderLock(tx, id);
        return tx.scheduledPost.updateMany({
          where: { id, status: post.status, publishJobId: post.publishJobId, ...handOffJobWhere, publishTransport: null },
          data: casData,
        });
      });
    } else {
      cas = await prisma.scheduledPost.updateMany({
        where: { id, status: post.status, publishJobId: post.publishJobId, ...handOffJobWhere, publishTransport: null },
        data: casData,
      });
    }
    if (cas.count !== 1) {
      return await legacyPostMutationConflict(id);
    }
    const row = await prisma.scheduledPost.findUnique({ where: { id } });
    if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
    updated = row;

    // The post is already safe. Refund settlement is idempotent and the
    // existing reclaim sweep retries any cancelled request left unstamped.
    for (const requestId of availableEditRequestIds) {
      const refunded = await refundEditRequestCredits(requestId, userId!);
      editingCreditsRefunded += refunded;
      await notifyCreatorRequestCancelled(
        requestId,
        userId!,
        refunded,
        EDIT_REQUEST_CANCEL_REASON.CREATOR,
      ).catch(() => undefined);
    }
  } else {
    // Retarget (postToAccountIds present): the parent write is folded into the
    // FOR UPDATE transaction below, which reassigns `updated` from its result (or
    // the handler returns a 409/404 before `updated` is read). Seed it with the
    // top-of-handler read so it is definitely assigned; that seed is always
    // overwritten by the transaction's authoritative row.
    updated = post;
  }

  // Update post targets (accounts) if provided.
  //
  // CRITICAL: when creating targets we MUST apply per-account compliance
  // fields (TikTok privacy/interaction/disclosure, YouTube
  // privacy/title/madeForKids). Without these, the worker's pre-publish
  // guards fail every TIKTOK / YOUTUBE target with "missing required
  // settings — please reschedule" and the retry endpoint refuses the
  // same row. This mirrors the same target-create logic in POST
  // /api/posts so a blank-draft PATCH save behaves identically to a
  // fresh create.
  if (postToAccountIds) {
    // ⛳ OWNERSHIP WAS ALREADY VALIDATED, ~750 LINES ABOVE, BEFORE THE CHARGE.
    // `ownedAccounts` is that same result — see `ownedAccountsForRetarget`. It
    // is NOT re-queried here: a second read could disagree with the one the
    // debit was priced from (an account revoked in between), which is the class
    // of split this whole seam exists to close.
    const ownedAccounts = ownedAccountsForRetarget!;

    // TikTok compliance — every TIKTOK accountId needs settings. An
    // accounts-only PATCH (e.g. opening a scheduled post and toggling a YouTube
    // target ON) resends the existing TikTok accountId in postToAccountIds but
    // NOT its settings, so fall back to the settings already saved on the
    // target. Without this, the check below wrongly errors ("requires privacy +
    // interaction settings") and the delete+recreate would wipe the saved
    // settings. Mirrors the IG-trial carry-over further down.
    type TikTokTargetSettings = NonNullable<typeof tiktokSettings>[string];
    const tiktokSettingsMap = tiktokSettings ?? {};
    const existingTikTokByAccount = new Map(
      (
        await prisma.postTarget.findMany({
          where: { scheduledPostId: id, connectedAccount: { platform: "TIKTOK" } },
          select: {
            connectedAccountId: true,
            swelloUseAccountDefaults: true,
            tiktokSoundUrl: true,
            tiktokPrivacyLevel: true,
            tiktokAllowComment: true,
            tiktokAllowDuet: true,
            tiktokAllowStitch: true,
            tiktokIsBrandOrganic: true,
            tiktokIsBrandedContent: true,
          },
        })
      )
        // Only rows that actually carry settings (privacyLevel set) count as a
        // valid prior — a settings-less target can't satisfy the requirement.
        .filter((t) => t.swelloUseAccountDefaults === true || t.tiktokPrivacyLevel)
        .map((t): [string, TikTokTargetSettings] => [
          t.connectedAccountId,
          t.swelloUseAccountDefaults === true ? { mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl: t.tiktokSoundUrl ?? null } : {
            privacyLevel:
              t.tiktokPrivacyLevel as "PUBLIC_TO_EVERYONE",
            allowComment: t.tiktokAllowComment,
            allowDuet: t.tiktokAllowDuet,
            allowStitch: t.tiktokAllowStitch,
            isBrandOrganic: t.tiktokIsBrandOrganic,
            isBrandedContent: t.tiktokIsBrandedContent,
            // Disclosure isn't a stored column — it's on iff a brand flag is.
            disclosureEnabled:
              t.tiktokIsBrandOrganic || t.tiktokIsBrandedContent,
          },
        ]),
    );
    // Body settings win (the user touched the TikTok section); else carry over
    // the saved ones (the user only changed something else, e.g. YouTube).
    const effectiveTikTok = (accountId: string): TikTokTargetSettings | undefined => {
      const requested = tiktokSettingsMap[accountId];
      const prior = existingTikTokByAccount.get(accountId);
      if (requested && usesSwelloTikTokDefaults(requested) && requested.soundUrl === undefined) {
        return { ...requested, soundUrl: prior && usesSwelloTikTokDefaults(prior) ? prior.soundUrl ?? null : null };
      }
      return requested ?? prior;
    };
    for (const a of ownedAccounts.filter((x) => x.platform === "TIKTOK")) {
      const s = effectiveTikTok(a.id);
      if (!s) {
        return NextResponse.json(
          {
            error: `TikTok account ${formatHandle(a.username)} requires privacy + interaction settings. Please review the TikTok section in the planner.`,
          },
          { status: 400 },
        );
      }
      if (usesSwelloTikTokDefaults(s)) continue;
      if (s.isBrandedContent && s.privacyLevel === "SELF_ONLY") {
        return NextResponse.json(
          {
            error: `TikTok ${formatHandle(a.username)}: branded content cannot use the private (Only Me) privacy level.`,
          },
          { status: 400 },
        );
      }
      if (s.disclosureEnabled && !s.isBrandOrganic && !s.isBrandedContent) {
        return NextResponse.json(
          {
            error: `TikTok ${formatHandle(a.username)}: indicate whether your content promotes yourself ("Your brand"), a third party ("Branded content"), or both before posting.`,
          },
          { status: 400 },
        );
      }
    }

    // YouTube — apply sensible defaults when the slideout didn't collect
    // explicit settings (no YouTube settings UI ships in the current
    // slideout; the planner relies on these defaults until that ships).
    // Defaults: visibility=public, madeForKids=false, title derived from
    // the post description (capped at 95 chars; YouTube caps title at
    // 100). When `youtubeSettings[accountId]` IS supplied it's honored
    // exactly, so the future UI just slots in without server changes.
    //
    // Codex CRITICAL 1: shallow-copy `youtubeSettings` before the
    // default-injection loop. Without the spread, the loop below would
    // mutate `parsed.data.youtubeSettings` in place — silently turning
    // a caller-supplied undefined entry into a server-defaulted one
    // visible to any later code that re-reads `parsed.data`.
    const youtubeSettingsMap: NonNullable<typeof youtubeSettings> = {
      ...(youtubeSettings ?? {}),
    };
    const existingYouTubeTargets = await prisma.postTarget.findMany({ where: { scheduledPostId: id, connectedAccount: { platform: "YOUTUBE" } }, select: { connectedAccountId: true, swelloUseAccountDefaults: true, youtubeTitle: true, youtubePrivacy: true, youtubeCategoryId: true, youtubeMadeForKids: true } });
    const fallbackYouTubeTitle =
      (description ?? "").trim().slice(0, 95) || "Untitled post";
    for (const a of ownedAccounts.filter((x) => x.platform === "YOUTUBE")) {
      if (!youtubeSettingsMap[a.id]) {
        const prior = existingYouTubeTargets.find(t => t.connectedAccountId === a.id);
        if (prior?.swelloUseAccountDefaults === true) {
          // Carry a real prior choice only for this same account. Malformed
          // consent is not repaired by inventing a new kids confirmation.
          // A NULL title follows the caption, so it carries as no title.
          if (prior.youtubeMadeForKids !== false) throw new SwelloTikTokSettingsRefusal();
          youtubeSettingsMap[a.id] = { mode: "SWELLO_ACCOUNT_DEFAULTS", ...(prior.youtubeTitle ? { title: prior.youtubeTitle } : {}), madeForKids: false };
          continue;
        }
        youtubeSettingsMap[a.id] = {
          title: fallbackYouTubeTitle,
          privacy: "public",
          madeForKids: false,
        };
      }
    }
    const youtubeSources = await youtubeTitleSources(youtubeSettingsMap);

    // HARDENING (HIGH — transactional re-create): the replacement of the
    // target set MUST be all-or-nothing. Previously this ran a committed
    // `deleteMany` followed by a sequential loop of `create` calls with NO
    // transaction. If any insert threw mid-loop — reachable when
    // `postToAccountIds` contains a duplicate accountId (the
    // @@unique([scheduledPostId, connectedAccountId]) raises P2002 on the
    // second create) or on any transient DB hiccup — the deleteMany was
    // already committed and the post was stranded with a PARTIAL target set.
    // `canEnqueue` only checks count > 0, so a partial set would still
    // enqueue a publish job posting to FEWER accounts than intended (silent
    // target loss), and a full wipe leaves a target-less SCHEDULED post.
    //
    // Build every row up front (immutable map — no mutation of inputs), then
    // delete + bulk-insert inside one interactive transaction so the prior
    // targets are only removed if the new ones all persist. `createMany`
    // collapses N round-trips into one and surfaces a duplicate-accountId
    // P2002 before any destructive write commits, rolling the whole thing
    // back. youtubeCategoryId is carried through here too (it was silently
    // dropped on this path before — the settings-only path already persisted
    // it), so direct-YouTube publishes keep the caller's category.
    // Bugbot (Medium): an accounts-only PATCH (no `instagramSettings` in the
    // body — e.g. the planner's "Save accounts") deletes + recreates targets
    // and silently DROPPED `igTrialReelType`, demoting a scheduled Trial Reel
    // to a normal reel. Load the existing per-account flags so they carry
    // over when the caller expresses no opinion for that account.
    const existingInstagramTargets = await prisma.postTarget.findMany({
          where: {
            scheduledPostId: id,
            connectedAccount: { platform: "INSTAGRAM" },
          },
          select: { connectedAccountId: true, igTrialReelType: true, igFacebookCrosspost: true, swelloTrialReel: true },
        });
    const instagramSettingsMap: Record<string, InstagramPostInput> = { ...instagramSettings };
    for (const account of ownedAccounts.filter(a => a.platform === "INSTAGRAM")) {
      if (instagramSettingsMap[account.id] !== undefined) continue;
      const prior = existingInstagramTargets.find(t => t.connectedAccountId === account.id);
      // The trial reel rides along, so the lock re-checks eligibility and an
      // accounts-only save can never drop it (or resurrect one).
      if (typeof prior?.igFacebookCrosspost === "boolean") instagramSettingsMap[account.id] = { mode: "SWELLO", facebookCrosspost: prior.igFacebookCrosspost, ...(prior.swelloTrialReel === true ? { trialReel: true } : {}) };
    }
    swelloInstagramAccountIds(instagramSettingsMap, ownedAccounts.filter(a => a.platform === "INSTAGRAM").map(a => a.id));

    const targetRows = ownedAccounts.map((account) => {
      const tiktok =
        account.platform === "TIKTOK" ? effectiveTikTok(account.id) : null;
      const youtube =
        account.platform === "YOUTUBE" ? youtubeSettingsMap[account.id] : null;
      // Instagram Trial Reels — read for INSTAGRAM accounts only so a
      // crafted body keying instagramSettings by a TikTok/YouTube id is
      // ignored. An EXPLICIT entry is authoritative (trialReel=false clears);
      // NO entry for the account = no opinion → carry the existing target's
      // flag across the delete/recreate (Bugbot). Mirrors POST /api/posts for
      // explicit entries and the settings-only path's only-entries-present
      // semantics for absent ones.
      const instagram =
        account.platform === "INSTAGRAM"
          ? instagramSettingsMap[account.id]
          : null;
      const igTrialReelType = effectivePremiumRail
        ? null
        : instagram && !usesSwelloInstagram(instagram)
        ? instagram.trialReel
          ? instagram.trialReelType
          : null
        : account.platform === "INSTAGRAM"
          ? (existingInstagramTargets.find(t => t.connectedAccountId === account.id)?.igTrialReelType ?? null)
          : null;
      return {
        scheduledPostId: id,
        connectedAccountId: account.id,
        // The status the parent row is being written to (resolvedStatus). The
        // retarget path builds these rows BEFORE the parent write commits inside
        // the FOR UPDATE transaction below, so it cannot read `updated.status`.
        status: resolvedStatus,
        ...(tiktok
          ? tikTokTargetFields(tiktok)
          : {}),
        ...(youtube
          ? {
              ...(usesSwelloYouTubeDefaults(youtube) ? (() => { const prior = existingYouTubeTargets.find(t => t.connectedAccountId === account.id); return prior ? { youtubePrivacy: prior.youtubePrivacy, youtubeCategoryId: prior.youtubeCategoryId } : {}; })() : {}),
              ...youtubeTargetFields(youtube, youtubeSources),
            }
          : {}),
        ...(igTrialReelType ? { igTrialReelType } : {}),
        ...(instagram ? instagramTargetFields(instagram, { boosted: effectivePremiumRail }) : {}),
      };
    });

    // ─── CAS the retarget against a concurrent publish (H1 / H2) ────────────
    //
    // The delete+recreate below destroys this post's target rows. If the
    // worker is publishing this very post, an UNGUARDED swap causes:
    //   H1 (stuck): the worker claims the parent, the swap replaces target A
    //       with a fresh SCHEDULED target B; the worker can't claim the deleted
    //       A (claim count 0) and its roll-up leaves the parent PUBLISHING
    //       forever (no sweep rescues a PUBLISHING parent with a SCHEDULED
    //       target).
    //   H2 (worse): the worker already PUBLISHED target A (A is PUBLISHED with a
    //       providerPostId); the unguarded deleteMany then WIPES that live row —
    //       the post stays live on the platform but its providerPostId (needed
    //       by retry / dedup / analytics) is gone.
    //
    // Guard it under the parent row's write lock — the SAME
    // `SELECT … FOR UPDATE` primitive lib/editor/locked-post.ts uses:
    //   1. Re-read status + publishJobId UNDER the lock (the top-of-handler
    //      read at the start of PATCH is stale by now).
    //   2. 409 if the parent left the editable set (a worker claimed it → status
    //      PUBLISHING) or a newer publish job replaced ours since that read.
    //   3. 409 if ANY existing target is PUBLISHING/PUBLISHED — never delete the
    //      record of a live or in-flight post.
    //   4. Only then delete + recreate.
    // Passing (2) under the lock guarantees the worker has NOT claimed the
    // parent (its claim is a publishJobId-gated updateMany that blocks on this
    // FOR UPDATE lock), so no target is mid-publish; (3) additionally covers the
    // retry-target path, which flips a single target to PUBLISHING WITHOUT
    // touching the parent status.
    // Resolved BEFORE the transaction: `requestEffectivePlan` reads the owner
    // row through the global client, and a read on a second connection inside an
    // open `FOR UPDATE` transaction is exactly how this path would deadlock.
    //
    // Only for a post on the partner rail — the same reason the reconcile itself
    // is gated below. An ordinary retarget must not pay for an owner read it has
    // no use for.
    const retargetPlan = effectivePremiumRail
      ? await requestEffectivePlan()
      : null;
    const retarget = await prisma.$transaction(async (tx) => {
      if (boostedSlot) await assertBoostedSlotInTx(tx, boostedSlot);
      const tikTokDefaultsIds = swelloTikTokDefaultsAccountIds(Object.fromEntries(ownedAccounts.filter(a => a.platform === "TIKTOK").map(a => [a.id, effectiveTikTok(a.id)!])), ownedAccounts.map(a => a.id));
      const youtubeDefaultsIds = swelloYouTubeDefaultsAccountIds(youtubeSettingsMap, ownedAccounts.filter(a => a.platform === "YOUTUBE").map(a => a.id));
      const instagramIds = swelloInstagramAccountIds(instagramSettingsMap, ownedAccounts.filter(a => a.platform === "INSTAGRAM").map(a => a.id));
      const defaultsIds = [...tikTokDefaultsIds, ...youtubeDefaultsIds, ...instagramIds];
      swelloTikTokDefaultsAccountIds(tiktokSettings, ownedAccounts.filter(a => a.platform === "TIKTOK").map(a => a.id));
      await lockSwelloTikTokDefaultsInTx(tx, { userId: post.userId, campaignId: post.campaignId, premiumRail: effectivePremiumRail, expectedPremiumRail: post.premiumRail, accountIds: tikTokDefaultsIds, scheduledPostId: id });
      await lockSwelloYouTubeDefaultsInTx(tx, { userId: post.userId, campaignId: post.campaignId, premiumRail: effectivePremiumRail, expectedPremiumRail: post.premiumRail, accountIds: youtubeDefaultsIds, scheduledPostId: id });
      await lockSwelloInstagramInTx(tx, { userId: post.userId, campaignId: post.campaignId, premiumRail: effectivePremiumRail, expectedPremiumRail: post.premiumRail, accountIds: instagramIds, scheduledPostId: id, settings: instagramSettingsMap });
      await tx.$queryRaw`SELECT "id" FROM "ScheduledPost" WHERE "id" = ${id} FOR UPDATE`;
      const locked = await tx.scheduledPost.findUnique({
        where: { id },
        select: { status: true, publishJobId: true, publishTransport: true },
      });
      if (!locked) return { ok: false as const, reason: "gone" as const };
      // Ripple's at this request's read (owned posts returned above), owned
      // now: a concurrent save of the same post won (D6). A conflict to reload.
      if (locked.publishTransport !== null) throw new SwelloSettingsStaleRefusal();
      const freshInstagramTargets = await tx.postTarget.findMany({ where: { scheduledPostId: id, connectedAccount: { platform: "INSTAGRAM" } }, select: { connectedAccountId: true, igTrialReelType: true, igFacebookCrosspost: true, swelloTrialReel: true } });
      for (const account of ownedAccounts.filter(a => a.platform === "INSTAGRAM")) {
        if (instagramSettings?.[account.id] !== undefined) continue;
        const before = existingInstagramTargets.find(t => t.connectedAccountId === account.id);
        const fresh = freshInstagramTargets.find(t => t.connectedAccountId === account.id);
        if ((typeof before?.igFacebookCrosspost === "boolean" || typeof fresh?.igFacebookCrosspost === "boolean") && JSON.stringify(before) !== JSON.stringify(fresh)) throw new SwelloTikTokSettingsRefusal();
      }
      const freshYouTubeTargets = await tx.postTarget.findMany({ where: { scheduledPostId: id, connectedAccount: { platform: "YOUTUBE" } }, select: { connectedAccountId: true, swelloUseAccountDefaults: true, youtubeTitle: true, youtubePrivacy: true, youtubeCategoryId: true, youtubeMadeForKids: true } });
      for (const account of ownedAccounts.filter(a => a.platform === "YOUTUBE")) {
        if (youtubeSettings?.[account.id] !== undefined) continue;
        const before = existingYouTubeTargets.find(t => t.connectedAccountId === account.id);
        const fresh = freshYouTubeTargets.find(t => t.connectedAccountId === account.id);
        if ((before?.swelloUseAccountDefaults === true || fresh?.swelloUseAccountDefaults === true) && JSON.stringify(before) !== JSON.stringify(fresh)) throw new SwelloTikTokSettingsRefusal();
      }
      const freshTikTokTargets = await tx.postTarget.findMany({ where: { scheduledPostId: id, connectedAccount: { platform: { in: ["TIKTOK", "YOUTUBE"] } } }, select: { connectedAccountId: true, swelloUseAccountDefaults: true, tiktokSoundUrl: true } });
      for (const account of ownedAccounts.filter(a => a.platform === "TIKTOK")) {
        const requested = tiktokSettings?.[account.id];
        if (requested && (!usesSwelloTikTokDefaults(requested) || requested.soundUrl !== undefined)) continue;
        const before = existingTikTokByAccount.get(account.id);
        const fresh = freshTikTokTargets.find(t => t.connectedAccountId === account.id);
        const beforeConsent = !!before && usesSwelloTikTokDefaults(before);
        if (beforeConsent !== (fresh?.swelloUseAccountDefaults === true) || (beforeConsent ? before.soundUrl ?? null : null) !== (fresh?.tiktokSoundUrl ?? null)) throw new SwelloTikTokSettingsRefusal();
      }
      for (const target of targetRows) {
        if (tiktokSettings?.[target.connectedAccountId] !== undefined || youtubeSettings?.[target.connectedAccountId] !== undefined) continue;
        const prior = freshTikTokTargets.find(t => t.connectedAccountId === target.connectedAccountId);
        if (("swelloUseAccountDefaults" in target && target.swelloUseAccountDefaults === true) !== (prior?.swelloUseAccountDefaults === true)) throw new SwelloTikTokSettingsRefusal();
      }
      if (!editableStatuses.includes(locked.status)) {
        return {
          ok: false as const,
          reason: "status" as const,
          status: locked.status,
        };
      }
      if (locked.publishJobId !== post.publishJobId) {
        return { ok: false as const, reason: "job" as const };
      }
      // Same fresh re-read under the lock this transaction already holds.
      if (footageAction === "HAND_OFF") await recheckHandOffUnderLock(tx, id);
      const liveTargets = await tx.postTarget.findMany({
        where: {
          scheduledPostId: id,
          status: { in: ["PUBLISHING", "PUBLISHED"] },
        },
        select: {
          status: true,
          connectedAccount: { select: { platform: true } },
        },
      });
      if (liveTargets.length > 0) {
        return { ok: false as const, reason: "live" as const, liveTargets };
      }
      // Fold the parent write INTO this FOR UPDATE transaction so the row lock
      // covers BOTH the parent status/scheduledAt write and the target swap — a
      // concurrent publish cannot slip between them. The checks above (status in
      // the editable set + publishJobId unchanged since the top-of-handler read +
      // no live target) ARE the compare-and-set for this path.
      let row: ScheduledPost;
      {
        row = await tx.scheduledPost.update({
          where: { id, publishTransport: null },
          data: {
            ...baseUpdateData,
            ...(newDate ? { scheduledAt: newDate } : {}),
          },
        });
      }
      await tx.postTarget.deleteMany({ where: { scheduledPostId: id, scheduledPost: { publishTransport: null } } });
      await tx.postTarget.createMany({ data: targetRows });

      // ⛳ THE PLATFORM SET IS THE PRICE (owner, 2026-08-15). `PREMIUM_POST` is
      // 0.5 credits PER TARGET and the charge falls at schedule time, so the
      // amount billed is a function of the platform set at that instant. Change
      // the set afterwards and the charge is stale: a creator who dropped a
      // platform kept paying for a post that will never happen, and one who
      // added a platform got it for free. Nothing on this path touched the
      // ledger before today — the retarget block only reshaped `PostTarget` rows
      // and re-armed the job.
      //
      // INSIDE the transaction, and AFTER the swap, on purpose: `reconcile…`
      // prices what the row NOW says, and a refused debit throws, which rolls
      // the swap back with it. Charging outside would leave a post carrying
      // three platforms it paid for two of.
      //
      // The `liveTargets` guard above has already refused the whole request if
      // ANY target is PUBLISHING/PUBLISHED, so published work can never be
      // refunded here.
      //
      // ⛳ AND IT COSTS AN ORDINARY POST NOTHING. `premiumRail === false` implies
      // this post has NO `PREMIUM_POST` debit to reconcile against, by
      // construction: the charge only falls when the destination resolves to
      // EXTERNAL_SHEET (which requires the column), and the column can only be
      // turned back off while `railLocked` is false — i.e. on a row that was
      // never enqueued and never handed off, so never charged. Skipping keeps
      // the two ledger reads off the free rail's hot path entirely.
      // ⚠️ IF THE true → false FLIP IS EVER UNLOCKED FOR A CHARGED ROW, that
      // path must run its own reconcile (with `onPremiumRail: false`) rather
      // than relying on a later retarget to notice — this gate will not see it.
      const money = row.premiumRail && !defaultsIds.length
        ? await reconcilePremiumPostCharge({
        tx,
        userId: userId!,
        plan: retargetPlan,
        postId: id,
        targetCount: targetRows.length,
        // From the LOCKED row, never the request: a retarget must not move a
        // post between rails as a side effect of changing its platforms.
        onPremiumRail: row.premiumRail,
        // `ScheduleOrigin` has no RETARGET member and `lib/scheduling/types.ts`
        // is another unit's file, so this reuses the origin a retarget genuinely
        // has — it arrived on the creator API. The memo carries the specifics.
        origin: "CREATOR_API",
          })
        : { charged: 0, refunded: 0, netCredits: 0 };
      if (defaultsIds.length && await selectSwelloTransportInTx(tx, { userId: post.userId, scheduledPostId: id })) row = { ...row, publishTransport: SWELLO_PENDING_TRANSPORT };
      return { ok: true as const, row, money };
    }).catch((err: unknown) => {
      // Same shape as the release-from-hold block below: a credits refusal is a
      // 402 with the buy-top-ups numbers, never a 500 and never a silent drop of
      // the platform the creator asked for.
      if (isScheduleCreditsRefusedError(err)) {
        return { ok: false as const, reason: "credits" as const, err };
      }
      throw err;
    });

    if (!retarget.ok) {
      // ⛳ CANNOT AFFORD THE PLATFORM THEY JUST ADDED — REFUSE, never silently
      // drop it and never go negative. Owner spec Q6's shape, and the same body
      // the release-from-hold 402 sends, so one client branch renders both.
      // The transaction rolled back, so the target set is untouched and the
      // request is simply retryable after a top-up.
      if (retarget.reason === "credits") {
        return NextResponse.json(
          {
            error: retarget.err.message,
            reason: retarget.err.reason,
            requiredCredits: retarget.err.requiredCredits,
            balanceCredits: retarget.err.balanceCredits,
            shortfallCredits: retarget.err.shortfallCredits,
            buyCreditsUrl: "/pricing",
          },
          { status: 402 },
        );
      }
      if (retarget.reason === "gone") {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
      // C3 — leave an operator trail: a retarget collided with a live publish.
      const liveSummary =
        retarget.reason === "live"
          ? retarget.liveTargets
              .map((t) => `${t.connectedAccount.platform}:${t.status}`)
              .join(", ")
          : undefined;
      const liveCount =
        retarget.reason === "live" ? retarget.liveTargets.length : 0;
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.API_POSTS_UPDATE,
        code: ALERT_CODES.POST_RETARGET_PUBLISH_CONFLICT,
        message:
          retarget.reason === "live"
            ? `Retarget refused for post ${id}: ${liveCount} target(s) already publishing/published (${liveSummary}).`
            : retarget.reason === "status"
              ? `Retarget refused for post ${id}: parent left the editable set (now ${retarget.status}) — a publish is in progress.`
              : `Retarget refused for post ${id}: publishJobId changed since read — a newer job owns this post.`,
        entityType: "scheduledPost",
        entityId: id,
        context: {
          reason: retarget.reason,
          ...(retarget.reason === "status" ? { status: retarget.status } : {}),
          ...(retarget.reason === "live"
            ? { liveTargets: liveSummary, liveCount }
            : {}),
        },
      });
      const clientMessage =
        retarget.reason === "live"
          ? `This post has ${liveCount} target(s) already publishing or published (${liveSummary}); it cannot be retargeted.`
          : "This post is being published right now and cannot be retargeted. Refresh and try again.";
      return NextResponse.json({ error: clientMessage }, { status: 409 });
    }

    // The parent write for the retarget path happened inside the transaction
    // above (folded under the FOR UPDATE lock). Adopt its returned row as
    // `updated` for the rest of the handler.
    updated = retarget.row;
    if (retarget.money.charged > 0 || retarget.money.refunded > 0) {
      creditsAdjustment = retarget.money;
    }

    // C2 — re-arm publication after the target set changed. A retarget on a
    // SCHEDULED post left the queued publish job pointing at target rows that no
    // longer exist. Re-enqueue a fresh job at the post's EXISTING scheduledAt
    // (even though this PATCH carried no new scheduledAt) so the worker publishes
    // the NEW targets. The enqueue site below mints a fresh versioned
    // publishJobId; the stale job then aborts cleanly on its publishJobId-gated
    // parent claim (worker/index.ts:697-704, `count === 0`) — so it can never
    // publish the replacement target set, and an already-PUBLISHED target is
    // additionally protected by the worker's status-gated target claim
    // (worker/index.ts:984-988, `status ∈ {SCHEDULED, FAILED}`).
    //
    // Only SCHEDULED re-arms: the enqueue site's own status gate ignores
    // FAILED/PENDING_APPROVAL/REJECTED. And only when this PATCH did not already
    // set a new scheduledAt (which already populated effectiveScheduledAt and
    // will re-enqueue on its own) — mirroring the isReschedule idiom.
    if (updated.status === "SCHEDULED" && effectiveScheduledAt === undefined) {
      effectiveScheduledAt = updated.scheduledAt ?? undefined;
    }
  }

  // ⛳ THE GAINS-VIDEO RAIL FIX (recorded defect, 2026-08-13). `gainsVideo`
  // charges the SAME promotion above, but never carries `postToAccountIds`
  // (its targets already exist — see `gainsVideo`'s docblock at the top of
  // this handler), so the fallback just above never runs for it. Without
  // this, a `gainsVideo` PATCH could charge the promotion, return 200 (the
  // approval-hold guard in the PATCH export only refunds a non-2xx), and
  // leave `effectiveScheduledAt` undefined — so `canEnqueue` below is false
  // and NEITHER rail (queue or Sheet) runs. Not an overcharge — paid-ness is
  // still answered NET — but the row sits SCHEDULED, paid, and un-placed
  // until `recoverOverdueScheduledPosts` eventually rescues it.
  //
  // Mirrors the retarget fallback exactly, keyed on `gainsVideo` instead of
  // `postToAccountIds` so it fires ONLY on this one-time promotion (gated by
  // `post.publishJobId == null` upstream) — never on an ordinary edit to an
  // already-placed post, which must not be silently re-enqueued.
  if (
    gainsVideo &&
    updated.status === "SCHEDULED" &&
    effectiveScheduledAt === undefined
  ) {
    effectiveScheduledAt = updated.scheduledAt ?? undefined;
  }
  // D1: a never-sent Boosted post handed back for this save is sent by it at
  // its current time, like the two re-arms above (rescheduleToSwello below).
  if (swelloHandedBack && updated.status === "SCHEDULED" && effectiveScheduledAt === undefined) {
    effectiveScheduledAt = updated.scheduledAt;
  }

  // Settings-only update path. When the caller sends tiktokSettings /
  // youtubeSettings / instagramSettings WITHOUT changing accounts
  // (postToAccountIds undefined), update the per-target settings in place on
  // the EXISTING PostTarget rows. This is what lets the planner edit a
  // scheduled post's TikTok/YouTube/Instagram settings (privacy,
  // made-for-kids, title, trial reel, etc.) after the initial schedule, as
  // long as the post hasn't started publishing yet.
  // The editable-statuses gate above already restricts this to
  // SCHEDULED / FAILED / PENDING_APPROVAL / REJECTED, so a PUBLISHING or
  // PUBLISHED post 409s before reaching here.
  if (
    !postToAccountIds &&
    !tikTokSettingsApplied && (tiktokSettings || youtubeSettings || instagramSettings)
  ) {
    const youtubeSources = await youtubeTitleSources(youtubeSettings);
    const settingsResult = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "ScheduledPost" WHERE "id" = ${id} FOR UPDATE`;
      const owner = await tx.scheduledPost.findUnique({ where: { id }, select: { publishTransport: true } });
      if (!owner || owner.publishTransport !== null) throw new PostTransportOwnedError();
      // A trial reel is refused unless Swello says the account is eligible (D5),
      // on this path too, not only on the parent-CAS one.
      const trialReelIds = Object.entries(instagramSettings ?? {}).filter(([, value]) => usesSwelloInstagram(value) && value.trialReel === true).map(([accountId]) => accountId);
      if (trialReelIds.length) await lockSwelloInstagramInTx(tx, { userId: post.userId, campaignId: post.campaignId, premiumRail: effectivePremiumRail, expectedPremiumRail: post.premiumRail, accountIds: trialReelIds, scheduledPostId: id, settings: instagramSettings ?? {} });
      const targets = await tx.postTarget.findMany({
        where: { scheduledPostId: id },
        include: {
          connectedAccount: { select: { id: true, platform: true, username: true } },
        },
      });
      for (const t of targets) {
        // Never rewrite already-PUBLISHED target settings — the live post on
        // the platform was already published with the prior settings, and
        // editing the row now would only mislead anyone reading the planner.
        if (t.status === "PUBLISHED" || t.status === "PUBLISHING") continue;

        const tt = tiktokSettings?.[t.connectedAccountId];
        if (!tikTokSettingsApplied && t.connectedAccount.platform === "TIKTOK" && tt) {
          if (usesSwelloTikTokDefaults(tt)) throw new SwelloTikTokSettingsRefusal();
          if (!usesSwelloTikTokDefaults(tt) && tt.isBrandedContent && tt.privacyLevel === "SELF_ONLY") {
            return NextResponse.json(
              {
                error: `TikTok ${formatHandle(t.connectedAccount.username)}: branded content cannot use the private (Only Me) privacy level.`,
              },
              { status: 400 },
            );
          }
          await tx.postTarget.update({
            where: { id: t.id, scheduledPost: { publishTransport: null } },
            data: tikTokTargetFields(tt),
          });
        }

        const yt = youtubeSettings?.[t.connectedAccountId];
        if (t.connectedAccount.platform === "YOUTUBE" && yt) {
          await tx.postTarget.update({
            where: { id: t.id, scheduledPost: { publishTransport: null } },
            data: youtubeTargetFields(yt, youtubeSources),
          });
        }

        // Instagram Trial Reels — settings-only edit on a not-yet-published
        // target. trialReel=false explicitly CLEARS the column (back to a
        // normal reel); trialReel=true writes the graduation strategy. Only
        // INSTAGRAM targets are touched, so an entry keyed by a TikTok/
        // YouTube accountId is ignored.
        const ig = instagramSettings?.[t.connectedAccountId];
        if (t.connectedAccount.platform === "INSTAGRAM" && ig) {
          await tx.postTarget.update({
            where: { id: t.id, scheduledPost: { publishTransport: null } },
            data: instagramTargetFields(ig, { boosted: effectivePremiumRail }),
          });
        }
      }
    });
    if (settingsResult) return settingsResult;
  }

  // ─── Re-queue: reset stale targets to match the parent's new status ──────
  //
  // A re-queue is EITHER a FAILED post rescheduled (isReschedule) OR a REJECTED
  // post re-queued via REJECTED → SCHEDULED (isRequeueToScheduled). In both
  // cases the parent moves to `requeueStatus` (SCHEDULED here — the re-held
  // PENDING_APPROVAL case is handled below by the reHoldForApproval block,
  // which pins ALL targets to PENDING_APPROVAL).
  //
  // Bugbot: before, this reset ONLY FAILED targets and ONLY on the reschedule
  // path. So a REJECTED post re-queued to SCHEDULED kept its targets REJECTED —
  // the parent was SCHEDULED while every target stayed REJECTED and never
  // published (a brand REJECT sets EVERY PostTarget to REJECTED). Reset BOTH
  // FAILED and REJECTED targets so targets and parent stay consistent. Only the
  // stale (FAILED/REJECTED) targets are touched — PUBLISHED/PUBLISHING targets
  // are never reset. Skipped when postToAccountIds is supplied because the
  // target set was just fully recreated above at the parent's new status.
  if (isRequeueToScheduled && !reHoldForApproval && !postToAccountIds) {
    await prisma.postTarget.updateMany({
      where: {
        scheduledPostId: id,
        status: { in: ["FAILED", "REJECTED"] },
        scheduledPost: { publishTransport: null },
      },
      data: { status: requeueStatus },
    });
  }

  // If the time changed, (re)schedule the BullMQ job.
  //
  // Only enqueue if ALL of:
  //   - post status is SCHEDULED
  //   - OR we're rescheduling a FAILED post
  //   - AND there's a real video attached (drafts have videoId = null)
  //   - AND at least one PostTarget exists (drafts have zero targets)
  //
  // Without the video + target guards a PATCH scheduledAt on a draft would
  // queue a publish job that crashes the worker on its precondition checks.
  // Count targets via the DB because `updated` from prisma.scheduledPost
  // .update above doesn't include the targets relation.
  //
  // Tutorial posts (identified by the "[Tutorial] " description prefix) must
  // never reach the real publish queue — they exist solely for the onboarding
  // demo and use fake tokens / fake accounts. Blocking enqueue here closes the
  // PATCH-retarget exploit: a user cannot reschedule a tutorial post to bypass
  // canCreatePost or flood the BullMQ queue.
  const isTutorialPost =
    typeof updated.description === "string" &&
    updated.description.startsWith("[Tutorial] ");

  // ⛳ THE BOUNDARY INVARIANT'S ONLY EXCEPTION LIST — see `PromotionChargeReceipt`
  // at the top of this file. All three inputs are known by now — and all three
  // are read from the SAME values their own mechanisms use, which is the fix
  // recorded below. All three name
  // an EXISTING mechanism that places (or intentionally never places) a charged
  // post — everything else that can leave `canEnqueue` false below is, by
  // construction, something `settlePromotionCharge` should attempt to unwind.
  // ⛳ `isExistingTutorialPost`, NOT `isTutorialPost` (2026-08-13 — MONEY).
  // These two predicates ask the same question of DIFFERENT SOURCES:
  // `isExistingTutorialPost` reads `post.description` (the OLD value, what the
  // CHARGE GATE `promotesToPublishable` used ~1,300 lines above);
  // `isTutorialPost` reads `updated.description` (the NEW value). A PATCH that
  // ADDED the `[Tutorial] ` prefix in the same request that promoted the row
  // made them disagree, and the disagreement was worth real money: the charge
  // gate saw a normal row and DEBITED, then this line saw a tutorial row and
  // suppressed the settlement of that debit. Credits taken, no rail, no refund.
  // An exception to the settlement invariant may only ever be derived from the
  // SAME value the charge itself was gated on. (The 400 next to the tutorial
  // 403 above now stops the two from diverging at the boundary as well; this is
  // the half that stays correct even if that guard is ever relaxed.)
  receipt.legitimatelyDeferred =
    isExistingTutorialPost || reHoldForApproval || releaseFromHold;

  // Auto Feedback re-hold (Codex F2): when a re-queue RE-ENTERED
  // PENDING_APPROVAL (reHoldForApproval), the post is HELD again — it must NOT
  // get a publish job here (canEnqueue is gated below), and the targets are
  // pinned to PENDING_APPROVAL so the worker never claims them. We also notify
  // the brand on its DISCORD/SLACK connection (per-creator channel — R1),
  // mirroring the create route; ON_SITE needs no send (it surfaces in the
  // on-site queue). notifyApprovalRequest never throws.
  //
  // NOTE: the user transition matrix still blocks PENDING_APPROVAL → SCHEDULED
  // on THIS route, and that has not changed — a creator can never publish past
  // a BRAND's gate by PATCHing a status. Release happens on dedicated routes:
  //   - brand gate  → POST /api/posts/[id]/approve (brand session, brandId match)
  //   - creator gate→ POST /api/posts/[id]/self-approve (own post, and it 403s
  //                   whenever a brand currently gates the post)
  // A creator can also still drop a held post (→ CANCELLED).
  if (reHoldForApproval) {
    // ─── Parent-first LOCKED re-hold (Codex F5) ────────────────────────────────
    //
    // The #752 parent write already flipped this row to PENDING_APPROVAL
    // (resolvedStatus) without touching publishJobId. The target demote + stale
    // job clear must run UNDER the parent row lock and must NEVER touch a live or
    // in-flight target. The OLD sequence had two holes:
    //   • F5-A: the demote had NO status filter, so it reset even a PUBLISHED
    //     target (with a providerPostId) back to PENDING_APPROVAL. A later brand
    //     approval re-promoted it and the worker DOUBLE-POSTED — and the demote
    //     ran BEFORE the CAS, so the corruption survived even the 409 path.
    //   • F5-B: between the parent write and here a concurrent brand /approve (or
    //     Ultra dispatch) could release the post to SCHEDULED under a fresh job;
    //     the unfiltered demote then stomped those fresh SCHEDULED targets and
    //     the reHoldClearCas 409'd only afterwards.
    // Fold the reHoldClearCas predicate INTO a `SELECT … FOR UPDATE` tx (the same
    // primitive the retarget path uses): re-read the tuple under the lock, 409 if
    // it moved, 409 if ANY target is PUBLISHING/PUBLISHED, else demote the
    // demotable targets + clear the stale job ATOMICALLY. Every BullMQ side effect
    // stays OUTSIDE and AFTER the commit (#752's "409 before any queue side
    // effect" invariant).
    const reHold = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "ScheduledPost" WHERE "id" = ${id} FOR UPDATE`;
      const locked = await tx.scheduledPost.findUnique({
        where: { id },
        select: { status: true, publishJobId: true, publishTransport: true },
      });
      if (!locked) return { ok: false as const, reason: "gone" as const };
      // Spec §2.1: the targets transaction of THIS save selected Swello for the
      // held post (and the pending sweep may have sent it since). That is this
      // save's own post, not another transport's: its targets were created
      // PENDING_APPROVAL there, so the demote below matches nothing.
      const selectedByThisSave = updated.publishTransport === SWELLO_PENDING_TRANSPORT && (locked.publishTransport === SWELLO_PENDING_TRANSPORT || locked.publishTransport === "SWELLO");
      if (locked.publishTransport !== null && !selectedByThisSave) throw new PostTransportOwnedError();
      // The parent write committed (resolvedStatus, post.publishJobId — untouched).
      // A mismatch means a concurrent writer re-armed the row (e.g. /approve
      // released it to SCHEDULED under a fresh job) — abort so we never null a live
      // job nor stomp fresh targets.
      if (
        locked.status !== resolvedStatus ||
        locked.publishJobId !== post.publishJobId
      ) {
        return { ok: false as const, reason: "stale" as const };
      }
      // Never demote a live/in-flight target — that is the F5-A double-post.
      const liveTargets = await tx.postTarget.findMany({
        where: {
          scheduledPostId: id,
          status: { in: ["PUBLISHING", "PUBLISHED"] },
        },
        select: { status: true },
      });
      if (liveTargets.length > 0) {
        return {
          ok: false as const,
          reason: "live" as const,
          liveCount: liveTargets.length,
        };
      }
      // All targets are demotable — pin them to PENDING_APPROVAL and clear the
      // stale publish job in the SAME locked write window so no interleaving can
      // observe parent-moved-targets-not (or vice versa). By-id writes are safe
      // here: the FOR UPDATE lock + the re-read above ARE the compare-and-set.
      await tx.postTarget.updateMany({
        where: { scheduledPostId: id, scheduledPost: { publishTransport: null } },
        data: { status: "PENDING_APPROVAL" },
      });
      if (post.publishJobId) {
        await tx.scheduledPost.update({
          where: { id, publishTransport: null },
          data: { publishJobId: null },
        });
      }
      return { ok: true as const };
    });
    if (!reHold.ok) {
      if (reHold.reason === "gone") {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
      if (reHold.reason === "live") {
        // Demoting a live target was refused — the corrupted-row shape behind the
        // still-unattributed double-post. Leave a server trail (matches the file's
        // console.warn convention; no BullMQ/target was touched — the tx rolled
        // back before any write).
        console.warn(
          `[posts] re-hold refused for ${id}: ${reHold.liveCount} target(s) already publishing/published — not demoted.`,
        );
      }
      return await legacyPostMutationConflict(id);
    }
    // Stale publish-job removal now that the row is committed PENDING_APPROVAL with
    // a null job — the worker can no longer claim it regardless of this cleanup.
    if (post.publishJobId) {
      try {
        const stale = await postQueue.getJob(post.publishJobId);
        if (stale) await stale.remove();
      } catch {
        /* job may be gone/active — publishJobId mismatch guard aborts it */
      }
    }

    /**
     * ⛳ THE THIRD EXIT — RESTORED, for the same reason as the cancel above.
     * A re-hold disarms the MACHINE rail completely (targets demoted to
     * PENDING_APPROVAL, `publishJobId` nulled, the BullMQ job removed) and left
     * the HUMAN rail fully armed: staff still held a live, blank-status
     * instruction to publish a post that is now sitting in front of an approver.
     * Disarming one rail and not the other is worse than disarming neither,
     * because the machine half is the half anyone watching would check.
     *
     * Placed AFTER the locked demote commits, so a re-hold that 409s (a
     * concurrent /approve released the row, or a target is already publishing)
     * never retracts a row that is still legitimately live.
     */
    await retractStaffSheetRow(
      id,
      post.publishHandoff,
      "this post went back for approval and is on hold.",
    );

    if (!isTutorialPost) {
      const heldCampaign = updated.campaignId
        ? await prisma.campaign.findUnique({
            where: { id: updated.campaignId },
            select: { id: true, name: true, approvalMode: true },
          })
        : null;
      if (
        heldCampaign &&
        (heldCampaign.approvalMode === "DISCORD" ||
          heldCampaign.approvalMode === "SLACK")
      ) {
        const creator = await prisma.user.findUnique({
          where: { id: userId! },
          select: { name: true, email: true },
        });
        notifyApprovalRequest({
          id: updated.id,
          userId: updated.userId,
          description: updated.description,
          scheduledAt: updated.scheduledAt,
          videoId: updated.videoId,
          status: "PENDING_APPROVAL",
          campaign: { id: heldCampaign.id, name: heldCampaign.name },
          user: creator,
        }).catch((err) => {
          console.error(
            "[posts] re-hold notifyApprovalRequest failed (post still held):",
            err,
          );
        });
      }
    }
  }

  // ─── Parent-first LOCKED release (Codex F5) ──────────────────────────────────
  //
  // Bugbot release ("Campaign move leaves held posts stuck"): a HELD post moved
  // off approval is released back to SCHEDULED. Unlike the old code, the parent
  // write above did NOT flip the status (see the F5 note at resolvedStatusUpdate)
  // — the row is still PENDING_APPROVAL here. This closes two holes:
  //   • the release gap: flipping to SCHEDULED in the parent write left the row
  //     briefly (SCHEDULED, stale-job); a retained old job could claim it before
  //     the fresh job was minted. Now status + fresh job commit TOGETHER in one
  //     locked write, so the row is never observable as (SCHEDULED, stale-job).
  //   • the bare-flag target promote: the old promote ran on `releaseFromHold`
  //     even when releaseEligible was false and OUTSIDE any lock. Now it runs
  //     under the FOR UPDATE lock, and never touches a live/in-flight target.
  // Mirrors the brand /approve release (handleApprovalDecision): a passed-due post
  // gets a 5-min buffer, and on enqueue failure we roll the row back to
  // PENDING_APPROVAL so nothing is left SCHEDULED with a phantom publishJobId.
  // Tutorial posts (never enqueued) and drafts (no video) just drop the hold: they
  // still flip to SCHEDULED under the lock but mint NO job.
  // POSTING MAINTENANCE MODE: a release-from-hold is a side effect of a
  // campaign/hold setting change, not a "schedule" click, so the row still
  // flips to SCHEDULED (a plan state) — we only decline to MINT the publish
  // job. `publishJobId` is left null by the branch below, which is exactly the
  // shape the overdue-recovery sweep re-enqueues once posting is back on.
  const releaseEligible =
    !isPostingPaused() &&
    releaseFromHold &&
    !isTutorialPost &&
    Boolean(updated.videoId) &&
    (await prisma.postTarget.count({ where: { scheduledPostId: id } })) > 0;
  if (releaseFromHold) {
    const RELEASE_BUFFER_MS = 5 * 60 * 1000;
    const timeUntilScheduled = updated.scheduledAt.getTime() - Date.now();
    const scheduledTimePassed = timeUntilScheduled <= 0;
    const releaseJobId = `post-${id}-${Date.now()}`;
    const newScheduledAt =
      releaseEligible && scheduledTimePassed
        ? new Date(Date.now() + RELEASE_BUFFER_MS)
        : null;
    // ⛳ V2 DESTINATION SEAM (spec Q4) — BYPASS SITE 1 of 4, CLOSED.
    //
    // This release minted a `publish-post` job for ANY eligible post without
    // consulting `resolvePublishDestination`, so a PRO/MAX post that came off a
    // hold auto-published instead of going to the staff Sheet. It is the
    // sneakiest of the four: a held row carries `publishHandoff = NULL` (the
    // hold path never routes anything), so the worker's handoff lock had nothing
    // to fire on and the sweep exclusion had nothing to exclude — the marker has
    // to be written HERE or it is never written at all.
    //
    // ═══ ⛔ AND IT IS ALSO WHERE THE POST IS PAID FOR (2026-08-12) ═══════════
    //
    // THE HOLE: a premium post created with `creatorRequireApproval: true` is
    // NOT charged at creation — `willPublish: !needsApproval` is false, and
    // `isChargeableScheduleIntent` requires `willPublish` precisely because a
    // held post has no rail yet. The brand's `/approve` releases such a post
    // through `handleApprovalDecision`, which DOES charge. This path — the
    // CREATOR's own release, when the campaign moves off approval or their own
    // "require approval" toggle drops — resolved the destination, marked the row
    // `SHEET_PENDING` and handed the video to the partner with NO charge call
    // anywhere in the block. The partner did the warm-up and the post; the
    // creator paid ZERO credits, permanently. At the 4-platform ceiling that is
    // $2.00 of revenue and $0.80 of partner cost, per post, invisible.
    //
    // The promotion-charge docblock ~1,500 lines above even states the
    // exclusion verbatim — "ordinary edits … approve/release — never touch the
    // credit path" — which was true of the CODE and wrong about the money.
    //
    // ═══ WHY IT MOVED INSIDE THE TRANSACTION ════════════════════════════════
    // The destination used to be resolved out here, before the lock. The charge
    // has to be priced by the post's PLATFORM COUNT, and a count read outside
    // the lock can be changed by a concurrent retarget before the marker
    // commits — three platforms delivered at a two-platform price. So the rail,
    // the count and the debit are ALL resolved inside the same `FOR UPDATE`
    // transaction that writes the marker: one snapshot decides where the post
    // goes, what it costs, and that it goes at all. A retarget takes the same
    // row lock, so it lands entirely before or entirely after.
    //
    // A refusal throws out of the transaction, so the release rolls back whole —
    // the post stays PENDING_APPROVAL, jobless, unmarked, and re-releasable once
    // the creator tops up. That is the same "a refusal leaves the post exactly
    // as unpublishable as it already was" guarantee every other charge site
    // makes, obtained here by rollback rather than by ordering.
    // Flip status → SCHEDULED, promote the held targets, and (when eligible) mint
    // the fresh publish job — ALL under the parent row lock. Re-read the tuple the
    // parent write committed (post.status is still PENDING_APPROVAL because the
    // release does not flip it above); a mismatch means a worker/approve moved the
    // row since, so 409 BEFORE any BullMQ side effect and never re-time/re-job a
    // post that already went live. Never promote a live/in-flight target.
    // A past-due boosted release moves the slot to now + 5 min. That write is a
    // new time on the boosted rail, so it is judged like any other.
    const releaseSlotLimits = effectivePremiumRail && newScheduledAt ? await getBoostedLimits() : null;
    const release = await prisma.$transaction(async (tx) => {
      if (releaseSlotLimits && newScheduledAt) {
        await assertBoostedSlotInTx(tx, {
          connectedAccountIds: (await tx.postTarget.findMany({ where: { scheduledPostId: id }, select: { connectedAccountId: true } })).map((t) => t.connectedAccountId),
          scheduledAt: newScheduledAt,
          excludePostId: id,
          limits: releaseSlotLimits,
        });
      }
      {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id=${updated.userId} FOR UPDATE`;
        if (updated.campaignId) await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${updated.campaignId} FOR UPDATE`;
      }
      await tx.$queryRaw`SELECT "id" FROM "ScheduledPost" WHERE "id" = ${id} FOR UPDATE`;
      const locked = await tx.scheduledPost.findUnique({
        where: { id },
        select: { status: true, premiumRail: true, publishJobId: true, publishTransport: true, userId: true, campaignId: true, targets: { where: explicitSwelloIntentWhere, select: { swelloUseAccountDefaults: true, igFacebookCrosspost: true }, take: 1 } },
      });
      if (!locked) return { ok: false as const, reason: "gone" as const };
      if (locked.publishTransport !== null) throw new PostTransportOwnedError();
      const swelloSelectionEnabled = locked.premiumRail || process.env.SWELLO_SCHEDULE_DISPATCH_ENABLED === "true" || locked.targets?.some(hasExplicitSwelloIntent);
      if (swelloSelectionEnabled &&
          (locked.userId !== updated.userId || locked.campaignId !== updated.campaignId)) {
        return { ok: false as const, reason: "stale" as const };
      }
      if (
        locked.status !== post.status ||
        locked.publishJobId !== post.publishJobId
      ) {
        return { ok: false as const, reason: "stale" as const };
      }
      const liveTargets = await tx.postTarget.findMany({
        where: {
          scheduledPostId: id,
          status: { in: ["PUBLISHING", "PUBLISHED"] },
        },
        select: { status: true },
      });
      if (liveTargets.length > 0) {
        return {
          ok: false as const,
          reason: "live" as const,
          liveCount: liveTargets.length,
        };
      }
      await tx.postTarget.updateMany({
        where: { scheduledPostId: id, status: "PENDING_APPROVAL", scheduledPost: { publishTransport: null } },
        data: { status: "SCHEDULED" },
      });

      if (releaseEligible && swelloSelectionEnabled) {
        // Readiness and selected ownership commit together before any legacy
        // charge/job/handoff. Existing legacy claims are not migrated.
        const ready = await tx.scheduledPost.update({
          where: { id, publishTransport: null },
          data: { status: "SCHEDULED", ...(newScheduledAt ? { scheduledAt: newScheduledAt } : {}) },
        });
        if (await selectSwelloTransportInTx(tx, { scheduledPostId: id, userId: updated.userId })) {
          return { ok: true as const, row: { ...ready, publishTransport: SWELLO_PENDING_TRANSPORT }, toSheet: false, toSwello: true };
        }
        if (locked.premiumRail) throw new PostTransportOwnedError();
      }

      // ⛳ THE ONE RESOLUTION, UNDER THE LOCK. Everything the money depends on —
      // the rail, the plan, the campaign's boost state, the platform count — is
      // read here, in this transaction, and the write below commits with it.
      const releaseDestination = releaseEligible
        ? await resolvePublishDestination(
            {
              origin: "RELEASE_FROM_HOLD",
              userId: updated.userId,
              hasVideo: Boolean(updated.videoId),
              willPublish: true,
              // ⛳ THE RAIL, FROM THE ROW. Since 2026-08-08 the partner rail is
              // a per-post CHOICE, and this path has no `ScheduleIntent` to
              // read it from — it is minting a job for a row that already
              // exists. Omitting it would downgrade an opted-in post to the
              // free API rail AFTER the creator was charged for the partner one.
              premiumRail: updated.premiumRail,
              // ⛳ THE CAMPAIGN GATE, FROM THE ROW — read inside `tx`, so the
              // charge below cannot see a different answer.
              campaignId: updated.campaignId,
              // ⛳ THE SAME DECISION the promotion charge above was posted
              // against, rather than a third independent read of a plan that
              // may have moved since. See `requestEffectivePlan` at the top of
              // `patchHandler`.
              plan: await requestEffectivePlan(),
            },
            tx,
          )
        : "PUBLISH_QUEUE";
      const toSheet = releaseDestination === "EXTERNAL_SHEET";

      // ⛳ AND THIS IS WHERE THE HELD POST IS PAID FOR — see the block comment
      // above the transaction. A no-op for the API rail, and a no-op for a post
      // that already paid (an unheld post sent back for approval). Priced from
      // the row's REAL `PostTarget` count, read by the seam through THIS `tx`,
      // under the same lock a retarget would have to take.
      if (releaseEligible) {
        await recordScheduledPostPublishable(
          {
            origin: "CREATOR_DRAFT",
            userId: updated.userId,
            campaignId: updated.campaignId,
            hasVideo: Boolean(updated.videoId),
            hasTargets: true,
            willPublish: true,
            premiumRail: updated.premiumRail,
            plan: await requestEffectivePlan(),
            tx,
          },
          id,
          releaseDestination,
        );
      }

      // status + fresh job (or a null job for a non-eligible drop-the-hold) commit
      // in ONE write — the row is never (SCHEDULED, stale-job).
      const row = await tx.scheduledPost.update({
        where: { id, publishTransport: null },
        data: {
          status: "SCHEDULED",
          ...(releaseEligible
            ? {
                // One rail or the other, never both and never neither. The
                // Sheet arm nulls publishJobId via SHEET_HANDOFF_CLAIM_DATA, so
                // a stale pre-hold job id can never survive the release.
                ...(toSheet
                  ? SHEET_HANDOFF_CLAIM_DATA
                  : { publishJobId: releaseJobId }),
                ...(newScheduledAt ? { scheduledAt: newScheduledAt } : {}),
              }
            : { publishJobId: null }),
        },
      });
      return { ok: true as const, row, toSheet, toSwello: false };
    }).catch((err: unknown) => {
      // Owner spec Q6: block, and hand the UI every number the buy-top-ups
      // upsell needs. The transaction has rolled back, so the post is still
      // held, jobless and unmarked — the release is simply retryable.
      if (isScheduleCreditsRefusedError(err)) {
        return { ok: false as const, reason: "credits" as const, err };
      }
      throw err;
    });
    if (!release.ok) {
      if (release.reason === "credits") {
        return NextResponse.json(
          {
            error: release.err.message,
            reason: release.err.reason,
            requiredCredits: release.err.requiredCredits,
            balanceCredits: release.err.balanceCredits,
            shortfallCredits: release.err.shortfallCredits,
            buyCreditsUrl: "/pricing",
          },
          { status: 402 },
        );
      }
      if (release.reason === "gone") {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
      if (release.reason === "live") {
        console.warn(
          `[posts] release refused for ${id}: ${release.liveCount} target(s) already publishing/published — not promoted.`,
        );
      }
      return await legacyPostMutationConflict(id);
    }
    // Adopt the locked row so the SSE event + response reflect the released state.
    updated = release.row;
    // Stale pre-hold job removal now that the row committed with a fresh/null job.
    if (post.publishJobId) {
      try {
        const stale = await postQueue.getJob(post.publishJobId);
        if (stale) await stale.remove();
      } catch {
        /* job may be gone/active — publishJobId mismatch guard aborts it */
      }
    }
    // Set only when the rollback below actually WON its compare-and-set, so the
    // response body and the SSE event never announce a release that was undone.
    let releaseRolledBack = false;
    if (release.toSwello) {
      await submitSelectedSwello();
    } else if (releaseEligible && release.toSheet) {
      // ⛳ THE SHEET ARM OF THE RELEASE. The row committed already marked and
      // jobless, so it is unpublishable from this instant; all that remains is
      // to show it to staff.
      //
      // ⛔ NO ROLLBACK ON FAILURE — deliberately unlike the queue arm below. The
      // rollback there exists because a post left SCHEDULED with a phantom job id
      // would never publish; here there is no phantom, the row is durably parked
      // in a state `recoverPendingSheetHandoffs` (lib/sheets/handoff-recovery.ts)
      // owns, and re-holding would additionally risk a SECOND Sheet row on the
      // next release (a failed append is not proof nothing was appended), i.e. a
      // human posting the same video twice.
      //
      // `enqueuePostReminder` is NOT called, matching `handOffToExternalSheet`:
      // that reminder precedes a QUEUED publish job, and there is none. The VA
      // warm-up re-timing still runs — a creator should warm up their account
      // before go-live whether the worker or a human presses publish.
      const written = await writeScheduledPostToHandoffSheet(id);
      if (!written.ok) {
        console.error(
          `[posts] staff-Sheet handoff failed on release for ${id} ` +
            `(${written.kind}): ${written.error} — row stays SHEET_PENDING; the ` +
            `handoff recovery sweep owns it from here.`,
        );
      }
      // TOMBSTONE (2026-08-08): a VA warmup-reminder re-timing block ran here
      // after the Sheet handoff. Deleted with the in-app warmup product.
    } else if (releaseEligible) {
      try {
        await postQueue.add(
          "publish-post",
          { scheduledPostId: id },
          {
            delay: scheduledTimePassed ? RELEASE_BUFFER_MS : timeUntilScheduled,
            jobId: releaseJobId,
          },
        );
        await enqueuePostReminder(id, newScheduledAt ?? updated.scheduledAt);
      } catch (err) {
        // Enqueue failed — UNDO THE WHOLE RELEASE, not just its status. Logged,
        // never thrown.
        //
        // What this restores, and why each piece has to come back together:
        //
        //  • `status` → PENDING_APPROVAL and `publishJobId` → null, so the post
        //    isn't stranded SCHEDULED with a phantom job id.
        //  • `creatorRequireApproval` → its PRE-RELEASE value. THIS IS THE ONE
        //    THE FIRST VERSION MISSED, and leaving it out did not merely make
        //    the rollback incomplete — it made the resulting row UNREACHABLE.
        //    The parent write far above has already committed the falling edge
        //    (`false`); that write is what triggered this release. Restoring
        //    only the status therefore produced
        //    `(PENDING_APPROVAL, creatorRequireApproval = false)`, and NO
        //    in-app path can act on that tuple: `selfHeld` in
        //    components/posts/PlannerSlideout.tsx is
        //    `status === "PENDING_APPROVAL" && creatorRequireApproval === true`,
        //    so neither the toggle nor the release control renders (and
        //    `canEdit` is false); POST /api/posts/[id]/self-approve 404s on
        //    `creatorRequireApproval !== true`; and re-arming the toggle needs
        //    a `false → true` rising edge the creator can no longer perform.
        //    Only the public review link (which gates purely on
        //    `status === PENDING_APPROVAL`) could still free the row, and it is
        //    undiscoverable in-app and may be revoked or expired. The old
        //    comment here claimed "a held post can still be re-released by
        //    re-saving" — it could not.
        //
        //    `post.creatorRequireApproval` (the top-of-handler read), NOT a
        //    hardcoded `true`: `isCampaignChangeOffHeld` also reaches this block
        //    with a post that carries NO creator flag, and inventing one there
        //    would fabricate a self-hold the creator never set — handing them a
        //    /self-approve door onto a hold that was not theirs.
        //
        // NOT restored, deliberately: `scheduledAt`. A passed-due release
        // buffers it 5 minutes forward; the row is held again now, and the next
        // successful release recomputes the buffer from whatever is persisted,
        // so the committed value stays accurate rather than being rewound.
        //
        // ─── AND THE SIBLING STRAND #1200 LEFT BEHIND ─────────────────────────
        //
        // Restoring the flag fixed the CREATOR path. It could not fix the other
        // path into this block, because on that path there is no flag to
        // restore. `isCampaignChangeOffHeld` needs only `PENDING_APPROVAL` + an
        // actual campaign change; a post held by a BRAND carries
        // `creatorRequireApproval` null/false, so the faithful restore above
        // reproduces `(PENDING_APPROVAL, creatorRequireApproval = null)` on the
        // NEW campaign — and when that campaign has no brand, that tuple has NO
        // EXIT EITHER:
        //   - `/self-approve` 404s on `creatorRequireApproval !== true`;
        //   - the brand queue (app/api/brand/approval/route.ts) selects on
        //     `campaign: { brandId }` and `/approve` 404s unless
        //     `post.campaign.brandId === session brandId` — a campaign with no
        //     brand can produce neither;
        //   - re-arming the creator toggle needs `isCreatorHoldRaiseWhileHoldable`,
        //     which requires `post.status === "SCHEDULED"`;
        //   - `canEdit` in components/posts/PlannerSlideout.tsx is
        //     `SCHEDULED || selfHeld`, so the slide-out renders no editor at all
        //     and the row cannot even be moved to another campaign to retry;
        //   - only the public review link (gated purely on the status) remains —
        //     undiscoverable in-app, and revocable/expirable.
        // The creator's sole in-app move is PENDING_APPROVAL → CANCELLED: throw
        // the post away. Exactly the class #1200 set out to eliminate.
        //
        // SO DON'T RE-HOLD INTO A STATE WITH NO DOOR. Re-hold only when the
        // restored row is genuinely exitable:
        //   - `post.creatorRequireApproval === true` → the creator releases it
        //     via /self-approve (and that route's own brand-gate refusal cannot
        //     bite here: it needs `brandId != null`, which is the OTHER arm);
        //   - the FINAL campaign has `brandId != null` → the row lists in that
        //     org's approval queue and `/approve` releases it. `brandId`, NOT
        //     "a live gate": both the queue and /approve key on brandId alone,
        //     so a brand campaign with approval switched off still has a human
        //     who can release the post, and narrowing to `requireApproval ===
        //     true` would strand rows that are perfectly exitable.
        //
        // OTHERWISE LEAVE IT SCHEDULED WITH A NULL JOB, and let
        // lib/posts/recover-scheduled.ts heal it — which it genuinely does for
        // every row that can reach here: `publishableWhere` selects
        // `status SCHEDULED` + `videoId not null` + `targets: { some: {} }`, and
        // `releaseEligible` above already required a video and >0 targets, so
        // the shape matches by construction. It does NOT require a null
        // `publishJobId` (it compare-and-swaps whatever it observed), and the
        // worker refuses to publish a null-job row outright (worker/index.ts
        // "null publishJobId — refusing to publish"), so nulling the phantom id
        // is safe in both directions. The one cost is timing: the sweep's
        // window is `scheduledAt <= now - OVERDUE_GRACE_MS`, so the post
        // publishes a couple of minutes after its slot instead of on it, and a
        // row left >MAX_OVERDUE_MS behind surfaces as a WARN
        // SCHEDULED_POSTS_STRANDED alert — late and visible, not silent and
        // unreachable.
        //
        // This is also the HONEST state. On the campaign-move path the release
        // DECISION was correct — `releaseFromHold` requires `!reHoldForApproval`,
        // and the non-exitable case is precisely the one where the gate has no
        // brand to gate on and no creator flag to honour, i.e. the post really
        // does not need approval. Only the enqueue failed. Re-holding would
        // reverse a decision that was right, so no gate is escaped by declining
        // to: there is nothing left holding this post.
        const restoredCampaignId =
          nextCampaignId !== undefined ? nextCampaignId : post.campaignId;
        const restoredCampaign = restoredCampaignId
          ? await prisma.campaign
              .findUnique({
                where: { id: restoredCampaignId },
                select: { brandId: true },
              })
              .catch(() => null)
          : null;
        // Fails CLOSED toward the self-healing branch: a campaign row that can't
        // be read yields no brandId, so we leave the post SCHEDULED (recoverable)
        // rather than re-hold it into a state we could not prove has a door.
        const reHoldIsExitable =
          post.creatorRequireApproval === true ||
          restoredCampaign?.brandId != null;
        // Scoped to the job we just minted, so a worker/approve that moved the
        // row in the meantime is never clobbered. Identical predicate on BOTH
        // branches — only the `data` differs. `count` tells us whether the CAS
        // won, and EVERYTHING below is conditional on it.
        const rolledBack = await prisma.scheduledPost.updateMany({
          where: { id, status: "SCHEDULED", publishJobId: releaseJobId, publishTransport: null },
          data: reHoldIsExitable
            ? {
                status: "PENDING_APPROVAL",
                publishJobId: null,
                creatorRequireApproval: post.creatorRequireApproval,
              }
            : // Drop ONLY the phantom job id. Status stays SCHEDULED and the
              // targets stay SCHEDULED with it, so parent and targets remain
              // consistent without a second write.
              { publishJobId: null },
        });
        if (rolledBack.count > 0 && !reHoldIsExitable) {
          // Self-healing branch: the row is SCHEDULED with no job, which is
          // exactly what `updated` should report (it was adopted from the
          // release row and still carries `releaseJobId`). No target write —
          // the promote stands, because the release stands.
          updated = { ...updated, publishJobId: null };
        }
        if (rolledBack.count > 0 && reHoldIsExitable) {
          // Demote the targets this release promoted — the exact inverse of the
          // promote above (`PENDING_APPROVAL → SCHEDULED`), so the
          // `status: "SCHEDULED"` filter keeps a PUBLISHING/PUBLISHED target
          // untouched (resetting a PUBLISHED target is the #1199 F5-A
          // double-post shape).
          //
          // The old comment called leaving them SCHEDULED "harmless (the worker
          // only acts on the parent status)". That is TRUE of the worker today
          // — worker/index.ts holds on `post.status === "PENDING_APPROVAL"`
          // before it ever reaches the per-target claim, lib/posts/
          // recover-scheduled.ts re-enqueues only SCHEDULED PARENTS, and every
          // retry/recovery sweep claims a FAILED or PUBLISHING target, never a
          // SCHEDULED one. But it is an unenforced invariant riding on every
          // future reader of PostTarget.status, the per-account status is
          // rendered in the planner, and the path this block says it mirrors
          // (handleApprovalDecision, lib/messaging/index.ts) never has the
          // problem at all because it promotes targets only AFTER the enqueue
          // succeeds. Demoting costs one scoped updateMany and removes the
          // divergence instead of documenting it.
          //
          // Only when the parent CAS won: if it lost, the row belongs to
          // another writer and its targets are that writer's business.
          await prisma.postTarget.updateMany({
            where: { scheduledPostId: id, status: "SCHEDULED", scheduledPost: { publishTransport: null } },
            data: { status: "PENDING_APPROVAL" },
          });
          // `updated` was adopted from the (now reverted) release row, so
          // re-derive it from what we actually wrote — otherwise the response
          // body and the SSE event both report a release that no longer exists.
          updated = {
            ...updated,
            status: "PENDING_APPROVAL",
            publishJobId: null,
            creatorRequireApproval: post.creatorRequireApproval,
          };
          releaseRolledBack = true;
        }
        console.error(
          `[posts] release enqueue failed for ${id}; ` +
            (rolledBack.count === 0
              ? "another writer owns the row — left as-is"
              : reHoldIsExitable
                ? "reset to PENDING_APPROVAL (retryable)"
                : "left SCHEDULED with no job — re-holding it would strand the post; " +
                  "the overdue-recovery sweep will re-enqueue it"),
          err,
        );
      }
    }
    publishPostEvent(id, {
      status: releaseRolledBack ? "PENDING_APPROVAL" : "SCHEDULED",
    });
  }

  // A held (re-entered PENDING_APPROVAL) post never enqueues a publish job —
  // only the brand's /approve does. Gate canEnqueue on !reHoldForApproval.
  // releaseFromHold has its own enqueue above, so exclude it here to avoid a
  // double-enqueue when a release coincides with a fresh scheduledAt.
  // D1: key the re-enqueue on `effectiveScheduledAt` (the SNAPPED slot for a
  // managed row, else the raw client time) — NOT `newDate`. This also covers a
  // managed campaign-move-only edit (no client time change) whose snap shifted
  // the row onto a fresh grid slot: the stale publish job must be re-timed to
  // the snapped instant rather than left at the old time.
  const canEnqueue =
    !isTutorialPost &&
    !reHoldForApproval &&
    !releaseFromHold &&
    Boolean(effectiveScheduledAt) &&
    (updated.status === "SCHEDULED" || isReschedule) &&
    Boolean(updated.videoId) &&
    // #1349 / #1351 / editing-assignment-14: while the row is out at an editor,
    // OR the editor's delivered cut has not been chosen, OR a paid Ripple-pool
    // edit is still open, `videoId` is the creator's
    // RAW clips, so never queue a publish for it. The worker holds the same
    // rows too (worker/index.ts) — that is the real chokepoint; this keeps a
    // raw-clips job from ever reaching the queue in the first place. Nothing is
    // lost: the overdue-SCHEDULED recovery cron enqueues the row once the hold
    // clears, and accepting the cut is itself a PATCH that lands right here.
    // Reasons 1 and 2 read columns this PATCH may have just WRITTEN
    // (`creativePhase`, `videoId`, `editedVideoId`), so they are answered from
    // `updated` — and `worker/__tests__/unaccepted-edit-hold.test.ts` pins this
    // exact spelling as the wiring between the two chokepoints.
    !editorHoldReason(updated) &&
    // ⛳ REASON 3 IS A SEPARATE CONJUNCT, FROM A DIFFERENT ROW, ON PURPOSE.
    //
    // `updated` is a bare `ScheduledPost` — a model row with NO relations — so
    // reason 3 asked of it reads an ABSENT relation, which `editorHoldReason`
    // treats as "there are none": inside that call it fails OPEN. Nothing raw
    // publishes even then (the worker refuses, and its claim re-asserts the
    // predicate in SQL), but every PATCH on a pool-held row still minted a
    // `publishJobId` and a BullMQ job that fired, held, and wrote another WARN
    // PostLog to the creator's Activity list. That leak is real and this closes
    // it.
    //
    // ⛔ WHAT IT MUST NOT DO IS ASK POSTGRES *HERE*. The first repair did —
    // `prisma.scheduledPost.count({ where: { id, ...OPEN_PAID_EDIT_REQUEST_WHERE } })`
    // spliced into this `&&` chain. It was right about the fact and wrong about
    // where to get it: it put a NEW database call on the hot path of every PATCH
    // that was otherwise going to enqueue — i.e. on the publish path of posts
    // with no editor at all — and a call that throws THERE does not hold a post,
    // it 500s the endpoint. Five suites that drive this route (reschedule CAS,
    // retarget CAS, draft finalize, the accounts gate, and the raw-clips hold's
    // own INVERSE cases) went 200 → 500, including the two that assert a post
    // with NO editor still enqueues. A hold that breaks PATCH for every post is
    // worse than the leak it closes.
    //
    // So the fact comes from the relation this handler ALREADY READ at the top
    // of the request (see the `include` on the `findFirst` ~1488). No new call
    // at the decision point, and therefore no new way for this endpoint to fail.
    //
    // ⚠️ IT IS A SNAPSHOT, AND HERE IS THE WINDOW. `post` was read ~3,300 lines
    // up; a concurrent `createEditRequest` landing between that read and this
    // line makes us enqueue a job for a row that has just become held. The cost
    // stays the cosmetic one above (a fired job, a hold, a WARN PostLog) because
    // `worker/index.ts`'s claim `updateMany` carries
    // `NO_OPEN_PAID_EDIT_REQUEST_WHERE` — Postgres re-asserts the predicate in
    // the statement that claims the row, so the raw clips still cannot publish.
    // The count query had the SAME gap, only narrower; neither is transactional
    // with the enqueue.
    //
    // ⚠️ AND NOTHING ON THE WAY HERE CAN HAVE CHANGED THE RELATION. The only
    // door in this handler that creates a pool request is the
    // `RIPPLE_POOL_TARGET` arm (~1913), and that arm RETURNS — see its docblock.
    // Nothing here cancels or delivers one either. So for a single-writer
    // request the snapshot is still true at this line.
    !hasOpenPaidEditRequest(post) &&
    (await prisma.postTarget.count({ where: { scheduledPostId: id } })) > 0;
  // ⛳ SPEC §2.1 (owner, 2026-10-16: "Even without approval, it should still
  // schedule it with Swello, and then, obviously, if it's not approved, don't
  // post it"). A Boosted post this save leaves HELD (the planner's draft
  // finalize, a re-queue that re-holds, a new time on a held row) is selected
  // and scheduled with Swello NOW instead of at approval, so a long approval
  // can no longer run it past the 3-hour window. Approval later only flips
  // the row (lib/messaging handleApprovalDecision). Same editor and target
  // gates as `canEnqueue`; same locked re-read as `rescheduleToSwello`.
  // A finalize that set the accounts already selected Swello in its targets
  // transaction (SWELLO_PENDING): submit it, exactly like rescheduleToSwello.
  const heldToSwello = !isTutorialPost && updated.status === "PENDING_APPROVAL" && updated.premiumRail && (updated.publishTransport === null || updated.publishTransport === SWELLO_PENDING_TRANSPORT) &&
      !updated.publishJobId && !updated.publishHandoff && Boolean(updated.videoId) &&
      (isDraftFinalize || isRequeueToScheduled || reHoldForApproval || newDate !== undefined || swelloHandedBack) &&
      !editorHoldReason(updated) && !hasOpenPaidEditRequest(post) &&
      (await prisma.postTarget.count({ where: { scheduledPostId: id } })) > 0 &&
      (updated.publishTransport === SWELLO_PENDING_TRANSPORT || await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id=${updated.userId} FOR UPDATE`;
        if (updated.campaignId) await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${updated.campaignId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${id} FOR UPDATE`;
        const fresh = await tx.scheduledPost.findUnique({ where: { id } });
        if (!fresh || fresh.publishTransport !== null || fresh.status !== "PENDING_APPROVAL" || fresh.userId !== updated.userId ||
            fresh.campaignId !== updated.campaignId || fresh.publishJobId || fresh.publishHandoff ||
            fresh.scheduledAt.getTime() !== updated.scheduledAt.getTime()) return false;
        return selectSwelloTransportInTx(tx, { scheduledPostId: id, userId: updated.userId });
      }));
  if (heldToSwello) {
    updated = { ...updated, publishTransport: SWELLO_PENDING_TRANSPORT };
    await submitSelectedSwello();
  }
  const rescheduleToSwello = canEnqueue && effectiveScheduledAt &&
      (updated.publishTransport === SWELLO_PENDING_TRANSPORT || ((updated.premiumRail || process.env.SWELLO_SCHEDULE_DISPATCH_ENABLED === "true") &&
      !updated.publishJobId && !updated.publishHandoff && await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id=${updated.userId} FOR UPDATE`;
        if (updated.campaignId) await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${updated.campaignId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id=${id} FOR UPDATE`;
        const fresh = await tx.scheduledPost.findUnique({ where: { id } });
        if (!fresh || fresh.publishTransport !== null || fresh.userId !== updated.userId ||
            fresh.campaignId !== updated.campaignId || fresh.status !== updated.status ||
            fresh.publishJobId !== updated.publishJobId || fresh.publishHandoff !== updated.publishHandoff ||
            fresh.scheduledAt.getTime() !== updated.scheduledAt.getTime()) throw new PostTransportOwnedError();
        return selectSwelloTransportInTx(tx, { scheduledPostId: id, userId: updated.userId });
      })));
  if (rescheduleToSwello) {
    updated = { ...updated, publishTransport: SWELLO_PENDING_TRANSPORT };
    await submitSelectedSwello();
  }
  if (canEnqueue && effectiveScheduledAt && !rescheduleToSwello) {
    if (updated.premiumRail && !updated.publishHandoff && !updated.publishJobId) throw new PostTransportOwnedError();
    // Use a versioned jobId so stale active jobs detect the mismatch and abort.
    const newJobId = `post-${id}-${Date.now()}`;
    // ⛳ V2 DESTINATION SEAM (spec Q4) — BYPASS SITE 2 of 4, CLOSED, AND IT WAS
    // THE WORST OF THEM.
    //
    // The CAS below claims on `publishJobId: post.publishJobId`. A post ALREADY
    // handed to the staff Sheet has `publishJobId = NULL`, so that predicate
    // MATCHED it, minted a job id, and queued a publish — defeating both halves
    // of the double-post guard at once (the marker no longer excludes it from
    // anything, and the worker's `job.id === publishJobId` claim now succeeds).
    // A creator merely dragging a handed-off post to a new time was enough to
    // make Ripple publish a video a human was also about to publish.
    //
    // Rescheduling a handed-off post therefore RE-HANDS IT OFF: back to
    // SHEET_PENDING, and a fresh Sheet row carrying the corrected go-live time.
    // Appending rather than editing in place is why `handoffSheetRowKey`
    // includes the scheduled time — see that function.
    // ⛳ AND IT MUST ALSO HAVE *PAID* — BYPASS SITE 3, THE LAST ONE (2026-08-13).
    //
    // `railLocked` (~1516 above) states this path's whole safety argument: the
    // later re-enqueue paths re-resolve the rail from the row and do NOT
    // re-charge, "only sound while the column cannot change after the charge".
    // The freeze holds the COLUMN still. It cannot hold the CHARGE still —
    // `refundUnplaceableScheduledPost` gives the credits back when a handoff
    // marker write fails, leaving a live `SCHEDULED` row with its video, its
    // targets and `premiumRail = true`, having net-paid nothing. Dragging that
    // post to a new time re-resolved EXTERNAL_SHEET here, marked it and appended
    // it, and the partner delivered a premium post nothing had billed —
    // permanently, since the debit's key stays claimed on the append-only ledger.
    //
    // The other four rail re-resolutions all route through
    // `recordScheduledPostPublishable`, which answers "already paid?" NET and so
    // re-charges a refunded post. This one never calls it, so it asks directly.
    //
    // DOWNGRADE, NEVER REFUSE — the same fail-safe direction every other unmet
    // premium condition takes (`resolvePublishRouting`): the post goes out on the
    // free API rail rather than 4xx-ing a paying customer's drag.
    const rescheduleWantsSheet =
      (await resolvePublishDestination({
        origin: "RESCHEDULE",
        userId: updated.userId,
        hasVideo: Boolean(updated.videoId),
        willPublish: true,
        // ⛳ From the ROW — see RELEASE_FROM_HOLD above. Moving a post an hour
        // later must not move it onto a different rail.
        premiumRail: updated.premiumRail,
        // ⛳ THE CAMPAIGN GATE, FROM THE ROW — see RELEASE_FROM_HOLD above.
        campaignId: updated.campaignId,
        // ⛳ THE SAME DECISION — see RELEASE_FROM_HOLD above. Moving a post an
        // hour later must not re-read a plan that changed in the meantime.
        plan: await requestEffectivePlan(),
      })) === "EXTERNAL_SHEET";
    const rescheduleNetPaid =
      rescheduleWantsSheet && (await premiumPostChargeState(updated.userId, id)).paid;
    // ⛳ ...UNLESS THE PARTNER ALREADY HAS IT (2026-08-14). BOTH GATES ABOVE ASK
    // "SHOULD THIS POST BE PLACED ON THE PARTNER RAIL?" — AND FOR A ROW THAT IS
    // ALREADY THERE, THAT IS NOT THE QUESTION.
    //
    // `resolvePublishDestination` takes no `publishHandoff` argument: it
    // re-derives the rail from the campaign's CURRENT boost state and the
    // creator's CURRENT plan, both of which can move after a post has been
    // handed to staff. `premiumPostChargeState` likewise answers a placement
    // question. So a handed-off row whose campaign was later un-boosted (or
    // that reads net-unpaid) fell to the DOWNGRADE arm.
    //
    // ⛔ AND THE `publishHandoff: null` CAS TERM BELOW THEN TURNED THAT INTO A
    // SILENT LIE, WHICH IS WORSE THAN THE DOUBLE-POST IT PREVENTED. Zero rows
    // matched, neither arm ran, and the handler still answered 200: the creator
    // saw "rescheduled", the Sheet kept the ORIGINAL go-live time, and staff
    // published at the old instant with nothing surfacing until after the fact.
    //
    // The design answer already exists a few lines up — "Rescheduling a
    // handed-off post therefore RE-HANDS IT OFF: back to SHEET_PENDING, and a
    // fresh Sheet row carrying the corrected go-live time." That path is simply
    // never reached, so this makes the marker itself the entitlement it already
    // is in fact.
    //
    // ⚠️ IT CANNOT DOUBLE-CHARGE, AND IT CANNOT BUY A FREE PREMIUM POST:
    //   · This arm takes NO charge at all — that is precisely why the paid-ness
    //     gate was added instead of a debit — so the append-only ledger is not
    //     touched and NET paid-ness is unchanged.
    //   · The state the paid-ness gate exists for is unreachable here.
    //     `refundUnplaceableScheduledPost` is the ONLY refund site for
    //     `SCHEDULED_POST_REF_TYPE`, and it returns without refunding whenever
    //     `publishHandoff !== null` ("the ONE compensating case is a post that
    //     reached NO rail"). A handed-off row cannot have been refunded.
    //   · Refusing would not un-deliver the post either. It is already in front
    //     of a human; declining only decides whether they see the RIGHT time.
    // `!= null`, NOT `!== null`: "handed off" must mean a REAL marker value.
    // An absent/undefined column (a partial select, a fixture) means "we do not
    // know of a handoff", and treating that as one would route every ordinary
    // post to the Sheet arm and silence the publish queue entirely.
    const alreadyHandedOff = updated.publishHandoff != null;
    if (rescheduleWantsSheet && !rescheduleNetPaid && !alreadyHandedOff) {
      console.warn(
        `[posts] post ${id} is opted in to the PREMIUM (partner) rail but has NOT ` +
          `net-paid for it (its PREMIUM_POST charge was refunded). Rescheduling it ` +
          `onto the publish queue instead — handing it to the partner here would ` +
          `deliver a premium post for free, and no charge falls on this path.`,
      );
    }
    const rescheduleToSheet = alreadyHandedOff || rescheduleNetPaid;
    // CAS the fresh publishJobId onto the row BEFORE touching BullMQ (requirement:
    // no queue side effect precedes a successful compare-and-set). The predicate
    // is the status this PATCH wrote plus the publishJobId it preserved from the
    // top-of-handler read (the parent CAS-write above never changed publishJobId).
    // If a concurrent publish / retry roll-up landed between the parent write and
    // here, the row's status/publishJobId no longer match → 0 rows → we skip the
    // ENTIRE enqueue, so we never queue a delayed job over a live/PUBLISHED post
    // (which would leak a phantom job) nor re-time reminders for a published post.
    // The Sheet arm uses the IDENTICAL predicate — only the `data` differs — so
    // a concurrent publish still wins the row and the handoff is skipped.
    const jobCas = await prisma.scheduledPost.updateMany({
      where: {
        id,
        status: updated.status,
        publishJobId: post.publishJobId,
        // ⛳ BYPASS SITE 2, THE OTHER HALF (2026-08-14). The DOWNGRADE arm's
        // predicate is `publishJobId: post.publishJobId`, and a post ALREADY
        // handed to the staff Sheet carries `publishJobId = NULL`
        // (SHEET_HANDOFF_CLAIM_DATA nulls it), so it MATCHED — minting a queue
        // job on a row a human is holding, whose `job.id === publishJobId`
        // claim then succeeds so BOTH publish it.
        //
        // ⚠️ THIS IS NOW A RACE BACKSTOP, NOT THE PRIMARY GUARD. `alreadyHandedOff`
        // above routes every handed-off row to the RE-handoff arm, so in this
        // request's own snapshot `!rescheduleToSheet` already implies a null
        // marker. What is left for this term is the window between that read and
        // this write: a concurrent handoff committing in between would otherwise
        // still be clobbered with a job id.
        //
        // A zero match here therefore means another writer took the row, which
        // is the SAME verdict the `status` / `publishJobId` terms already give —
        // skip the enqueue and let the winner own it. It is no longer reachable
        // on the ordinary, un-raced path, which is what made it a silent
        // "rescheduled" over an un-moved Sheet row.
        // ⛳ AND THE SHEET ARM PINS THE MARKER IT READ (2026-08-14). The arm used
        // to carry NO `publishHandoff` term at all, and its own write changes
        // neither `status` nor `publishJobId` (both are already what the
        // predicate asks for), so a DOUBLE-SUBMITTED reschedule — a double-click,
        // a client retry — had BOTH requests match, both reach
        // `writeScheduledPostToHandoffSheet`, and both append. The writer reads
        // before it appends, but that read is a TOCTOU: if B reads before A
        // appends, both find the key absent and staff get the same video twice.
        //
        // Pinning the marker makes the write self-invalidating: A flips
        // SHEET_WRITTEN → SHEET_PENDING, so B's predicate no longer matches, B
        // gets 0 rows, and the `count === 0` branch below answers 409 instead of
        // reaching Google.
        //
        // ponytail: a row that was ALREADY `SHEET_PENDING` writes the same value
        // back, so two concurrent reschedules of an UNCONFIRMED row can still
        // both match. Bounded — such a row is by definition not yet in front of
        // staff, and `fetchHandoffSheetStaffRows` collapses same-key duplicates —
        // but not closed. Closing it needs a monotonic version column on
        // ScheduledPost (or a `SELECT … FOR UPDATE` held across the Google
        // round-trip, which trades a double-post for a transaction timeout);
        // add the column if this ever bites.
        ...(rescheduleToSheet
          ? { publishHandoff: updated.publishHandoff }
          : { publishHandoff: null }),
        publishTransport: null,
      },
      data: rescheduleToSheet
        ? { ...SHEET_HANDOFF_CLAIM_DATA }
        : { publishJobId: newJobId },
    });
    // ⛳ A CAS THAT MATCHED NOTHING IS NOT A RESCHEDULE (2026-08-14). Every
    // branch below is gated on `count === 1`, and there was no `count === 0`
    // branch anywhere — so a losing request performed NO queue side effect and
    // NO Sheet write, then fell through and answered 200 reporting the new time.
    // Two concurrent reschedules of an ordinary post: A wins and mints job JA at
    // T1, B is told T2 while BullMQ holds only JA at T1. The database and the
    // queue disagree and the response backs the wrong one.
    //
    // ⚠️ BUT ONLY FOR THE RACE THAT IS ACTUALLY WRONG. Two different losses land
    // on `count === 0` and they do NOT deserve the same answer:
    //
    //   · LOST TO A CONCURRENT PUBLISH — the row is now PUBLISHING/PUBLISHED/
    //     PARTIALLY_PUBLISHED. The comment above is right about this one: the
    //     publish wins the row, the enqueue is correctly skipped, and the parent
    //     write that already committed is a legitimate edit. This is a decided,
    //     tested behaviour (`patch-parent-cas.test.ts`, "no leaked job"), so it
    //     stays 200.
    //   · LOST TO A CONCURRENT RESCHEDULE / RE-HANDOFF — the row is still
    //     schedulable, another writer simply took it, and NOTHING was done for
    //     this request. Answering 200 reports a time that no job and no Sheet row
    //     owns. That is the defect.
    //
    // One extra read, on a path that only executes when a race already happened.
    if (jobCas.count === 0) {
      const lost = await prisma.scheduledPost.findUnique({
        where: { id },
        select: { status: true },
      });
      const publishTookIt =
        lost?.status === "PUBLISHING" ||
        lost?.status === "PUBLISHED" ||
        lost?.status === "PARTIALLY_PUBLISHED";
      // A vanished row counts as "someone else took it" — 409, never a 200 that
      // reports a schedule for a post that no longer exists.
      if (!publishTookIt) return await legacyPostMutationConflict(id);
    }
    // ⛳ ADOPT WHAT THE CAS ACTUALLY WROTE (2026-08-14). `updated` is the
    // PRE-CAS row — the `updateMany` above writes columns straight to the
    // database and never refreshes it — so the response body (`{ ...updated }`,
    // ~200 lines below) reported the marker and job id this request had just
    // replaced. Exactly the reasoning the release-rollback block above states
    // for itself: "re-derive it from what we actually wrote — otherwise the
    // response body and the SSE event both report a release that no longer
    // exists." A client that reads `publishHandoff` to decide whether staff own
    // the post would be told SHEET_WRITTEN about a row now SHEET_PENDING.
    if (jobCas.count === 1) {
      updated = {
        ...updated,
        ...(rescheduleToSheet
          ? {
              publishHandoff: "SHEET_PENDING" as const,
              publishHandoffAt: null,
              publishJobId: null,
            }
          : { publishJobId: newJobId }),
      };
    }
    // ⛳ WHAT THE CREATOR ACTUALLY DID (boosted-rail-15, 2026-09-05).
    //
    // This arm is reached by a RESCHEDULE and by a RETARGET alike — the C2
    // re-arm above sets `effectiveScheduledAt` from the row when the target set
    // changed, so `postToAccountIds` lands here with the post's time untouched.
    // Both refusals below were written for the reschedule only, so a retarget
    // refused by a drifted Sheet header answered
    // *"The new time was saved…"* — a sentence about a field the request never
    // carried, on a request that changed no time at all. The refusal now names
    // the field that was sent.
    const reHandoffNoun =
      scheduledAt !== undefined
        ? "its time"
        : postToAccountIds !== undefined
          ? "the accounts it goes to"
          : "it";
    const reHandoffSaved =
      scheduledAt !== undefined
        ? "The new time was saved"
        : postToAccountIds !== undefined
          ? "The new accounts were saved"
          : "Your change was saved";
    if (jobCas.count === 1 && rescheduleToSheet) {
      // Remove the pre-existing delayed job (if any) FIRST: the row is now
      // jobless, so a surviving Redis job would be neutralised by the worker's
      // publishJobId guard anyway, but leaving it wastes a job and churns alerts.
      try {
        if (post.publishJobId) {
          const job = await postQueue.getJob(post.publishJobId);
          if (job) await job.remove();
        }
      } catch {
        // Job may not exist or be active — the publishJobId/handoff guards abort it.
      }
      await cancelPostReminderJob(id);
      // No `enqueuePostReminder` — it precedes a QUEUED publish job and there is
      // none.
      const written = await writeScheduledPostToHandoffSheet(id);
      if (!written.ok) {
        console.error(
          `[posts] staff-Sheet handoff failed on reschedule for ${id} ` +
            `(${written.kind}): ${written.error}`,
        );

        // ⛳ STAFF HAVE ALREADY PUBLISHED IT — PUT THE ROW BACK (2026-08-14).
        //
        // The writer refuses to append when the Sheet shows a filled "Posted at"
        // for this post at another slot (see its ALREADY_PUBLISHED guard). By the
        // time we learn that, this request has already committed the NEW time and
        // re-marked the row SHEET_PENDING — and BOTH of those writes destroy the
        // record of the publish that DID happen: the write-back keys on the row's
        // CURRENT `scheduledAt` (lib/sheets/handoff-writeback.ts), so a row moved
        // to T1 can never again match the answered T0 row, and `SHEET_PENDING` is
        // not in the write-back's scan set at all. The post would stay SCHEDULED
        // forever with SCHEDULED targets, no PlatformPost, and no earnings, for a
        // video that is live on the creator's account.
        //
        // Restoring the exact pre-request triple puts it back in the write-back's
        // path, so the next 60s tick settles the T0 publish normally. CAS'd on
        // SHEET_PENDING so a concurrent winner is never clobbered.
        if (written.kind === "ALREADY_PUBLISHED") {
          await prisma.scheduledPost.updateMany({
            where: { id, publishHandoff: "SHEET_PENDING", publishTransport: null },
            data: {
              scheduledAt: post.scheduledAt,
              publishHandoff: post.publishHandoff,
              publishHandoffAt: post.publishHandoffAt,
            },
          });
          return NextResponse.json(
            {
              error:
                `This post has already been published, so ${reHandoffNoun} ` +
                `cannot be changed. Refresh to see its published state.`,
              reason: "already-published",
              scheduledAt: post.scheduledAt.toISOString(),
            },
            { status: 409 },
          );
        }

        // ⛳ AND EVERY OTHER FAILURE STOPS BEING A 200 (2026-08-14). This used to
        // log and fall through, so the creator was told the new time while staff
        // kept a LIVE row at the OLD one — the writer returns before
        // `retractSupersededRows` on a token or read failure, so the old row is
        // neither retracted nor replaced. That is the same "SILENT LIE" this
        // block's own comment names 100 lines up, left standing on the failure
        // path. The row is genuinely SHEET_PENDING and the recovery sweep owns it;
        // the response now says so instead of claiming the move landed.
        return NextResponse.json(
          {
            error:
              `${reHandoffSaved} but our publishing partner could not be told ` +
              `about it yet, so this post is on hold until it is. Try again in a ` +
              `few minutes.`,
            reason: "handoff-write-failed",
            publishHandoff: "SHEET_PENDING",
          },
          { status: 502 },
        );
      }
    } else if (jobCas.count === 1) {
      try {
        // HARDENING (MEDIUM — correct jobId lookup): every enqueue site uses a
        // VERSIONED jobId `post-<id>-<Date.now()>` (see POST /api/posts, the
        // re-enqueue just below, and the drive-watch worker). The old lookup
        // used the un-versioned `post-${id}`, which can NEVER match, so the
        // stale delayed/active job was never removed — it survived in Redis and
        // only got neutralised later by the worker's publishJobId-mismatch guard
        // (wasted job + alert churn on the hot reschedule path). Use the row's
        // stored versioned id instead so the real job is removed here.
        if (post.publishJobId) {
          const job = await postQueue.getJob(post.publishJobId);
          if (job) await job.remove();
        }
      } catch {
        // Job may not exist or be active — that's fine, publishJobId mismatch will abort it
      }

      const delayMs = Math.max(0, effectiveScheduledAt.getTime() - Date.now());
      await postQueue.add(
        "publish-post",
        { scheduledPostId: id },
        { delay: delayMs, jobId: newJobId }
      );

      // Re-time the warm-up reminder for the new publish time: remove the old
      // delayed reminder (BullMQ treats a duplicate jobId as a no-op, so we must
      // clear it before re-adding) then re-enqueue against the new time.
      await cancelPostReminderJob(id);
      await enqueuePostReminder(id, effectiveScheduledAt);

      // TOMBSTONE (2026-08-08): a reschedule used to do THREE more things here,
      // all belonging to the in-app warmup product: cancel the VA warmup
      // reminders and re-schedule them against the new slot; CANCEL any
      // PENDING/RUNNING bot `EngagementSession` rows for the post; remove the
      // stale `warmup-pre/post-<id>-<acct>` BullMQ jobs and recompute
      // `ScheduledPost.warmupScheduled` against the remaining eligible targets.
      // The reminders, the queue and the column are all gone.
    }
  }

  // When the post is being cancelled, remove the outstanding pre-publish
  // reminder so it never fires for a post that will not publish.
  // (TOMBSTONE 2026-08-08: this also cancelled the bot's warmup jobs and the VA
  // warmup reminders, and cleared `ScheduledPost.warmupScheduled`.)
  if (updated.status === "CANCELLED") {
    try {
      await cancelPostReminderJob(id);
      // TOMBSTONE (2026-08-08): a `warmupScheduled: false` write lived here, to
      // hide the "Cancel warmup" button on a cancelled post. It went with the
      // in-app warmup product.
    } catch (err) {
      console.warn(`[posts] Failed to cancel the reminder job on status=CANCELLED for ${id}:`, err);
    }

    /**
     * ⛳ THE FIRST EXIT — RESTORED. The catch-up merge kept the video-detach and
     * hard-delete call sites (see `retractStaffSheetRow`'s docblock, which names
     * FOUR) and dropped this one, so a creator could cancel a post that had
     * already been handed to the partner's staff Sheet and the row stayed LIVE
     * with a blank Ripple-status cell. A human then publishes, to a real
     * audience, a post the creator withdrew. Exactly the asymmetry the boosted
     * refund above was restored for, on the same status transition.
     *
     * Best-effort, never fatal: refusing here would leave the creator unable to
     * call their own post off. `retractStaffSheetRow` alerts CRITICAL on
     * failure, so it is never silent, and `handoff == null` short-circuits so an
     * ordinary cancel still pays no Google round-trip.
     */
    await retractStaffSheetRow(
      id,
      post.publishHandoff,
      "the creator cancelled this post.",
    );

    /**
     * ⛳ SAME MONEY AS DELETE — RESTORED. Cancelling a boosted post left the
     * PREMIUM_POST debit in place, so the creator paid 0.5 credits per platform
     * for a video nobody will ever publish. The DELETE half of this rule
     * survived the catch-up merge and the CANCEL half did not, which is how the
     * asymmetry hid: deleting a boosted post refunded, cancelling the identical
     * post did not.
     *
     * ⛔ NOT A SECOND REFUND PATH. It is the SAME call the delete path makes:
     * `targetCount: 0, onPremiumRail: false` reconciles THIS POST's cost to
     * zero. Scoped to (SCHEDULED_POST, postId), so it can never claw back the
     * campaign's monthly BOOSTED_CAMPAIGN fee.
     *
     * ⛔ FAILS CLOSED. The post is already CANCELLED and unpublishable. If the
     * ledger write fails, answer 502 so the client retries — a retried cancel
     * on a CANCELLED row is a no-op on status and a fixpoint on the ledger.
     *
     * ⚠️ THE FREEZE OWNS THE OTHER HALF. A cancel inside the 3-hour boosted
     * window is refused above and never reaches here: that post is still going
     * out, so it stays charged.
     *
     * Gated on `post.premiumRail` (the row as READ, not `updated`) so an
     * ordinary cancel pays no User read and no transaction.
     */
    if (post.premiumRail) {
      const cancelPlan = await requestEffectivePlan();
      try {
        await prisma.$transaction((tx) =>
          reconcilePremiumPostCharge({
            tx,
            userId: post.userId,
            plan: cancelPlan,
            postId: id,
            targetCount: 0,
            onPremiumRail: false,
            origin: "CREATOR_API",
          }),
        );
      } catch (err) {
        console.error(
          `[posts] FAILED to refund the boosted credits for ${id} on cancel; the post is ` +
            `CANCELLED and the refund is retryable:`,
          err,
        );
        publishPostEvent(id, { status: "CANCELLED" });
        return NextResponse.json(
          {
            error:
              "This post has been cancelled and will not publish, but we could not " +
              "return its boosted credits yet. Retry the cancel in a few minutes — " +
              "you will not be charged for a post that never goes out.",
            reason: "boosted-refund-failed",
            cancelled: true,
            status: "CANCELLED",
          },
          { status: 502 },
        );
      }
    }
  }

  // Notify SSE subscribers of the update. Include creativePhase so the
  // planner can react to phase changes in realtime (per codex pre-design
  // point 6 — without this, rows lag the new phase grouping until the
  // next 15s poll). FIX 4: include sortOrder too so cross-tab DnD stays
  // in sync without waiting for the polling refresh.
  publishPostEvent(id, {
    status: updated.status,
    creativePhase: updated.creativePhase,
    sortOrder: updated.sortOrder,
    footageApprovedAt: updated.footageApprovedAt?.toISOString() ?? null,
    // Emit the SNAPPED slot (effectiveScheduledAt), not the raw client time, so
    // the planner shows the actual stored time for a VA-grid-managed reschedule.
    ...(effectiveScheduledAt
      ? { scheduledAt: effectiveScheduledAt.toISOString() }
      : {}),
  });

  // Editor/VA team-staff notifications (best-effort, money-free).
  const videoLabel =
    (updated.description?.trim() || updated.script?.trim() || "") as string;
  if (footageNotifyEditors) {
    // The creator's own revision note reaches the editor the same way the VA's
    // does (lib/va/brand-decision.ts) — in the notification body, keyed on the
    // NEW editRevisionCount so a second round is not deduped away as the first.
    const notify =
      footageAction === "REQUEST_REVISION"
        ? () =>
            notifyEditorsRevisionRequested({
              creatorUserId: userId!,
              postId: id,
              videoLabel,
              ...(revisionNote ? { note: revisionNote } : {}),
              revisionCount: updated.editRevisionCount,
            })
        : () =>
            notifyEditorsVideoHandedOff({
              creatorUserId: userId!,
              postId: id,
              videoLabel,
              // The editor the creator PICKED, already verified as assigned.
              // Without this every assigned editor in every org was told, which
              // is the cross-org leak the send path must not recreate.
              editorUserId: handOffEditorChoice,
              note: parsed.data.handOffNotes || undefined,
            });
    void notify().catch((err) =>
      console.warn(`[posts] editor notify failed for ${id}:`, err),
    );
  }
  if (newDate && !post.scheduledAt) {
    void notifyVaVideoScheduled({
      creatorUserId: userId!,
      postId: id,
      videoLabel,
    }).catch((err) =>
      console.warn(`[posts] VA scheduled notify failed for ${id}:`, err),
    );
  }

  // ATTACH PATH 2 of 7 — creator uploads a video onto an EXISTING videoless
  // planner row. This is the owner's "when a creator has a video on the row,
  // either they upload it..." case, and the only Vercel path that ATTACHES
  // rather than creates.
  //
  // Gated on `videoId !== undefined` (the request actually carried one), not on
  // the row now having a video: a PATCH that only moves the schedule must not
  // touch a link the brand already holds. The sync itself is idempotent, so the
  // gate is an optimisation, not a correctness requirement — but re-running it
  // on every unrelated PATCH would put a pointless read on the hot planner path.
  //
  // Placed AFTER every write path has committed and read the row fresh, so a
  // retarget/release transaction that rolled back cannot leave us minting for a
  // video the row no longer has.
  // Strip the raw link columns from the PATCH response for the same reason the
  // GET does: the client gets the derived `reviewLink` URL, never the bearer
  // token itself. On a video attach, re-read AFTER mint — `updated` was
  // snapshotted before syncReviewLinkForPostSafe wrote the token, so deriving
  // from it would omit the URL the blank-draft early-attach UI needs under
  // the upload. Non-attach PATCHes keep the prior shape (no derived field).
  // ── DETACH DISARMS THE ROW (cross-review finding, 2026-07-30) ─────────────
  // `videoId: null` became persistable (zod `.nullable()` + the `!== undefined`
  // write above), which fixed the silent-drop bug but left a SCHEDULED row with
  // no video and its delayed BullMQ job STILL ARMED — `baseUpdateData` never
  // touches `publishJobId`, and the only code that clears it is gated on
  // `reHoldForApproval`, which a plain detach does not trigger. At `scheduledAt`
  // the retained job then claims the post, flips it to PUBLISHING, finds no
  // video, and marks it FAILED.
  //
  // So a detach must do THREE things, not one:
  //   1. REVOKE the public review link. The resolve-time `videoId` gate already
  //      makes it unusable, but the token stays live, so a later re-attach would
  //      resurrect the SAME URL pointing at different content. Revoking is the
  //      durable kill (and `resolveReviewLink` checks revocation first).
  //   2. clear `publishJobId`, so the worker's own publishJobId-gated guard
  //      aborts even if the job survives in Redis; and
  //   3. remove the queued job.
  //
  // ORDER IS DB-FIRST, matching `lib/review-link/cancel.ts`: the CAS is guarded
  // on the exact `publishJobId` we read, so a concurrent reschedule that minted
  // a NEW job can never be clobbered, and losing the race is harmless because
  // the worker re-checks both columns before publishing.
  const detachedVideoId =
    videoId === null && post.videoId != null ? post.videoId : null;
  if (detachedVideoId) {
    await revokeReviewLinksForVideo(detachedVideoId);

    // ⛳ THE FOURTH EXIT (2026-08-14). A detach disarms the MACHINE rail — the
    // review link, `publishJobId`, the queued job — and left the HUMAN rail
    // untouched: the Sheet row still names the video file and its storage path,
    // still reads blank in the Ripple-status column, and a staff member would
    // publish content the creator has taken off the post. Same call, same
    // best-effort contract as cancel.
    //
    // NOT re-appended on a later re-attach, and that is the safe direction: a
    // retracted row plus a `SHEET_WRITTEN` marker means the post does not go out
    // and the write-back's OVERDUE alert says so, whereas a live row for a video
    // that was swapped means a human publishes the wrong content.
    await retractStaffSheetRow(
      id,
      post.publishHandoff,
      "the creator removed the video from this post.",
    );

    if (post.publishJobId) {
      const disarmed = await prisma.scheduledPost.updateMany({
        where: { id, publishJobId: post.publishJobId, videoId: null, publishTransport: null },
        data: { publishJobId: null },
      });
      // Winner only — mirrors cancel.ts. Non-fatal: the row already has a null
      // publishJobId, and the worker's guard no-ops on the mismatch.
      if (disarmed.count > 0) {
        try {
          const stale = await postQueue.getJob(post.publishJobId);
          if (stale) await stale.remove();
        } catch {
          /* job already gone or active — the publishJobId guard aborts it */
        }
      }
    }
  }

  // ── "REQUIRE APPROVAL" OWNS THE PUBLIC LINK (owner, 2026-08-20) ───────────
  // Opting out deletes the post's review link; opting back in restores one at a
  // NEW url. What "deleted" and "restored" mean, and what a holder of the old
  // url sees, are argued in `lib/review-link/approval-toggle.ts`.
  //
  // Runs ONLY on a genuine CHANGE, because a restore ROTATES the token: firing
  // it whenever the client merely re-sent the same value would break a url the
  // creator had already shared. `post` is the pre-write read, so the comparison
  // is against the value the row held before this request. `null` and `false`
  // are both "no hold" here (matching the composer and /self-approve), so a
  // NULL legacy row switched ON is a change and a NULL row switched OFF is not.
  //
  // A FORCED hold (a resubmit, or a video swap that superseded an approval) is
  // excluded, and that is not an oversight. It is the system re-holding a post,
  // not the creator working the toggle, so the owner's rule does not describe
  // it — and the link on those paths is ALREADY owned by the auto-mint, which
  // rotates on the new video the resubmit gate forces the creator to attach.
  // Acting here would also be actively wrong: a forced hold OVERRIDES the
  // client's value, so a request carrying `false` lands `true` in the column,
  // and `denied-post-gate.test.ts` pins that this write touches no review-link
  // column at all ("rotation is reviewLinkVideoId's job").
  if (
    !forcesReviewHold &&
    nextCreatorRequireApproval !== undefined &&
    nextCreatorRequireApproval !== (post.creatorRequireApproval === true)
  ) {
    await applyApprovalToggleToReviewLinkSafe(id, nextCreatorRequireApproval);
  }

  // ⛳ THE FIFTH EXIT THAT ISN'T AN EXIT (2026-08-15). See `syncStaffSheetRow`.
  //
  // Gated on the request BODY carrying a Sheet-visible field, not on a value
  // diff: a body-shape check cannot silently miss a column the way a hand-written
  // diff of five fields eventually does, and it keeps an ordinary planner drag
  // (`sortOrder` only) off the Google round-trip entirely.
  //
  // The three states that have their OWN repair are excluded explicitly rather
  // than left to the sync's own skip: cancel, detach and re-hold all retract the
  // row, and that retraction is BEST-EFFORT — if it failed, `ripple_status` is
  // still blank and the sync would happily rewrite fresh content into a row that
  // is supposed to be dead.
  const sheetVisibleFieldSent =
    description !== undefined ||
    hashtags !== undefined ||
    videoId !== undefined ||
    postToAccountIds !== undefined;
  let handoffSheetStale: { kind?: string; error?: string } | undefined;
  // ⛳ AND INSIDE THE FREEZE THE ROW IS LEFT ALONE ENTIRELY (2026-08-15).
  //
  // The same instinct as the `post_link`-filled branch inside
  // `syncHandoffSheetRowContent`, applied EARLIER: there the row is left alone
  // because a staff member has already answered it; here because one may already
  // be acting on it. Rewriting the caption or the video link under someone
  // mid-post is the exact damage the window exists to prevent, and unlike a
  // reschedule or a cancel this arrives on an edit the owner did NOT ask to
  // refuse — so the edit is saved and only the Sheet write is withheld.
  //
  // The creator is told, rather than left to assume it propagated: the response
  // carries `boostedFreezeActive`, so the UI can say the change will not reach
  // the copy going out.
  const boostedFreezeActive = boostedChangeFrozenFrom(updated) !== null;
  if (
    sheetVisibleFieldSent &&
    updated.publishHandoff != null &&
    updated.status !== "CANCELLED" &&
    updated.videoId != null &&
    !reHoldForApproval &&
    !boostedFreezeActive
  ) {
    const synced = await syncStaffSheetRow(id, updated.publishHandoff);
    if (!synced.ok) handoffSheetStale = { kind: synced.kind, error: synced.error };
  }

  if (videoId !== undefined) {
    await syncReviewLinkForPostSafe(id);
    const linkRow = await prisma.scheduledPost.findUnique({
      where: { id },
      select: {
        videoId: true,
        creativePhase: true,
        editedVideoId: true,
        editClaimDueAt: true,
        editDeliveryDueAt: true,
        plannedEditRequests: { select: EDIT_HOLD_REQUEST_SELECT },
        batchEditRequest: { select: EDIT_HOLD_REQUEST_SELECT },
        autoFeedbackOverride: true,
        reviewPublicId: true,
        reviewLinkExpiresAt: true,
        reviewLinkRevokedAt: true,
        user: { select: { reviewLinksDisabled: true } },
      },
    });
    return NextResponse.json({
      ...updated,
      ...REVIEW_LINK_RAW_COLUMNS,
      ...(swelloSubmitStatus ? { held: updated.status === "PENDING_APPROVAL", swello: swelloSubmitStatus } : {}),
      ...(swelloSubmitStatus && updated.status === "PENDING_APPROVAL" ? await heldApprovalSaveFields(id).catch(() => ({})) : {}),
      ...(scheduleWarning ? { scheduleWarning } : {}),
      ...(handoffSheetStale ? { handoffSheetStale } : {}),
      ...(creditsAdjustment ? { creditsAdjustment } : {}),
      ...(editingCreditsRefunded > 0 ? { editingCreditsRefunded } : {}),
      ...(boostedFreezeActive ? { boostedFreezeActive: true } : {}),
      reviewLink: linkRow
        ? buildReviewLinkSurface({
            videoId: linkRow.videoId,
            autoFeedbackOverride: linkRow.autoFeedbackOverride,
            ownerLinksDisabled: linkRow.user?.reviewLinksDisabled ?? false,
            creativePhase: linkRow.creativePhase,
            editedVideoId: linkRow.editedVideoId,
            editClaimDueAt: linkRow.editClaimDueAt,
            editDeliveryDueAt: linkRow.editDeliveryDueAt,
            plannedEditRequests: linkRow.plannedEditRequests,
            batchEditRequest: linkRow.batchEditRequest,
            reviewPublicId: linkRow.reviewPublicId,
            reviewLinkExpiresAt: linkRow.reviewLinkExpiresAt,
            reviewLinkRevokedAt: linkRow.reviewLinkRevokedAt,
          })
        : null,
    });
  }

  return NextResponse.json({
    ...updated,
    ...REVIEW_LINK_RAW_COLUMNS,
    ...(swelloSubmitStatus ? { held: updated.status === "PENDING_APPROVAL", swello: swelloSubmitStatus } : {}),
    ...(swelloSubmitStatus && updated.status === "PENDING_APPROVAL" ? await heldApprovalSaveFields(id).catch(() => ({})) : {}),
    ...(scheduleWarning ? { scheduleWarning } : {}),
    ...(handoffSheetStale ? { handoffSheetStale } : {}),
    ...(creditsAdjustment ? { creditsAdjustment } : {}),
    ...(editingCreditsRefunded > 0 ? { editingCreditsRefunded } : {}),
    ...(boostedFreezeActive ? { boostedFreezeActive: true } : {}),
  });
}

/**
 * ⛳ THE COMPENSATION SETTLES HERE, OUTSIDE EVERY `return` IN THE HANDLER —
 * see `PromotionChargeReceipt` at the top of this file for the whole argument.
 *
 * INSIDE the JSON boundary, not outside it, so a throw is settled BEFORE the
 * boundary converts it into a 500 — otherwise a 500 would look like a response
 * this wrapper never saw and the credits would stay taken.
 *
 * ⛔ NOT `if (!res.ok)` ANY MORE. A 200 is not proof of a rail — `canEnqueue`
 * (~1,900 lines into `patchHandler`) gates placement on seven conditions, and
 * a request can clear every OTHER guard in the handler, satisfy none of the
 * three named `legitimatelyDeferred` exceptions, and still return 200 with
 * the row parked on neither rail (the recorded `gainsVideo` defect was one
 * instance of this shape; `canEnqueue`'s other conditions are the same class
 * of bug waiting to happen). Settlement now runs on EVERY exit and is a
 * verified no-op whenever the row actually landed or was legitimately
 * deferred — see the docblock above `PromotionChargeReceipt`.
 */
export const PATCH = routeHandler(
  "posts/[id] PATCH",
  async (req: NextRequest, ctx: Params) => {
    const receipt: PromotionChargeReceipt = {};
    try {
      const res = await patchHandler(req, ctx, receipt);
      if (!res.ok || !receipt.legitimatelyDeferred) {
        await settlePromotionCharge(receipt);
      }
      return res;
    } catch (err) {
      await settlePromotionCharge(receipt);
      if (err instanceof PostTransportOwnedError) return postTransportConflictResponse();
      // A concurrent save of this post won (D6): say so, never blame the accounts.
      if (err instanceof SwelloSettingsStaleRefusal) return NextResponse.json({ error: swelloRefusalCopy("STATE_CHANGED"), code: "STATE_CHANGED" }, { status: 409 });
      if (err instanceof SwelloTikTokSettingsRefusal) return NextResponse.json({ error: err.message, code: "SWELLO_TIKTOK_DEFAULTS_REFUSED" }, { status: 409 });
      if (err instanceof BoostedSlotRefusal) return NextResponse.json(err.body(), { status: err.status });
      // A HAND_OFF lost to a job committed under the row lock: rolled back,
      // nothing written, nobody notified.
      if (err instanceof HandOffJobTakenError) return NextResponse.json({ error: err.message }, { status: 409 });
      throw err;
    } finally {
      if (receipt.swelloHandedBackPostId) await restoreHandedBackSwelloPost(receipt.swelloHandedBackPostId);
    }
  },
);

// ─── DELETE ───────────────────────────────────────────────────────────────────

const SWELLO_CANCEL_JOURNAL_SELECT = { id: true, action: true, state: true, revision: true, accountMappingId: true, requestBody: true, remoteContentId: true, remotePostId: true, receiptObservedAt: true, receiptConfirmedAt: true } as const;
type SwelloCancelJournalRow = Prisma.SwelloOperationGetPayload<{ select: typeof SWELLO_CANCEL_JOURNAL_SELECT }>;
/** The live revision's cancellation: its CANCEL rows, and how many of its
 * accounts are confirmed off Swello (K17: never an older revision's rows). */
function liveSwelloCancellation(journal: SwelloCancelJournalRow[]) {
  const { group, tied } = currentSwelloScheduleGroup(journal);
  const cancels = tied.filter(op => op.action === "CANCEL");
  const cancelledCount = group.filter(schedule => cancels.some(op => op.state === "CANCEL_CONFIRMED" && isTiedToSwelloSchedule(op, schedule.id))).length;
  return { cancels, expected: group.length, cancelledCount, complete: group.length > 0 && cancelledCount === group.length };
}

async function deleteHandler(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const impersonating = await guardAdminImpersonation();
  if (impersonating) return impersonating;

  const { id } = await params;
  const post = await prisma.scheduledPost.findFirst({
    where: { id, userId: userId! },
    include: {
      // ⛳ NO `_count.scheduledPosts` HERE ANY MORE (publishing-07). "How many
      // posts own this video" decides whether the delete tail may touch the
      // Video row — `ScheduledPost.video` is `onDelete: Cascade` — and it is
      // now counted fresh, next to that decision, so it cannot be stale and
      // cannot default to "no siblings" when it is missing. See the guard.
      video: { select: { id: true, storagePath: true } },
      engagementSessions: { select: { id: true } },
      // `plannedEditRequests` — see `AutoShellFields.hasEditRequest`. A row the
      // creator already paid an editor for must never be mistaken for an empty
      // daily shell and soft-cancelled out of the planner.
      //
      // `editAssets` is counted because STAGED CLIPS ARE FOOTAGE — see the
      // emptyOnly guard below.
      _count: {
        select: { targets: true, plannedEditRequests: true, editAssets: true },
      },
      // The LIVE ones, separately: a job still out at an editor is what makes
      // the delete itself a refusal (below). Status literals rather than the
      // `EDIT_REQUEST_STATUS` map, the same way `lib/editor/videos.ts` spells
      // `creativePhase` — this file must not pull the editing domain module in
      // for one `where`.
      plannedEditRequests: {
        where: { status: { in: ["AVAILABLE", "CLAIMED"] } },
        select: { id: true },
        take: 1,
      },
      batchEditRequest: { select: EDIT_HOLD_REQUEST_SELECT },
    },
  });
  if (!post) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (post.publishTransport === SWELLO_PENDING_TRANSPORT) {
    if (_req.nextUrl.searchParams.get("emptyOnly") === "1" && (post.videoId || post._count.editAssets > 0)) {
      return NextResponse.json({ error: "This row has footage now, so it was left alone." }, { status: 403 });
    }
    // Keep the durable owner and stored footage. Only the local empty-journal
    // helper may cancel; any remote attempt needs its own confirmed protocol.
    const cancelled = await cancelPendingSwelloPost({ userId: userId!, scheduledPostId: id,
      ...(_req.nextUrl.searchParams.get("emptyOnly") === "1" ? { emptyOnly: true } : {}),
    });
    if (cancelled.status === "BLOCKED" && cancelled.reason === "HAS_FOOTAGE") {
      return NextResponse.json({ error: "This row has footage now, so it was left alone." }, { status: 403 });
    }
    // B6/B12: each refusal in its own words, never the transport-owned 409.
    if (cancelled.status !== "CANCELLED") return NextResponse.json({ error: swelloRefusalCopy(cancelled.reason), code: cancelled.reason }, { status: cancelled.reason === "NOT_FOUND" ? 404 : 409 });
    publishPostEvent(id, { status: "CANCELLED" });
    return NextResponse.json({ success: true, cancelled: true, ...cancelled });
  }
  if (post.publishTransport === "SWELLO") {
    const input = { userId: userId!, scheduledPostId: id, emptyOnly: _req.nextUrl.searchParams.get("emptyOnly") === "1" };
    try {
      // A recorded provider fact must remain locally recoverable with dispatch
      // off. This path never starts a sibling request or deletes stored media.
      const journal = await prisma.swelloOperation.findMany({ where: { scheduledPostId: id }, select: SWELLO_CANCEL_JOURNAL_SELECT });
      if (journal.length > 0 && journal.every(op => op.action === "SCHEDULE" && op.state === "INTENT")) {
        // This read selects a path only; the helper rechecks the entire paid
        // group and absence of attempts under dispatcher-compatible locks.
        const cancelled = await cancelPristineSwelloPost(input);
        publishPostEvent(id, { status: "CANCELLED" });
        return NextResponse.json({ success: true, ...cancelled, refreshRequired: true });
      }
      // Only the live (newest) revision counts: an older revision's
      // cancellations are history (K17).
      const live = liveSwelloCancellation(journal);
      const proofs = live.cancels.filter(op => op.state === "CANCEL_OBSERVED");
      const confirmed = live.cancels.filter(op => op.state === "CANCEL_CONFIRMED");
      const alreadyComplete = live.complete;
      if (proofs.length || alreadyComplete) {
        // Even an idempotent result gets the finalizer's locked tenant/group
        // validation; a disabled switch must not turn success into failure.
        for (const proof of proofs.length ? proofs : confirmed.slice(0, 1)) await finalizeRemoteSwelloCancellation(input, proof.id);
      } else {
        if (input.emptyOnly && (post.videoId || post._count.editAssets > 0)) {
          return NextResponse.json({ error: "This row has footage now, so it was left alone.", code: "SWELLO_CANCEL_HAS_FOOTAGE" }, { status: 403 });
        }
        const result = await cancelRemoteSwelloPost(input);
        if (result.status === "DISABLED" && result.results.length === 0) return NextResponse.json({ error: "Partner cancellation is not enabled. Your post has not been deleted.", code: "SWELLO_CANCEL_DISABLED", refreshRequired: true }, { status: 409 });
      }
      const { expected, cancelledCount, cancels: cancellations, complete } = liveSwelloCancellation(await prisma.swelloOperation.findMany({ where: { scheduledPostId: id }, select: SWELLO_CANCEL_JOURNAL_SELECT }));
      // Every account is off Swello: the post itself is cancelled too, also
      // one the approval deadline left held, or a refused resend left FAILED
      // (K17). A reschedule that re-opened it meanwhile wins the lock.
      if (complete && await closeCancelledSwelloPost(input)) {
        publishPostEvent(id, { status: "CANCELLED" });
        return NextResponse.json({ success: true, cancelled: true, cancelledCount, refreshRequired: true });
      }
      const code = cancellations.some(op => ["CANCEL_UNKNOWN", "CANCEL_ATTEMPTING", "CANCEL_OBSERVED"].includes(op.state)) ? "SWELLO_CANCEL_UNKNOWN" : cancelledCount > 0 ? "SWELLO_CANCEL_PARTIAL" : cancellations.some(op => op.state === "CANCEL_LOCKED") ? "SWELLO_CANCEL_LOCKED" : "SWELLO_CANCEL_UNCHANGED";
      return NextResponse.json({ error: `${cancelledCount} of ${expected} accounts cancelled. The others were not confirmed cancelled; refresh this post before taking further action.`, code, cancelled: false, cancelledCount, refreshRequired: true }, { status: 409 });
    } catch (error) {
      if (!(error instanceof SwelloCancellationRefusal)) return NextResponse.json({ error: "Partner cancellation could not finish. Some targets may have changed; refresh this post before trying again.", code: "SWELLO_CANCEL_RECOVERY_REQUIRED", cancelled: false, refreshRequired: true }, { status: 500 });
      // B12: the reason in words; the code stays a machine field.
      return NextResponse.json({ error: `${swelloRefusalCopy(error.reason)} Your video was kept.`, code: `SWELLO_CANCEL_${error.reason}`, cancelled: false, refreshRequired: true }, { status: error.reason === "NOT_FOUND" ? 404 : error.reason === "HAS_FOOTAGE" ? 403 : 409 });
    }
  }
  if (post.publishTransport !== null) return postTransportConflictResponse();

  // The research agent's confirm card only offers EMPTY rows. Confirm can
  // land an hour later; if footage was attached since then, refuse rather
  // than destroy it. The planner UI omits this flag and can still delete
  // filmed rows on purpose.
  //
  // ⚠️ "Footage" is a video OR staged clips — the same definition the PATCH
  // handler uses for the hand-off gate ("hasStagedClips" above). Testing
  // `videoId` alone let this delete a row holding up to MAX_EDIT_ASSET_TOTAL_BYTES
  // of creator clips: `PostEditAsset.post` is `onDelete: Cascade`, so the rows
  // went with the post, and the delete tail below only unlinks
  // `post.video.storagePath` — the clip objects were orphaned in storage with
  // no path left in the database to find them by. The agent had meanwhile told
  // the creator the row was "empty (no footage)".
  if (
    _req.nextUrl.searchParams.get("emptyOnly") === "1" &&
    (post.videoId || post._count.editAssets > 0)
  ) {
    return NextResponse.json(
      { error: "This row has footage now, so it was left alone." },
      { status: 403 },
    );
  }

  if (post.status === "PUBLISHED" || post.status === "PARTIALLY_PUBLISHED") {
    return NextResponse.json(
      {
        error:
          "Published posts cannot be deleted. Remove live targets from the post detail page if needed.",
      },
      { status: 409 },
    );
  }

  // ⛳ THE BOOSTED CHANGE FREEZE, DELETE HALF (2026-08-15). The owner named
  // cancel; a hard delete is a cancel that ALSO destroys the storage object the
  // staff Sheet row points at, so it is strictly worse for the person holding
  // the device — and if only cancel were refused, the creator would simply press
  // delete instead and the rule would mean nothing. Same window, same copy, own
  // `reason`. See the PATCH half for the full argument.
  const deleteFrozenFrom = boostedChangeFrozenFrom(post);
  if (deleteFrozenFrom && post.scheduledAt) {
    return boostedFreezeResponse({
      frozenFrom: deleteFrozenFrom,
      scheduledAt: post.scheduledAt,
      reason: "boosted-freeze-delete",
      attempted: "deleted",
    });
  }

  // ⛳ AND THE DELETE HALF OF THE STAFF-ANSWER GATE (boosted-rail-10). Same
  // argument as the PATCH half, and delete needs it MORE: it refunds, it destroys
  // the storage object the Sheet row points at, and it removes the only row the
  // write-back sweep could ever have used to notice that staff published it. On
  // an answered post that is three irreversible losses for a video the creator's
  // audience is already watching. Before the cancel-stamp, before the retraction,
  // before the refund, before storage.
  if (post.publishHandoff != null) {
    const staff = await staffSheetAnswerForPost(id, post.publishHandoff);
    if (!staff.answered && !staff.known) return staffPublishStateUnknownResponse();
    if (staff.answered) {
      return staffAlreadyPostedResponse({
        postLink: staff.postLink,
        attempted: "deleted",
      });
    }
  }

  // ⛔ A ROW AN EDITOR IS HOLDING IS NOT THE CREATOR'S TO THROW AWAY YET.
  //
  // The Plan flow hands the clips off from its CLIPS step, three screens before
  // the flow ends, and a hand-off to Ripple's pool charges 4 EDIT credits. So
  // an abandoned flow leaves a row that looks blank and costs money. It used to
  // pass the shell test below, get soft-cancelled by the planner's row X, and
  // then be hidden by `GET /api/posts` forever — paid work, no row. Excluding
  // it from the shell test alone would have swapped that for a HARD delete,
  // which is worse: `EditRequest.scheduledPostId` is `onDelete: SetNull`, so
  // the job would survive with nothing pointing back at it.
  //
  // Same shape as the PUBLISHED refusal above, and it names the way out: the
  // creator cancels the editing job (which refunds the credits) and the row is
  // then an ordinary row again.
  //
  // `?.` because a hand-built fixture row need not carry the relation; the
  // `include` above is what guarantees it in production and it is typed, so
  // this cannot silently stop reading a real one.
  if ((post.plannedEditRequests?.length ?? 0) > 0 || hasOpenPaidEditRequest(post)) {
    return NextResponse.json(
      {
        error:
          "Your clips are with the editors, so this row cannot be deleted yet. Open the row and cancel the editing job first, then delete it.",
      },
      { status: 409 },
    );
  }

  // Empty auto-generated planner shells: soft-cancel instead of hard-delete so
  // ensure-daily-rows todayCount still counts the slot (user dismiss persists).
  if (
    isAutoGeneratedShell({
      status: post.status,
      videoId: post.videoId,
      creativePhase: post.creativePhase,
      description: post.description,
      targetCount: post._count.targets,
      hasEditRequest: (post._count.plannedEditRequests ?? 0) > 0 || Boolean(post.batchEditRequestId),
      hashtags: post.hashtags,
    })
  ) {
    // CAS the soft-cancel on the (id, status, publishJobId) tuple read above so a
    // concurrent publish that flipped this row to PUBLISHED since the read cannot
    // be clobbered back to CANCELLED. An auto-generated shell has no video and no
    // targets so it is not itself publishable (PUBLISHED/PARTIALLY_PUBLISHED are
    // also rejected up top), but this closes the TOCTOU by construction: any
    // status/job change since the read → 0 rows → 409, never an unconditional
    // CANCELLED stamp over a live post.
    const dismissCas = await prisma.scheduledPost.updateMany({
      where: { id, status: post.status, publishJobId: post.publishJobId, publishTransport: null,
        ...NO_OPEN_PAID_EDIT_REQUEST_WHERE },
      data: { status: "CANCELLED" },
    });
    if (dismissCas.count !== 1) return await legacyPostMutationConflict(id);
    publishPostEvent(id, { status: "CANCELLED" });
    return NextResponse.json({ success: true, dismissed: true });
  }

  // ─── Parent-first LOCKED cancellation gate (Codex F7) ────────────────────────
  //
  // The main hard-delete below removes BullMQ jobs, deletes the storage object,
  // and cascade-deletes the row + its targets. NONE of that was guarded: a parent
  // in PUBLISHING (worker mid-flight — the provider may already have accepted the
  // upload) passed the PUBLISHED/PARTIALLY_PUBLISHED gate above, and a plain
  // TOCTOU (row read SCHEDULED, worker claims it during the storage round-trip)
  // deleted the row anyway — cascade wiped the in-flight target, the worker's
  // PUBLISHED persist then hit a missing row, and the platform post was left live
  // with no tracking record and its storage already gone.
  //
  // Gate it under the parent row lock: re-read the tuple, 409 if the parent is
  // PUBLISHING/PUBLISHED/PARTIALLY_PUBLISHED, if the tuple moved since the
  // top-of-handler read, or if ANY target is PUBLISHING/PUBLISHED. Then NEUTRALIZE
  // the row against worker claims INSIDE the tx — status CANCELLED + publishJobId
  // null makes it unclaimable the instant the tx commits (a worker claim needs
  // status ∈ {SCHEDULED, PUBLISHING} AND a matching job id). Only AFTER that do we
  // touch BullMQ / storage / the hard delete. CANCELLED is intentionally NOT
  // rejected so a retry after a storage failure still deletes the (now CANCELLED)
  // row. BEHAVIOUR CHANGE: if the storage delete later fails, the post is left
  // CANCELLED-but-present (was: aborted with the row intact at its old status) —
  // the DELETE is retryable and the CANCELLED row passes this gate on re-entry.
  const cancelGate = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ScheduledPost" WHERE "id" = ${id} FOR UPDATE`;
    const locked = await tx.scheduledPost.findUnique({
      where: { id },
      select: { status: true, publishJobId: true, publishTransport: true,
        plannedEditRequests: { where: { status: { in: ["AVAILABLE", "CLAIMED"] } }, select: { id: true }, take: 1 },
        batchEditRequest: { select: EDIT_HOLD_REQUEST_SELECT } },
    });
    if (!locked) return { ok: false as const, reason: "gone" as const };
    if (locked.publishTransport !== null) throw new PostTransportOwnedError();
    if (hasOpenPaidEditRequest(locked)) return { ok: false as const, reason: "editor-active" as const };
    // A worker claimed/published it since the read (or it was already published in
    // a race the top gate missed) — never delete a live/in-flight publication.
    if (
      locked.status === "PUBLISHING" ||
      locked.status === "PUBLISHED" ||
      locked.status === "PARTIALLY_PUBLISHED"
    ) {
      return { ok: false as const, reason: "live-parent" as const };
    }
    // The tuple moved since the top-of-handler read (e.g. a concurrent reschedule
    // rotated the job, or another actor cancelled it) — 409 and let the client
    // refetch. A CANCELLED re-entry matches (post.status was re-read as CANCELLED).
    if (
      locked.status !== post.status ||
      locked.publishJobId !== post.publishJobId
    ) {
      return { ok: false as const, reason: "stale" as const };
    }
    const liveTargets = await tx.postTarget.findMany({
      where: {
        scheduledPostId: id,
        status: { in: ["PUBLISHING", "PUBLISHED"] },
      },
      select: { status: true },
    });
    if (liveTargets.length > 0) {
      return {
        ok: false as const,
        reason: "live-target" as const,
        liveCount: liveTargets.length,
      };
    }
    // Neutralize against worker claims before any external side effect.
    await tx.scheduledPost.update({
      where: { id, publishTransport: null },
      data: { status: "CANCELLED", publishJobId: null },
    });
    return { ok: true as const };
  });
  if (!cancelGate.ok) {
    if (cancelGate.reason === "gone") {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    if (cancelGate.reason === "editor-active") {
      return NextResponse.json({
        error: "Your clips are with the editors, so this row cannot be deleted yet. Open the row and cancel the editing job first, then delete it.",
      }, { status: 409 });
    }
    if (
      cancelGate.reason === "live-parent" ||
      cancelGate.reason === "live-target"
    ) {
      console.warn(
        `[posts] delete refused for ${id}: a publish is in progress (${cancelGate.reason}).`,
      );
      return NextResponse.json(
        {
          error:
            "This post is being published right now and cannot be deleted. Refresh and try again.",
        },
        { status: 409 },
      );
    }
    // stale — the row moved since the read; the client should refetch and retry.
    return await legacyPostMutationConflict(id);
  }

  // ⛳ THE SECOND EXIT, AND THE ONLY ONE THAT FAILS CLOSED (2026-08-14).
  //
  // A hard delete is the worst of the four: it removes the post row — so the
  // write-back sweep, which scans `ScheduledPost`, can never again notice that
  // staff published it — AND it deletes the storage object the Sheet row's
  // "Video storage path" points at. Staff are left holding a live instruction
  // for a video that no longer exists, and Ripple has no record it ever asked.
  //
  // So this one BLOCKS. `SHEET_WRITTEN` is proof a row was appended (the marker
  // only reaches that state after Google acknowledged the append), so a failed
  // retraction there means a LIVE row we know about and cannot mark — exactly
  // the fail-closed direction `retractSupersededRows` already takes inside the
  // writer. 409 and the delete is retryable: the retraction is idempotent, and
  // the cancel gate above has already made the row unpublishable BY RIPPLE, so
  // waiting costs nothing but the row.
  //
  // `SHEET_PENDING` does NOT block: that marker is written BEFORE the append, so
  // a row may never have existed, and an unconfigured service (a real state for
  // a pending row — the config can be absent when the marker is written) would
  // otherwise make its posts undeletable forever. It alerts instead.
  const retraction = await retractStaffSheetRow(
    id,
    post.publishHandoff,
    "the creator deleted this post.",
  );
  if (!retraction.ok && post.publishHandoff === "SHEET_WRITTEN") {
    return NextResponse.json(
      {
        error:
          "This post has been cancelled and will not publish, but we could not " +
          "withdraw it from our publishing partner yet. Retry the delete in a few " +
          "minutes — until it succeeds the video must stay put.",
        reason: "handoff-retraction-failed",
        cancelled: true,
        status: "CANCELLED",
      },
      { status: 409 },
    );
  }

  // ⛳ AND THIS IS WHERE THE MONEY COMES BACK (2026-08-15).
  //
  // Until now this handler had ZERO refund calls. It retracts the staff-Sheet row
  // above — so the partner does no warmup and no post — and then destroys the
  // row, while the creator keeps paying 0.5 credits PER PLATFORM for a video that
  // will never be published by anyone. Worse than an ordinary overcharge: the
  // ledger reference is `(SCHEDULED_POST, postId)` and the post is about to be
  // deleted, so nothing downstream can ever notice it happened.
  //
  // ⛔ NOT A SECOND REFUND PATH. This is the SAME call the PATCH "move off
  // boosted posting" exit makes (~4380): `targetCount: 0, onPremiumRail: false`
  // reconciles this post's cost to ZERO, which IS the refund, expressed as the
  // fixpoint arithmetic the retarget already uses. Scoped to (SCHEDULED_POST,
  // postId), so it can never claw back the campaign's monthly BOOSTED_CAMPAIGN
  // fee, and idempotent by fixpoint, so a retried delete moves nothing twice.
  //
  // ⛔ BEFORE THE DESTRUCTIVE STEPS, AND IT FAILS CLOSED. Storage, the queue job
  // and the row itself are all still intact here. If the ledger write fails, the
  // delete answers 502 and is RETRYABLE — the post is already CANCELLED and
  // unpublishable by the gate above, so waiting costs the creator nothing.
  // Refunding after the row is gone would leave nothing to retry against.
  //
  // ⚠️ THE FREEZE OWNS THE OTHER HALF. A delete inside the 3-hour boosted window
  // is refused at `deleteFrozenFrom` above and never reaches here: that post is
  // still going out, so it stays charged. The refund case is the UN-frozen one.
  //
  // Gated on `premiumRail` only to keep a `User` read and a transaction off every
  // ordinary delete — the helper itself returns a no-op for any post whose ledger
  // nets to 0, which is every post that never rode the partner rail.
  if (post.premiumRail) {
    const owner = await prisma.user.findUnique({
      where: { id: post.userId },
      select: { ...EFFECTIVE_PLAN_SELECT, adminRole: true },
    });
    try {
      await prisma.$transaction((tx) =>
        reconcilePremiumPostCharge({
          tx,
          userId: post.userId,
          plan: owner
            ? owner.adminRole === "ADMIN"
              ? "MAX"
              : effectivePlan(owner)
            : null,
          postId: id,
          targetCount: 0,
          onPremiumRail: false,
          origin: "CREATOR_API",
        }),
      );
    } catch (err) {
      console.error(
        `[posts] FAILED to refund the boosted credits for ${id} on delete; the post is ` +
          `CANCELLED and the delete was refused so it stays retryable:`,
        err,
      );
      publishPostEvent(id, { status: "CANCELLED" });
      return NextResponse.json(
        {
          error:
            "This post has been cancelled and will not publish, but we could not " +
            "return its boosted credits yet. Retry the delete in a few minutes — " +
            "you will not be charged for a post that never goes out.",
          reason: "boosted-refund-failed",
          cancelled: true,
          status: "CANCELLED",
        },
        { status: 502 },
      );
    }
  }

  // Remove queued publish job (non-fatal if Redis is down)
  //
  // HARDENING (MEDIUM — correct jobId lookup): the publish job is always
  // enqueued under the VERSIONED id `post-<id>-<Date.now()>` and the row
  // stores it in `publishJobId`. The previous `getJob(`post-${id}`)` lookup
  // used the un-versioned id, which never matches, so the delayed job was
  // left in Redis to fire later (the worker then no-ops on the deleted post,
  // but the job + any alerting still churn). Look it up by the stored id.
  try {
    if (post.publishJobId) {
      const publishJob = await postQueue.getJob(post.publishJobId);
      if (publishJob) await publishJob.remove();
    }
  } catch (err) {
    console.warn(`[posts] Failed to remove publish job for ${id}:`, err);
  }

  // TOMBSTONE (2026-08-08): a defensive `engagementQueue.getJob(...)` sweep over
  // `post.engagementSessions`, plus `cancelWarmupJobs` and
  // `cancelVaWarmupReminderJobs`, ran here. All three queues went with the
  // in-app warmup product; only the creator pre-publish reminder is left.

  // Remove the queued pre-publish reminder (non-fatal)
  try {
    await cancelPostReminderJob(id);
  } catch (err) {
    console.warn(`[posts] Failed to cancel the reminder job for ${id}:`, err);
  }

  // HARDENING (LOW — storage-before-DB ordering): delete the Supabase object
  // BEFORE removing the DB rows. The previous order deleted the ScheduledPost
  // first and only then best-effort (catch + log) deleted storage, so a
  // storage failure (Supabase down / network) left the post row gone but the
  // object orphaned forever with no record of its path to reconcile. S3/Supabase
  // DeleteObject is idempotent (deleting a missing key succeeds), so doing it
  // first is safe: on success we proceed to the DB delete; on failure we abort
  // with the post row still intact, so the user can retry and nothing leaks.
  // Kill the public review link BEFORE deleting anything. Same reasoning as
  // `DELETE /api/videos` (see `revokeReviewLinksForVideo`): the storage delete
  // below is not transactional with the row deletes, so a storage success
  // followed by a DB failure would leave this row alive with a live token
  // pointing at bytes that are gone — the owner-reported "deleted the video but
  // the link still shows the page". Revoking first makes the failure mode a dead
  // link instead of a reachable one, and on the happy path the row (and its
  // token) is deleted a few lines later anyway, so this costs one write.
  // ⛳ THE VIDEO MAY BELONG TO OTHER POSTS TOO, AND ITS CASCADE IS FATAL
  // (publishing-07).
  //
  // `ScheduledPost.video` is `onDelete: Cascade`, so deleting the Video row
  // deletes EVERY other ScheduledPost pointing at it — their targets, their
  // PostLogs — while their delayed BullMQ jobs stay in Redis and later fire
  // into "[worker] Post … not found (deleted?) — skipping". Nothing tells the
  // creator. Measured: 18 SCHEDULED posts sharing one video, one DELETE,
  // `{"success":true}`, 17 posts destroyed.
  //
  // The storage object and the review token are shared the same way, so all
  // three steps hang off one answer: when a sibling still points at this
  // video, this post is deleted and the video is left exactly as it was. The
  // video is not orphaned by that — the siblings own it, and `DELETE
  // /api/videos` remains the way to remove it.
  //
  // `?? 1` because a hand-built fixture row need not carry the relation count;
  // the `include` above is what guarantees it in production and it is typed, so
  // this cannot silently stop reading a real one. 1 means "only this post",
  // i.e. today's behaviour.
  //
  // ponytail: read at the top of the handler, so a post created on this video
  // during the handler is not seen. The window is the handler's own duration
  // and the loss would be one row rather than seventeen; closing it needs a
  // lock on Video that every ordinary delete would then pay for.
  // ⛳ RE-READ IT HERE, AND FAIL CLOSED (publishing-07, 2026-09-06).
  //
  // The `_count` above answered this correctly, but it was read at the TOP of
  // the handler and it fails in the wrong direction. Two separate ways a
  // sibling still lost its rows:
  //
  //  1. `?? 1` FAILS OPEN. "Count absent → assume this post is the only one →
  //     delete the video" is the fail-open default on the one branch in this
  //     handler that is unrecoverable. Anything that stops the relation count
  //     arriving — a `select` narrowed by a later edit, a hand-built row on a
  //     code path that reuses this handler — silently re-arms the 18-posts-to-1
  //     cascade with no error anywhere. The default has to be "a sibling
  //     exists": keeping a video one post owns costs bytes; deleting a video
  //     seventeen posts own costs the posts.
  //
  //  2. IT IS STALE BY THE TIME IT IS USED. Between that read and this line the
  //     handler makes an HTTP round-trip to the staff Sheet, a BullMQ call and
  //     a storage call. A post that attached this video during that window was
  //     not in the count, and the cascade took it. One indexed count here
  //     shrinks the window from "the handler's whole duration" to the few
  //     statements below.
  //
  // `id: { not: id }` because this post is about to be deleted itself — the
  // question is whether anyone ELSE still points at the video. Counted across
  // ALL statuses (a CANCELLED sibling is still a row the cascade would take).
  // `.catch(() => 1)` keeps a database error on the fail-closed side too.
  const siblingPostsUsingVideo = post.video
    ? await prisma.scheduledPost
        .count({ where: { videoId: post.video.id, id: { not: id } } })
        .catch(() => 1)
    : 0;
  const videoStillUsedBySibling = siblingPostsUsingVideo > 0;

  if (post.video && !videoStillUsedBySibling) {
    await revokeReviewLinksForVideo(post.video.id);
  }

  if (post.video && !videoStillUsedBySibling) {
    try {
      // See `DELETE /api/videos` — the Instagram-compat sibling has to go too.
      await deleteVideoObject(post.video.storagePath);
    } catch (err) {
      console.error(`[posts] Failed to delete storage object ${post.video.storagePath}, aborting delete:`, err);
      // ⛳ SAY WHAT ACTUALLY HAPPENED (2026-08-14). The cancel gate above has
      // ALREADY committed `status: CANCELLED, publishJobId: null`, the BullMQ
      // publish job is gone, the reminder is cancelled and the review link is
      // revoked. Only the storage object is left. A bare "please try again"
      // reads as "nothing happened", so the client puts the row back and the
      // creator sees a live post the server has killed — and a refetch cannot
      // correct it, because `GET /api/posts` still returns the row and the
      // planner groups on `creativePhase`, not `PostStatus`.
      //
      // Rolling the gate back is NOT the fix: the queue job and the review
      // token cannot be un-revoked, so a row restored to SCHEDULED would be a
      // post that claims it will publish and cannot. The row is genuinely
      // cancelled; the response and the SSE event now report that.
      publishPostEvent(id, { status: "CANCELLED" });
      return NextResponse.json(
        {
          error:
            "This post has been cancelled and will not publish, but its video file " +
            "could not be removed from storage. Retry the delete to remove the post.",
          cancelled: true,
          status: "CANCELLED",
        },
        { status: 502 },
      );
    }
  }

  // Storage is gone (or there was no video) — now remove the DB rows.
  // Delete the post — cascades to targets, logs, approval records.
  await prisma.scheduledPost.delete({ where: { id, publishTransport: null } });

  if (post.video && !videoStillUsedBySibling) {
    await prisma.video.delete({ where: { id: post.video.id } }).catch(() => {
      // Video may already be gone if cascade fired
    });
  } else if (post.video) {
    console.warn(
      `[posts] kept video ${post.video.id} after deleting ${id}: ` +
        `${siblingPostsUsingVideo} other scheduled post(s) reference it.`,
    );
  }

  return NextResponse.json({ success: true });
}

export const DELETE = routeHandler("posts/[id] DELETE", async (req: NextRequest, ctx: Params) => {
  try {
    return await deleteHandler(req, ctx);
  } catch (error) {
    if (error instanceof PostTransportOwnedError) return postTransportConflictResponse();
    throw error;
  }
});
import { loadSwelloTargetDetails } from "@/lib/swello/target-schedule";
