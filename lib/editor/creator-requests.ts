import { editorDiscordContact } from "@/lib/discord/editor-contact";
import type { AssignedEditorContact } from "@/lib/editor/editor-contact-types";
import { loadNewPostRequireApproval } from "@/lib/posts/load-new-post-approval-default";
/**
 * lib/editor/creator-requests.ts — THE CREATOR SIDE of the editing marketplace.
 *
 * The mirror of `lib/editor/request-queue.ts` (which serves EDITORS). This one
 * serves the creator who paid: their own requests, their gate state, and the
 * Q12.6 "Add to Post Planner" return path.
 *
 * Prisma-only and free of `next/*` so the same functions are callable from a
 * route handler and (for the sweep-adjacent parts) from the worker.
 */
import { Prisma } from "@prisma/client";
import type { Plan } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { currentDeliveredVideoCount, currentDeliveryPaths } from "@/lib/editor/delivery-state";
import {
  getCreditBalance,
  isCreditMeteredPlan,
  priceCredits,
} from "@/lib/credits";
import {
  EDIT_REQUEST_CANCEL_REASON,
  EDIT_REQUEST_STATUS,
  deliveredCutMimeType,
  isEditRequestEligiblePlan,
} from "@/lib/editor/requests";
import { headObject } from "@/lib/storage";
import { defaultPlannerScheduledAt as defaultScheduledAt, creatorPlannerTimeZone as creatorTimeZone } from "@/lib/planner/default-time";
import { remainingTrialEdits } from "@/lib/editor/trial-subsidy";
import { remainingMonthlyEdits } from "@/lib/editor/monthly-edit-budget";
import { excludeCommunityCampaigns } from "@/lib/campaign-categories";
import { isOrgRootBrandCampaign } from "@/lib/campaigns/creator-scope";
import { createScheduledPostRow } from "@/lib/scheduling/create";
import { INITIAL_TOP_SORT_ORDER } from "@/lib/planner/sort-order";
// The boolean check only — never `requireLinkedAccountCampaign`, which
// imports `next/server`. This file's docblock says it is callable from the
// worker (a separate Railway runtime, no Next.js), so pulling in a
// Next-only module here would be a latent bundle break even though nothing
// calls this specific function from there today.
import { hasLinkedAccountCampaign } from "@/lib/posts/require-linked-account-campaign";
// `canCreatePost` is Prisma + trial predicates. `@/lib/plan` also exports
// Next-bound helpers; this file only calls the Prisma gate. Worker already
// imports `@/lib/plan` (`canUploadVideo` in worker/index.ts).
import { canCreatePost } from "@/lib/plan";

/**
 * What one edit request costs, in credits.
 *
 * Read from the RATE TABLE, never written as a literal `4`: spec Q16 keeps
 * editing at 4 credits but explicitly leaves the editor's per-job pay (and
 * therefore the economics behind that 4) unsettled, and `lib/credits/rates.ts`
 * is the one place a price may change — by publishing a NEW rate version, so
 * past charges stay reproducible.
 */
export const EDIT_REQUEST_CREDIT_COST = priceCredits("EDIT", 1);

// ═══════════════════════════════════════════════════════════════════════════
// THE GATE — resolved ONCE, BEFORE the creator assembles anything (Q6)
// ═══════════════════════════════════════════════════════════════════════════

export interface CreatorEditRequestGate {
  /** The creator's EFFECTIVE plan. Never the stored column. */
  plan: Plan;
  /** Q12.1 + Q5: PRO / MAX (spec Q17 deleted the third tier; it folds into MAX). */
  planEligible: boolean;
  /**
   * Q8. FALSE for LITE — and when it is false, `balanceCredits` is 0 and the
   * page must render NO balance, NO cost, and NO upsell. Not "a zero balance":
   * outside the credit system entirely.
   */
  creditMetered: boolean;
  balanceCredits: number;
  requiredCredits: number;
  /** ACTIVE | FROZEN, straight from the credit account. */
  accountStatus: "ACTIVE" | "FROZEN" | null;
  /**
   * How many of the free trial's SUBSIDISED edits are left, or `null` when this
   * creator is not trial-funded and the subsidy does not apply.
   *
   * Owner, 2026-08-08: posting and warm-up are covered by the partnership,
   * "auto-editing is not. I'm going to have to subsidize that." Each delivered
   * edit accrues real cash to a human editor, so the trial gets a fixed number
   * of them (`TRIAL_FREE_EDITS`) and this is what is left of it.
   *
   * ⚠️ ADVISORY, EXACTLY LIKE `balanceCredits`. It tells the page what to
   * render; the AUTHORITY is `assertTrialEditBudget` inside
   * `createEditRequest`'s transaction, under an advisory lock. A creator can
   * submit between this read and that one.
   */
  trialEditsRemaining: number | null;
  /**
   * Included edits left in this billing period (owner, 2026-10-23: editing
   * comes with Pro and Max, an admin sets the limit), or `null` when no
   * monthly limit applies: an unlimited setting, a non-metered plan (LITE,
   * FREE, ADMIN, a full admin) or a trial (its own five-edit cap applies).
   *
   * Only videos OVER this number cost `requiredCredits` each, from purchased
   * credits — so `balanceCredits` and `requiredCredits` stay on the gate.
   *
   * ⚠️ ADVISORY, like `trialEditsRemaining`. The authority is the count
   * `createEditRequest` takes under the creator's advisory lock.
   */
  monthlyEditsRemaining: number | null;
  /**
   * The plan's monthly edit limit is 0: an admin paused editing. No edit is
   * sent and none is sold, so every surface says "Editing is paused" before
   * the creator assembles anything. `monthlyEditsRemaining` is null here, so
   * nothing is priced. Advisory; `createEditRequest`'s 403 is the authority.
   */
  editingPaused: boolean;
}

/**
 * Resolve the gate.
 *
 * ⚠️ THE CREDIT READ IS SKIPPED ENTIRELY FOR A NON-METERED PLAN. Q8: "A credit
 * check must never run for a LITE user." Returning a zero balance and letting
 * the caller decide would satisfy the letter of that and not the substance —
 * so the balance query is inside the `creditMetered` branch and a LITE (or
 * FREE, or ADMIN) creator's request never touches `CreditAccount` at all.
 */
export async function resolveCreatorEditRequestGate(
  userId: string,
  plan: Plan,
  creditMetered = isCreditMeteredPlan(plan),
): Promise<CreatorEditRequestGate> {
  const planEligible = isEditRequestEligiblePlan(plan);

  if (!creditMetered) {
    return {
      plan,
      planEligible,
      creditMetered: false,
      balanceCredits: 0,
      requiredCredits: EDIT_REQUEST_CREDIT_COST,
      accountStatus: null,
      // ⚠️ THE TRIAL NOW LANDS IN THIS BRANCH, AND IT IS THE ONE CASE THAT
      // STILL NEEDS THE QUERY (2026-08-13). It used to be true that "a
      // non-metered plan is never trial-funded, because the trial resolves to
      // MAX which IS metered" — the owner then took the trial off credits
      // entirely, so a trialing creator is now non-metered AND trial-funded at
      // the same time. Returning `null` here would tell the page the subsidy
      // does not apply and hide "2 of your 5 free edits left" from precisely
      // the creator it exists for.
      //
      // ⚠️ THIS COSTS LITE / FREE / ADMIN ONE PRIMARY-KEY READ OF `User` they
      // did not previously pay — `remainingTrialEdits` returns null for anyone
      // `isTrialFunded` rejects, but it has to read the row to find out. That
      // is a deliberate trade and it does NOT weaken the Q8 guarantee, which is
      // about the CREDIT tables: no `CreditAccount` is touched on this path for
      // any non-metered creator, and none is materialised. Threading the trial
      // columns down from the route to save the read would put a second copy of
      // the trial rule in every caller.
      trialEditsRemaining: await remainingTrialEdits(userId),
      monthlyEditsRemaining: null,
      editingPaused: false,
    };
  }

  const [balance, included] = await Promise.all([
    getCreditBalance(userId),
    includedEditsLeft(userId, plan),
  ]);
  return {
    plan,
    planEligible,
    creditMetered: true,
    balanceCredits: balance.balanceCredits,
    requiredCredits: EDIT_REQUEST_CREDIT_COST,
    accountStatus: balance.status,
    ...included,
  };
}

/**
 * The edits a metered creator gets without spending credits: the trial's own
 * subsidised edits, or the month's included Pro / Max edits. Shared by the
 * gate and `GET /api/credits/balance`, so the sidebar and /credits never call
 * a creator short of credits while the plan still covers the next edit.
 */
export async function includedEditsLeft(
  userId: string,
  plan: Plan,
): Promise<
  Pick<CreatorEditRequestGate, "trialEditsRemaining" | "monthlyEditsRemaining" | "editingPaused">
> {
  const [trialEditsRemaining, user] = await Promise.all([
    remainingTrialEdits(userId),
    prisma.user.findUnique({ where: { id: userId }, select: { id: true, createdAt: true, adminRole: true } }),
  ]);
  // A trial is never debited (its five-edit cap is the bound), so the
  // monthly limit does not apply to it.
  const left =
    trialEditsRemaining === null && user ? await remainingMonthlyEdits(prisma, user, plan) : null;
  // A paused plan (limit 0) prices nothing (`monthlyEditsRemaining` null, so
  // no pack is sold for it) and says so (`editingPaused`), so no surface calls
  // the next edit "included" and the creator never meets the 403 cold.
  return {
    trialEditsRemaining,
    monthlyEditsRemaining: left === "PAUSED" ? null : left,
    editingPaused: left === "PAUSED",
  };
}

/**
 * Does the creator's next edit need purchased credits? Only a Pro / Max month
 * whose included edits are used. A trial never spends credits (its five-edit
 * cap is the bound), and an unlimited or paused month never sells one.
 */
export function nextEditNeedsCredits(
  included: Pick<CreatorEditRequestGate, "trialEditsRemaining" | "monthlyEditsRemaining">,
): boolean {
  return included.trialEditsRemaining === null && included.monthlyEditsRemaining === 0;
}

// ═══════════════════════════════════════════════════════════════════════════
// THE CREATOR'S OWN REQUESTS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * A creator-facing status. Wider than `EditRequest.status` on purpose: Q14's
 * two timeout outcomes and a voluntary withdrawal all land on the same
 * `CANCELLED` row and are only distinguishable by `cancelReason`, but they mean
 * three different things to the person who paid. Collapsing them to "cancelled"
 * is exactly the dishonest status display the brief forbids.
 */
export type CreatorRequestState =
  | "AVAILABLE"
  | "CLAIMED"
  | "DELIVERED"
  | "TIMED_OUT_UNCLAIMED"
  | "TIMED_OUT_UNDELIVERED"
  | "WITHDRAWN"
  | "CANCELLED";

export function creatorRequestState(row: {
  status: string;
  cancelReason: string | null;
}): CreatorRequestState {
  if (row.status !== EDIT_REQUEST_STATUS.CANCELLED) {
    return row.status as CreatorRequestState;
  }
  switch (row.cancelReason) {
    case EDIT_REQUEST_CANCEL_REASON.CLAIM_TIMEOUT:
      return "TIMED_OUT_UNCLAIMED";
    case EDIT_REQUEST_CANCEL_REASON.DELIVERY_TIMEOUT:
      return "TIMED_OUT_UNDELIVERED";
    case EDIT_REQUEST_CANCEL_REASON.CREATOR:
      return "WITHDRAWN";
    default:
      return "CANCELLED";
  }
}

export interface CreatorRequestRow {
  id: string;
  state: CreatorRequestState;
  title: string | null;
  caption: string | null;
  notes: string | null;
  campaignId: string | null;
  referenceVideoId: string;
  referenceVideoType: string | null;
  referenceVideoSnapshot: unknown;
  assets: Array<{ id: string; kind: string; filename: string; sizeBytes: number }>;
  creditsCharged: number;
  videoCount: number;
  deliveredVideoCount: number;
  deliveries: Array<{ index: number; assetPath: string; addedScheduledPostId: string | null }>;
  /**
   * Was the 4 credits given back? Read from `refundedAt`, which
   * lib/editor/requests.ts stamps for exactly this purpose — DIAGNOSTIC, and
   * never used here as an idempotency guard, only as display.
   */
  refundedAt: Date | null;
  claimDeadlineAt: Date;
  deliveryDeadlineAt: Date | null;
  claimedAt: Date | null;
  deliveredAt: Date | null;
  deliveryNote: string | null;
  /** True once the editor has handed something back — drives the Add button. */
  hasDelivery: boolean;
  /**
   * The planner row this delivery was already added to, if any. Present so the
   * page can render "Added to planner" instead of an Add button the server
   * would answer idempotently — the UI and the server agreeing on one fact
   * rather than the UI guessing.
   */
  addedScheduledPostId: string | null;
  reclaimCount: number;
  createdAt: Date;
  /**
   * `EditRequest.autoEdit` — the "auto editing" TOGGLE, in the owner's words,
   * which mean the HUMAN editing service (2026-08-08: *"auto editing is human
   * editing… the editor is doing it for them"*), NOT the engine-less machine
   * pre-pass `lib/editor/auto-edit.ts` describes under the same name.
   *
   * ⚠️ ON THE WIRE SO THE QUEUE VIEW AND THE PLANNER CANNOT DISAGREE. Together
   * with a non-CANCELLED `state` this is exactly `isLiveAutoEditRequest`
   * (lib/posts/edit-gates.ts) — the SAME predicate whose Prisma twin
   * (`LIVE_AUTO_EDIT_REQUEST`, spread as `EDIT_GATED_WHERE` /
   * `NOT_EDIT_GATED_WHERE`) decides whether the publish pipeline HOLDS the
   * linked planner row. The queue does not re-derive that rule; it calls the
   * same exported function on the same two columns.
   */
  autoEdit: boolean;
  /**
   * The remake rounds on this job, NEWEST FIRST, capped at
   * {@link MAX_REVISIONS_ON_THE_WIRE}.
   *
   * ⚠️ BOUNDED BECAUSE THERE IS NO CAP ON ROUNDS. The owner ruled revisions
   * unlimited, so a long-running job can accumulate arbitrarily many; sending
   * all of them would make one row's payload grow without bound. The page shows
   * the most recent ones and states the true total from `revisionCount`, so
   * "unlimited" never becomes "the page falls over at twenty".
   */
  revisions: Array<{
    id: string;
    revisionNumber: number;
    note: string;
    supersededAssetPaths: Array<{ index: number; assetPath: string }>;
    createdAt: Date;
  }>;
  /**
   * How many rounds this job has actually had, from `_count` rather than a
   * counter column — see the model's docblock for why a stored counter was
   * rejected. May exceed `revisions.length`, which is the point of sending it.
   */
  revisionCount: number;
  /**
   * The planner row this request was RAISED FROM (composer Plan path / the row
   * slideout), or null for one raised standalone from `/auto-edit`.
   *
   * ⚠️ THE SYNC LINK, AND IT IS A COLUMN RATHER THAN A JOIN RESULT. It is the
   * identical `EditRequest.scheduledPostId` that `ScheduledPost.plannedEditRequests`
   * is the reverse of — so "which planner rows are using auto editing" and
   * "which of my editing jobs sit on a planner row" are two readings of ONE
   * foreign key, not two stores to keep in step.
   */
  scheduledPostId: string | null;
  /**
   * The `/auto-edit` deliveries page's batch-folder id, or `null` for a
   * request raised one at a time. See `EditRequest.batchGroupId`.
   */
  batchGroupId: string | null;
  /** Who delivered it, once claimed — for the deliveries page's per-item
   *  attribution. `null` before a claim, or if the editor account was deleted
   *  (`EditRequest.editor` is SetNull). */
  editor: { id: string; name: string | null } | null;
  editorContact?: AssignedEditorContact | null;
}

/**
 * How many remake rounds one row carries on the wire.
 *
 * Revisions are UNLIMITED (owner, 2026-08-14), so this is the bound that keeps
 * "unlimited" from meaning "an unbounded JSON payload per row on a page that
 * loads a hundred rows". Ten is the most recent ten; `revisionCount` still
 * reports the real total, so the page can say "showing 10 of 23" rather than
 * quietly implying there were ten.
 */
export const MAX_REVISIONS_ON_THE_WIRE = 10;

const CREATOR_SELECT = {
  id: true,
  status: true,
  cancelReason: true,
  title: true,
  caption: true,
  notes: true,
  campaignId: true,
  referenceVideoId: true,
  referenceVideoType: true,
  referenceVideoSnapshot: true,
  creditsCharged: true,
  videoCount: true,
  deliveredVideoCount: true,
  deliveries: { select: { index: true, assetPath: true }, orderBy: { index: "asc" as const } },
  refundedAt: true,
  claimDeadlineAt: true,
  deliveryDeadlineAt: true,
  claimedAt: true,
  deliveredAt: true,
  deliveredAssetPath: true,
  deliveryNote: true,
  reclaimCount: true,
  createdAt: true,
  // The two columns `isLiveAutoEditRequest` reads (`autoEdit` + `status`, the
  // latter already above) plus the planner FK. Selected HERE, on the one
  // projection both creator reads share, so the queue view and the slideout
  // see the same fact about the same row.
  autoEdit: true,
  scheduledPostId: true,
  // The remake history, newest first and BOUNDED (revisions are unlimited, the
  // payload is not), plus the true total from `_count`.
  revisions: {
    select: { id: true, revisionNumber: true, note: true, supersededAssetPath: true, supersededAssetPaths: true, createdAt: true },
    orderBy: { revisionNumber: "desc" },
    take: MAX_REVISIONS_ON_THE_WIRE,
  },
  _count: { select: { revisions: true } },
  batchGroupId: true,
  editor: { select: { id: true, name: true, discordUserId: true } },
  assets: {
    select: { id: true, kind: true, filename: true, sizeBytes: true },
    orderBy: { createdAt: "asc" },
  },
} satisfies Prisma.EditRequestSelect;

/** Cap the board, mirroring `MAX_REQUEST_ROWS` on the editor side. */
export const MAX_CREATOR_REQUEST_ROWS = 100;

/**
 * Every request this creator has ever sent, newest first.
 *
 * ⚠️ SCOPED TO `creatorUserId` IN THE QUERY, not filtered afterwards. The
 * editor side leaks nothing about creators; this side must leak nothing about
 * other creators, and a `where` is the only version of that which cannot be
 * defeated by a later `select` change.
 */
export async function listCreatorEditRequests(
  creatorUserId: string,
  options: { unlinkedOnly?: boolean } = {},
): Promise<CreatorRequestRow[]> {
  const rows = await prisma.editRequest.findMany({
    where: { creatorUserId, ...(options.unlinkedOnly ? { scheduledPostId: null } : {}) },
    select: CREATOR_SELECT,
    orderBy: { createdAt: "desc" },
    take: MAX_CREATOR_REQUEST_ROWS,
  });

  const plannerByPath = await plannerRowsForDeliveries(creatorUserId, rows);

  return Promise.all(rows.map((r) => toCreatorRequestRow(r, plannerByPath)));
}

/** Read one existing request for its owner, including requests without a post. */
export async function getCreatorEditRequest(
  creatorUserId: string,
  editRequestId: string,
): Promise<CreatorRequestRow | null> {
  const row = await prisma.editRequest.findFirst({
    where: { id: editRequestId, creatorUserId },
    select: CREATOR_SELECT,
  });
  if (!row) return null;
  return toCreatorRequestRow(row, await plannerRowsForDeliveries(creatorUserId, [row]));
}

/**
 * THE ONE REQUEST RAISED FOR ONE PLANNER ROW, or null.
 *
 * Owner, 2026-08-08: *"editing shouldnt be it's own page. this should be built
 * into the plan post flow and also the auto poster slideout when I click on a
 * row."* The slideout asks exactly this question, and before this there was no
 * way to ask it — the creator board read every request the creator had ever
 * sent and none of them knew which row they belonged to.
 *
 * ⚠️ SCOPED ON BOTH COLUMNS. `creatorUserId` is the IDOR guard (a caller must
 * not learn about someone else's request by naming their post id) and
 * `scheduledPostId` is the link the composer's Plan path and the slideout both
 * set. Newest first, so a row that was sent, refunded on a timeout, and sent
 * again shows the LIVE request rather than the dead one.
 */
export async function getEditRequestForScheduledPost(
  creatorUserId: string,
  scheduledPostId: string,
): Promise<CreatorRequestRow | null> {
  const row = await prisma.editRequest.findFirst({
    where: { creatorUserId, scheduledPostId },
    select: CREATOR_SELECT,
    orderBy: { createdAt: "desc" },
  });
  if (!row) return null;

  const plannerByPath = await plannerRowsForDeliveries(creatorUserId, [row]);
  return toCreatorRequestRow(row, plannerByPath);
}

type CreatorSelectedRequest = Prisma.EditRequestGetPayload<{
  select: typeof CREATOR_SELECT;
}>;

/**
 * Which deliveries already have a planner row? One query for the whole page
 * rather than N — and it is the SAME lookup `addDeliveredEditToPlanner` uses to
 * decide idempotently, so the button's state and the server's answer come from
 * one fact.
 */
async function plannerRowsForDeliveries(
  creatorUserId: string,
  rows: ReadonlyArray<Pick<CreatorSelectedRequest, "status" | "videoCount" | "deliveredAssetPath" | "deliveries">>,
): Promise<Map<string, string>> {
  const plannerByPath = new Map<string, string>();
  const deliveredPaths = rows
    .flatMap((r) => currentDeliveryPaths(r).map((d) => d.assetPath))
    .filter((p): p is string => typeof p === "string" && p.length > 0);
  if (deliveredPaths.length === 0) return plannerByPath;

  const videos = await prisma.video.findMany({
    where: { userId: creatorUserId, storagePath: { in: deliveredPaths } },
    select: { id: true, storagePath: true },
  });
  if (videos.length === 0) return plannerByPath;

  const posts = await prisma.scheduledPost.findMany({
    where: { userId: creatorUserId, OR: [
      { videoId: { in: videos.map((v) => v.id) } },
      { editedVideoId: { in: videos.map((v) => v.id) } },
    ] },
    select: { id: true, videoId: true, editedVideoId: true },
  });
  const postByVideo = new Map<string, string>();
  for (const post of posts) {
    if (post.videoId) postByVideo.set(post.videoId, post.id);
    if (post.editedVideoId) postByVideo.set(post.editedVideoId, post.id);
  }
  for (const v of videos) {
    const postId = postByVideo.get(v.id);
    if (postId) plannerByPath.set(v.storagePath, postId);
  }
  return plannerByPath;
}

/** ONE projection, used by both the list read and the per-row read. */
async function toCreatorRequestRow(
  r: CreatorSelectedRequest,
  plannerByPath: Map<string, string>,
): Promise<CreatorRequestRow> {
  let editorContact: AssignedEditorContact | null = null;
  if (r.status !== "CANCELLED") {
    if (r.editor) {
      editorContact = {
        state: "ASSIGNED",
        name: r.editor.name,
        ...await editorDiscordContact(r.editor.discordUserId),
      };
    } else if (r.status === "AVAILABLE" || r.status === "CLAIMED") {
      editorContact = { state: "WAITING", name: null, discordUsername: null, discordMention: null };
    }
  }
  return {
    id: r.id,
    state: creatorRequestState(r),
    title: r.title,
    caption: r.caption,
    notes: r.notes,
    campaignId: r.campaignId,
    referenceVideoId: r.referenceVideoId,
    referenceVideoType: r.referenceVideoType,
    referenceVideoSnapshot: r.referenceVideoSnapshot,
    assets: r.assets,
    creditsCharged: r.creditsCharged,
    videoCount: r.videoCount,
    deliveredVideoCount: currentDeliveredVideoCount(r),
    deliveries: currentDeliveryPaths(r)
      .map((delivery) => ({ ...delivery, addedScheduledPostId: plannerByPath.get(delivery.assetPath) ?? null })),
    refundedAt: r.refundedAt,
    claimDeadlineAt: r.claimDeadlineAt,
    deliveryDeadlineAt: r.deliveryDeadlineAt,
    claimedAt: r.claimedAt,
    deliveredAt: r.deliveredAt,
    deliveryNote: r.deliveryNote,
    hasDelivery: Boolean(r.deliveredAssetPath),
    addedScheduledPostId: r.deliveredAssetPath
      ? (plannerByPath.get(r.deliveredAssetPath) ?? null)
      : null,
    reclaimCount: r.reclaimCount,
    createdAt: r.createdAt,
    autoEdit: r.autoEdit,
    scheduledPostId: r.scheduledPostId,
    revisions: r.revisions.map((revision) => ({
      id: revision.id,
      revisionNumber: revision.revisionNumber,
      note: revision.note,
      supersededAssetPaths: Array.isArray(revision.supersededAssetPaths)
        ? revision.supersededAssetPaths as Array<{ index: number; assetPath: string }>
        : revision.supersededAssetPath ? [{ index: 0, assetPath: revision.supersededAssetPath }] : [],
      createdAt: revision.createdAt,
    })),
    revisionCount: r._count.revisions,
    batchGroupId: r.batchGroupId,
    editor: r.editor ? { id: r.editor.id, name: r.editor.name } : null,
    editorContact,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// THE CAMPAIGN PICKER — SAME RULES AS THE PLANNER, NOT A SECOND SET
// ═══════════════════════════════════════════════════════════════════════════

export interface PostableCampaign {
  id: string;
  name: string;
  color: string | null;
  brandId: string | null;
}

/**
 * The campaigns a creator may attach a post to.
 *
 * Q12.6: "Reuse the existing campaign picker: `postableCampaigns` in
 * PlannerSlideout.tsx:511 filters to own + partnered brand campaigns."
 *
 * That is reproduced by composing the SAME three predicates the planner's data
 * path composes, each imported from its canonical home rather than re-expressed
 * here:
 *   - `GET /api/campaigns`'s where-clause  — own, non-master, non-archived;
 *   - `isOrgRootBrandCampaign`             — dual-account F1, the org's own
 *                                            program row is not a creator
 *                                            campaign (a WRITE path must never
 *                                            mint a post into it);
 *   - `excludeCommunityCampaigns`          — communities are metrics-only and
 *                                            are not postable. This is the
 *                                            literal function the planner calls.
 *
 * Used by BOTH the picker's option list and the Add endpoint's authorization,
 * so a campaign that is offered is a campaign that will be accepted.
 */
export async function listPostableCampaigns(
  creatorUserId: string,
): Promise<PostableCampaign[]> {
  const campaigns = await prisma.campaign.findMany({
    where: { userId: creatorUserId, isMaster: false, archivedAt: null },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      name: true,
      color: true,
      brandId: true,
      userId: true,
      brand: { select: { id: true, orgType: true } },
    },
  });

  return excludeCommunityCampaigns(
    campaigns.filter((c) => !isOrgRootBrandCampaign(c)),
  ).map((c) => ({
    id: c.id,
    name: c.name,
    color: c.color,
    brandId: c.brandId,
  }));
}

// ═══════════════════════════════════════════════════════════════════════════
// Q12.6 — "ADD TO POST PLANNER"
// ═══════════════════════════════════════════════════════════════════════════

export type AddToPlannerResult =
  | {
      ok: true;
      scheduledPostId: string;
      /** FALSE when an existing row was returned — the idempotent replay. */
      created: boolean;
    }
  | {
      ok: false;
      status: 400 | 403 | 404 | 409;
      reason:
        | "REQUEST_NOT_FOUND"
        | "NOT_DELIVERED"
        | "NO_DELIVERED_ASSET"
        | "CAMPAIGN_REQUIRED"
        | "CAMPAIGN_NOT_FOUND"
        | "NO_LINKED_ACCOUNT_CAMPAIGN"
        | "TRIAL_ENDED";
      message: string;
    };

/** Advisory-lock key for one request's Add operation. */
export function addToPlannerLockKey(editRequestId: string): string {
  return `edit-request-add-to-planner:${editRequestId}`;
}

/**
 * Turn a DELIVERED edit request into a new Post Planner row.
 *
 * ═══ IT GOES THROUGH THE SHARED SCHEDULING LAYER. THAT IS NOT OPTIONAL ═════
 * `createScheduledPostRow` (lib/scheduling/create.ts) is the `ScheduledPost`
 * row-creation chokepoint. This is the SEVENTH creator, and it registers itself
 * as one by adding `EDIT_REQUEST_DELIVERY` to the closed `ScheduleOrigin` union
 * — which is what makes "did we route the new path through the layer?" a
 * compile-time question. Hand-rolling `prisma.scheduledPost.create` here would
 * make this the 15th un-migrated call site the layer was built to prevent.
 *
 * ═══ NO CREDIT IS CHARGED HERE ═════════════════════════════════════════════
 * The 4 EDIT credits were taken at request submission. Q12's billing note: the
 * separate 1-credit POST charge happens when the resulting post is SCHEDULED
 * for publish, not when the row is created. This function creates a row with no
 * targets and NO `publishJobId`, exactly like a planner "+ Add" shell — the
 * worker's `!post.publishJobId` refusal keeps it unpublishable until the creator
 * schedules it for real, and that later action is what costs the 1 credit.
 *
 * ═══ A COMPOSER-RAISED REQUEST ALREADY HAS A PLANNER ROW ═══════════════════
 * `EditRequest.scheduledPostId` (added 2026-08-03) is non-null when the
 * New-video composer's Plan path raised the request. That link runs the
 * OPPOSITE way to this function's: the planner row came FIRST and the request
 * points at it. When it is set and the row still belongs to the creator, this
 * function ATTACHES the delivered video to that row and returns it with
 * `created: false` — it does not mint a second one. One video, one planner
 * entry, and the entry is the one the creator has been looking at.
 *
 * The /editing flow (Q12.5) leaves that column NULL and is completely
 * unchanged: it still creates the row here, because there is none yet.
 *
 * ═══ IDEMPOTENT, INCLUDING FOR REQUESTS WITH NO LINK ═══════════════════════
 * A double-click must not create two planner rows, and a request submitted
 * from /editing has no `scheduledPostId` to key on. Two existing constraints
 * are composed for that case:
 *
 *   1. `Video.storagePath` is `@unique`. The delivered asset has exactly one
 *      `Video` row, forever — so "has this delivery been added?" is answerable
 *      from data that already exists.
 *   2. A Postgres ADVISORY TRANSACTION LOCK on the request id serialises
 *      concurrent Adds. Without it, two simultaneous requests could both read
 *      "no planner row yet" before either wrote one. With it, the second waits,
 *      then reads the first one's row and returns it. Same primitive
 *      `getOrCreateCreditAccountInTx` and `lib/creator-lifecycle-lock.ts` use.
 *
 * The lock is `xact`-scoped, so it releases when the transaction ends whether
 * that is a commit or a rollback — there is no unlock path to forget.
 */
export async function addDeliveredEditToPlanner(args: {
  creatorUserId: string;
  editRequestId: string;
  campaignId: string;
  deliveryIndex?: number;
  now?: Date;
  /** The creator's IANA zone, when the caller knows it (the browser does).
   *  Omitted → resolved from `creatorTimeZone`, never from the server's. */
  timeZone?: string;
}): Promise<AddToPlannerResult> {
  // Q12.6: "The creator needs to choose a campaign that it's a part of." A
  // blank one is refused before anything is read.
  const campaignId = (args.campaignId ?? "").trim();
  if (!campaignId) {
    return {
      ok: false,
      status: 400,
      reason: "CAMPAIGN_REQUIRED",
      message: "Choose a UGC Deal before adding this video to the planner.",
    };
  }

  const request = await prisma.editRequest.findFirst({
    where: { id: args.editRequestId, creatorUserId: args.creatorUserId },
    select: {
      id: true,
      status: true,
      title: true,
      caption: true,
      notes: true,
      referenceVideoId: true,
      referenceVideoType: true,
      referenceVideoSnapshot: true,
      deliveredAssetPath: true,
      videoCount: true,
      deliveries: { select: { index: true, assetPath: true } },
      deliveryNote: true,
      scheduledPostId: true,
      plannedPostIds: true,
    },
  });
  if (!request) {
    return {
      ok: false,
      status: 404,
      reason: "REQUEST_NOT_FOUND",
      message: "Request not found.",
    };
  }
  if (request.status !== EDIT_REQUEST_STATUS.DELIVERED) {
    return {
      ok: false,
      status: 409,
      reason: "NOT_DELIVERED",
      message: "This request has not been delivered yet.",
    };
  }
  const deliveryIndex = args.deliveryIndex ?? 0;
  if (!Number.isInteger(deliveryIndex) || deliveryIndex < 0 || deliveryIndex >= request.videoCount) {
    return { ok: false, status: 400, reason: "NO_DELIVERED_ASSET", message: "Choose a valid finished video." };
  }
  const selectedPath = currentDeliveryPaths(request).find((delivery) => delivery.index === deliveryIndex)?.assetPath;
  if (!selectedPath) {
    return {
      ok: false,
      status: 409,
      reason: "NO_DELIVERED_ASSET",
      message: "This delivery has no video attached.",
    };
  }

  // The picker's rules ARE the authorization. `listPostableCampaigns` is the
  // same function that produced the options, so an option that was offered is
  // accepted and one that was not is refused — the two cannot disagree.
  const postable = await listPostableCampaigns(args.creatorUserId);
  const campaign = postable.find((c) => c.id === campaignId);
  if (!campaign) {
    return {
      ok: false,
      status: 404,
      reason: "CAMPAIGN_NOT_FOUND",
      message: "UGC Deal not found, archived, or not available for posting.",
    };
  }

  const assetPath = selectedPath;
  const scheduledAt = defaultScheduledAt(
    args.now ?? new Date(),
    args.timeZone?.trim() || (await creatorTimeZone(args.creatorUserId)),
  );
  // The delivered object's REAL type and size — the same read
  // `deliverEditRequest` does, for the same reason: this mint used to hardcode
  // `video/mp4` / 0 bytes, and `GET /api/videos/[id]/stream` serves
  // `Video.mimeType` verbatim. Best-effort and OUTSIDE the transaction below.
  const head = await headObject(assetPath).catch(() => null);
  // Q12.6: "the campaign, the reference video, the caption, and everything."
  const description = request.caption ?? request.title ?? "";

  return prisma.$transaction<AddToPlannerResult>(async (tx) => {
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${addToPlannerLockKey(
        args.editRequestId,
      )}, 0))`,
    );

    // ── The delivered object becomes a first-class Video, exactly once. ────
    let video = await tx.video.findUnique({
      where: { storagePath: assetPath },
      select: { id: true, userId: true },
    });
    if (!video) {
      try {
        video = await tx.video.create({
          data: {
            userId: args.creatorUserId,
            filename: assetPath.split("/").pop() ?? "edited-video",
            storagePath: assetPath,
            // ⛳ The object's own type and size, read above — not a
            // placeholder. `deliveredCutMimeType` is the SAME resolver the
            // editor-side deliver rail uses, so one delivered file gets one
            // answer whichever rail mints its row first.
            sizeBytes: BigInt(Math.max(0, Math.trunc(head?.contentLength ?? 0))),
            mimeType: deliveredCutMimeType(assetPath, head?.contentType ?? null),
          },
          select: { id: true, userId: true },
        });
      } catch (err) {
        // `Video.storagePath` is @unique. Under the advisory lock this is
        // unreachable — the loser of a race waits and then FINDS the row above
        // rather than racing the insert. Kept as defence in depth, exactly as
        // `getOrCreateCreditAccountInTx` does: without it, a P2002 escaping to
        // the route turns a successful concurrent Add into a 500 for the user
        // whose click merely arrived second.
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === "P2002"
        ) {
          video = await tx.video.findUnique({
            where: { storagePath: assetPath },
            select: { id: true, userId: true },
          });
          if (!video) throw err;
        } else {
          throw err;
        }
      }
    }

    // ── Already added? Return that row. THIS is the idempotency. ───────────
    const existing = await tx.scheduledPost.findFirst({
      where: { userId: args.creatorUserId, videoId: video.id },
      select: { id: true },
      orderBy: { createdAt: "asc" },
    });
    if (existing) {
      return { ok: true, scheduledPostId: existing.id, created: false };
    }

    // ── THE LINK RUNS THE OTHER WAY FOR A COMPOSER-RAISED REQUEST. ────────
    // `EditRequest.scheduledPostId` is non-null only when the New-video
    // composer's Plan path raised this request, and it names a planner row
    // that ALREADY EXISTS — the post the creator was planning when they
    // attached the ingredients. Minting a second row here would give one video
    // two planner entries: the planned one the creator has been looking at
    // (and may have scheduled, captioned, and targeted) and a fresh empty one
    // carrying the delivery. The creator's goal — "the edit is on the post I
    // planned" — is satisfied by ATTACHING, so attach.
    //
    // Re-scoped on `userId` rather than trusted from the column: SetNull on
    // delete means this id can go stale, and a row that no longer exists or is
    // no longer theirs falls through to the normal create below.
    const mapped = Array.isArray(request.plannedPostIds) ? request.plannedPostIds : null;
    const targetPostId = mapped
      ? (typeof mapped[deliveryIndex] === "string" ? mapped[deliveryIndex] : null)
      : deliveryIndex === 0 ? request.scheduledPostId : null;
    if (targetPostId) {
      const planned = await tx.scheduledPost.findFirst({
        where: { id: targetPostId, userId: args.creatorUserId },
        select: { id: true, videoId: true },
      });
      if (planned) {
        // Only fill an EMPTY video slot. A planner row that already has a
        // video has been worked on since — silently overwriting it would
        // destroy the creator's own upload, and there is no undo. The guard is
        // in the `where`, so two concurrent deliveries cannot both win it.
        if (!planned.videoId) {
          await tx.scheduledPost.updateMany({
            where: {
              id: planned.id,
              userId: args.creatorUserId,
              videoId: null,
            },
            data: {
              videoId: video.id,
              // The edit came back — same reasoning as the created-row branch
              // below: the creative work is done, so it lands in the planner's
              // EDITING-complete lane.
              creativePhase: "FEEDBACK",
            },
          });
        }
        // `created: false` — no NEW planner row exists because of this call,
        // which is exactly what the flag means to every caller of it.
        return { ok: true, scheduledPostId: planned.id, created: false };
      }
      if (mapped) {
        return { ok: false, status: 409, reason: "CAMPAIGN_NOT_FOUND",
          message: "The original planner post for this finished video is unavailable." };
      }
    }

    // ⛳ THE ACCOUNTS GATE (owner, 2026-08-14) — see
    // lib/posts/require-linked-account-campaign.ts. Placed HERE, after both
    // idempotent-return branches above, not at the top of this function: an
    // Add click that resolves to an EXISTING row (a replay, or an attach to
    // a row the composer already created) is completing work that was
    // already gated at ITS creation time, never a fresh creation this gate
    // should touch. Only the branch below, which is about to mint a
    // genuinely NEW ScheduledPost, is in scope.
    if (!(await hasLinkedAccountCampaign(args.creatorUserId))) {
      return {
        ok: false,
        status: 403,
        reason: "NO_LINKED_ACCOUNT_CAMPAIGN",
        message:
          "You need a campaign with a connected account before you can plan or post. Set one up at /campaigns.",
      };
    }

    // ⛳ THE TRIAL POST CAP. `assertSchedulingAllowed` is inert by design
    // (lib/scheduling/hooks.ts must not import `@/lib/plan` — worker
    // boundary), so this origin never consulted `canCreatePost`. TrialGate
    // walls pages; this mint does not. Same shared gate POST /api/posts and
    // batch-plan already call.
    //
    // Placed HERE, after both idempotent-return branches: a replay or an
    // attach to a composer-raised row is completing work that was already
    // gated at ITS creation, never a fresh admission. Only the branch
    // below, which is about to mint a genuinely NEW ScheduledPost, is in
    // scope.
    const planCheck = await canCreatePost(args.creatorUserId);
    if (!planCheck.allowed) {
      return {
        ok: false,
        status: 403,
        reason: "TRIAL_ENDED",
        message: planCheck.reason,
      };
    }

    // The creator's "Require approval by default" (owner 2026-10-23): a
    // delivered edit lands as a NEW planner row, so it starts like any other.
    const requireApprovalDefault = await loadNewPostRequireApproval(args.creatorUserId);

    const row = await createScheduledPostRow(
      {
        origin: "EDIT_REQUEST_DELIVERY",
        userId: args.creatorUserId,
        campaignId: campaign.id,
        hasVideo: true,
        // No `PostTarget` rows and no publish job: this is a planner row the
        // creator still has to schedule, and scheduling it is what costs the
        // separate 1 POST credit.
        hasTargets: false,
        willPublish: false,
      },
      () =>
        tx.scheduledPost.create({
          data: {
            userId: args.creatorUserId,
            campaignId: campaign.id,
            videoId: video!.id,
            description,
            script: request.notes ?? null,
            scheduledAt,
            status: "SCHEDULED",
            // The edit came back — the creative work is done, so the row lands
            // in the planner's EDITING-complete lane rather than NOT_STARTED.
            creativePhase: "FEEDBACK",
            creatorRequireApproval: requireApprovalDefault,
            // Carried across (Q12.6 "the reference video"). The request could
            // not have existed without one — Q12.3 makes it mandatory.
            referenceVideoId: request.referenceVideoId,
            referenceVideoType:
              (request.referenceVideoType as "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" | null) ??
              null,
            ...(request.referenceVideoSnapshot != null
              ? {
                  referenceVideoSnapshot:
                    request.referenceVideoSnapshot as Prisma.InputJsonValue,
                }
              : {}),
            sortOrder: INITIAL_TOP_SORT_ORDER + (Date.now() % 1_000_000),
          },
          select: { id: true },
        }),
    );

    return { ok: true, scheduledPostId: row.id, created: true };
  });
}
