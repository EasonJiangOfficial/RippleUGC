/**
 * GET    /api/posts/[id] — get a single post with full details, platform metrics & revenue
 * PATCH  /api/posts/[id] — update description/scheduledAt/videoId (only if SCHEDULED)
 * DELETE /api/posts/[id] — cancel a scheduled post
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { requireSession } from "@/lib/session";
import { resolveActingUserId } from "@/lib/community";
import { prisma } from "@/lib/prisma";
import {
  postQueue,
  engagementQueue,
  cancelWarmupJobs,
  cancelPostReminderJob,
  enqueuePostReminder,
} from "@/lib/queue";
import { publishPostEvent } from "@/lib/redis-pubsub";
import { createSignedDownloadUrl, deleteStorageObject, getPublicUrl } from "@/lib/storage";
import { toNum, toNumOrNull, roundCents } from "@/lib/money";
import { computeCpmPay, sanitizeCpmTiers, type CpmTier } from "@/lib/pay-cpm";
import {
  computeAggregatePay,
  cpmPayForRate,
  resolveRowRate,
  type AggregateVideoInput,
  type FallbackRate,
  type RateSnapshotRow,
} from "@/lib/pay-aggregate";
import {
  isValidStatusTransition,
  explainBlockedTransition,
  type PostStatus,
} from "@/lib/posts/status-transitions";
import { canCreatePost } from "@/lib/plan";
import { postNeedsApproval } from "@/lib/approval/gate";
import { notifyApprovalRequest } from "@/lib/messaging";
import {
  notifyEditorsVideoHandedOff,
  notifyVaVideoScheduled,
} from "@/lib/notification-service";
import { planFootageTransition } from "@/lib/footage/workflow";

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
  videoId: z.string().optional(),
  postToAccountIds: z.array(z.string()).min(1).optional(),
  // Opt into the 10-second minimum schedule buffer for "post now"
  // saves coming through the slideout. Mirrors POST /api/posts so the
  // blank-draft PATCH path enqueues immediately like fresh creates do.
  // Only honored when no warmup / approval requires real lead time.
  postNow: z.boolean().optional(),
  // Per-account TikTok + YouTube compliance settings keyed by
  // connectedAccountId. Required for every TIKTOK / YOUTUBE accountId
  // in `postToAccountIds` (no app defaults — TikTok CSG + COPPA).
  // Same shape POST /api/posts accepts; mirrored here so blank-draft
  // PATCH saves through the slideout don't strand targets with NULL
  // compliance fields.
  tiktokSettings: z
    .record(
      z.string(),
      z.object({
        privacyLevel: z.enum([
          "PUBLIC_TO_EVERYONE",
          "MUTUAL_FOLLOW_FRIENDS",
          "FOLLOWER_OF_CREATOR",
          "SELF_ONLY",
        ]),
        allowComment: z.boolean(),
        allowDuet: z.boolean(),
        allowStitch: z.boolean(),
        disclosureEnabled: z.boolean(),
        isBrandOrganic: z.boolean(),
        isBrandedContent: z.boolean(),
      }),
    )
    .optional(),
  youtubeSettings: z
    .record(
      z.string(),
      z.object({
        title: z.string().trim().min(1).max(100),
        privacy: z.enum(["public", "unlisted", "private"]),
        // categoryId is optional in PATCH because the planner UI started
        // shipping it after this route — older clients without the field
        // continue to work; the server doesn't persist it on PostTarget.
        categoryId: z.string().min(1).optional(),
        madeForKids: z.boolean(),
      }),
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
      z.object({
        trialReel: z.boolean(),
        trialReelType: z.enum(["manual", "performance"]),
      }),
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
    .enum(["NOT_STARTED", "FILMING", "EDITING", "FEEDBACK", "POSTED"])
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
});

type Params = { params: Promise<{ id: string }> };

// ─── Revenue calculation ──────────────────────────────────────────────────────

interface ViewBonus {
  readonly views: number;
  readonly bonus: number;
}

interface PostPaySnapshot {
  // Decimal money columns (audit P1-8) — converted to plain numbers below.
  readonly paymentPerVideoSnapshot: Prisma.Decimal | null;
  readonly basePayMinViewsSnapshot: number;
  readonly viewBonusesSnapshot: unknown;
  readonly viewBonusModeSnapshot: string;
  readonly cpmRateSnapshot: Prisma.Decimal | null;
  readonly cpmViewUnitSnapshot: number;
  readonly cpmCapViewsSnapshot: number | null;
  readonly cpmTiersSnapshot: unknown;
  readonly cpmModeSnapshot: string;
  readonly cpmMinViewsSnapshot: number | null;
  readonly manualEarningsOverride: Prisma.Decimal | null;
}

interface CampaignPayFallback {
  readonly paymentPerVideo: Prisma.Decimal | null;
  readonly basePayMinViews: number;
  readonly viewBonuses: unknown;
  readonly viewBonusMode: string;
  readonly cpmRate: Prisma.Decimal | null;
  readonly cpmViewUnit: number;
  readonly cpmCapViews: number | null;
  readonly cpmTiers: unknown;
  readonly cpmMode: string;
  readonly cpmMinViews: number | null;
}

interface ResolvedPostRate {
  paymentPerVideo: number | null;
  basePayMinViews: number;
  viewBonuses: ViewBonus[] | null;
  viewBonusMode: string;
  cpmRate: number | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  cpmTiers: CpmTier[];
  cpmMode: string;
  cpmMinViews: number | null;
}

/**
 * Pick the rate to use for revenue calc — prefer the per-post snapshot
 * (locked in at sync time) and fall back to the campaign's current values
 * for legacy posts that have no snapshot recorded. "Has a snapshot" = ANY
 * pay component captured (base pay, bonuses, OR CPM).
 *
 * Exported for unit tests only (see __tests__/api/posts-id-route.test.ts) —
 * mirrors the buildConsistencyResponse precedent in
 * app/api/dashboard/posting-consistency/route.ts.
 */
export function resolveRate(
  snapshots: readonly PostPaySnapshot[],
  campaign: CampaignPayFallback | null
): ResolvedPostRate {
  // Prefer the first post that has a real snapshot. Decimal money columns
  // are converted to plain numbers here at the boundary (audit P1-8).
  for (const s of snapshots) {
    const bonuses = (s.viewBonusesSnapshot as ViewBonus[] | null) ?? null;
    const cpmTiers = (s.cpmTiersSnapshot as CpmTier[] | null) ?? null;
    // `?? null` everywhere — INCLUDING the base-pay column: row shapes
    // minted before the CPM columns (or a narrower select) read missing
    // columns as undefined, and undefined must mean "no snapshot", never
    // "has a snapshot". Without the base-pay guard an undefined
    // paymentPerVideoSnapshot passed `!== null` and registered as a $0-base
    // snapshot (adversarial review finding 3, PR #280 — mirrors
    // lib/pay-aggregate.ts resolveRowRate).
    const cpmRateSnap = s.cpmRateSnapshot ?? null;
    const paySnap = s.paymentPerVideoSnapshot ?? null;
    if (
      paySnap !== null ||
      bonuses !== null ||
      cpmRateSnap !== null ||
      cpmTiers !== null
    ) {
      return {
        paymentPerVideo: toNumOrNull(paySnap),
        basePayMinViews: s.basePayMinViewsSnapshot,
        viewBonuses: bonuses,
        viewBonusMode: s.viewBonusModeSnapshot,
        cpmRate: toNumOrNull(cpmRateSnap),
        cpmViewUnit: s.cpmViewUnitSnapshot ?? 1000,
        cpmCapViews: s.cpmCapViewsSnapshot ?? null,
        cpmTiers: cpmTiers ?? [],
        cpmMode: s.cpmModeSnapshot ?? "ADD",
        cpmMinViews: s.cpmMinViewsSnapshot ?? null,
      };
    }
  }

  if (!campaign) {
    return {
      paymentPerVideo: null,
      basePayMinViews: 0,
      viewBonuses: null,
      viewBonusMode: "REPLACE",
      cpmRate: null,
      cpmViewUnit: 1000,
      cpmCapViews: null,
      cpmTiers: [],
      cpmMode: "ADD",
      cpmMinViews: null,
    };
  }
  return {
    paymentPerVideo: toNumOrNull(campaign.paymentPerVideo),
    basePayMinViews: campaign.basePayMinViews,
    viewBonuses: (campaign.viewBonuses as ViewBonus[] | null) ?? null,
    viewBonusMode: campaign.viewBonusMode,
    cpmRate: toNumOrNull(campaign.cpmRate ?? null),
    cpmViewUnit: campaign.cpmViewUnit ?? 1000,
    cpmCapViews: campaign.cpmCapViews ?? null,
    cpmTiers: (campaign.cpmTiers as CpmTier[] | null) ?? [],
    cpmMode: campaign.cpmMode ?? "ADD",
    cpmMinViews: campaign.cpmMinViews ?? null,
  };
}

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

type PayoutBreakdown = ReturnType<typeof computePayout>;

/** A campaign PlatformPost row as the marginal-revenue alignment selects it. */
type CampaignPayRow = RateSnapshotRow & {
  id: string;
  viewCount: number | null;
  postedAt: Date | null;
  excludeFromEarnings: boolean;
  manualEarningsOverride: Prisma.Decimal | null;
  unifiedVideoLink: { unifiedVideoId: string } | null;
};

function fallbackRateFromCampaign(campaign: CampaignPayFallback): FallbackRate {
  return {
    paymentPerVideo: toNum(campaign.paymentPerVideo),
    basePayMinViews: campaign.basePayMinViews,
    viewBonuses: (campaign.viewBonuses as ViewBonus[] | null) ?? [],
    viewBonusMode: campaign.viewBonusMode,
    cpmRatePerUnit: toNumOrNull(campaign.cpmRate ?? null),
    cpmViewUnit: campaign.cpmViewUnit ?? 1000,
    cpmCapViews: campaign.cpmCapViews ?? null,
    cpmTiers: sanitizeCpmTiers((campaign.cpmTiers as CpmTier[] | null) ?? null),
    cpmMode: campaign.cpmMode ?? "ADD",
    cpmMinViews: campaign.cpmMinViews ?? null,
  };
}

/**
 * Align a per-post payout with the CANONICAL campaign-level model
 * (lib/pay-aggregate computeAggregatePay): the view bonus pays ONCE per
 * campaign on SUMMED best-platform views — never per post.
 *
 * Attribution rule (proportional — per-post displays sum EXACTLY to the
 * canonical campaign total in every mode):
 *   - base + CPM are per-video in the canonical model → this post keeps its
 *     own gated base and CPM exactly.
 *   - the ONE campaign bonus distributes across non-excluded, non-override
 *     videos by best-platform view share (the bonus is matched on summed
 *     views, so views are the natural attribution key).
 *   - REPLACE where the bonus subsumes base pay (bonus > baseSum): the whole
 *     pool is the bonus — the post's total is its CPM + its view-share of
 *     the bonus, and the base line caps at what that leaves (canonical: the
 *     bonus replaced base pay).
 *   - lines ALWAYS sum to the displayed total; a single-video campaign
 *     reduces exactly to the canonical single-video numbers.
 *
 * Exported for unit tests only (same precedent as resolveRate above).
 */
export function alignRevenueWithAggregate<Row extends CampaignPayRow>(
  rows: readonly Row[],
  thisGroupRowIds: ReadonlySet<string>,
  campaign: CampaignPayFallback,
  perPost: PayoutBreakdown,
  options: {
    fallbackCampaignForRow?: (row: Row) => CampaignPayFallback | null | undefined;
  } = {},
): PayoutBreakdown {
  // The override IS the post's pay — campaign-independent.
  if (perPost.isManualOverride || rows.length === 0) return perPost;

  const fallbackForRow = (row: Row) =>
    fallbackRateFromCampaign(options.fallbackCampaignForRow?.(row) ?? campaign);

  // Collapse cross-platform copies: unified groups together, loners alone
  // (same grouping as lib/dashboard-earnings calcSnapshotDashboardEarnings).
  const groups = new Map<string, Row[]>();
  rows.forEach((row, i) => {
    const uvId = row.unifiedVideoLink?.unifiedVideoId;
    const key = uvId ? `u:${uvId}` : `s:${i}`;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  });

  const all: AggregateVideoInput[] = [];
  let thisInput: AggregateVideoInput | null = null;
  for (const group of groups.values()) {
    const best = group.reduce((a, b) =>
      (b.viewCount ?? 0) > (a.viewCount ?? 0) ? b : a,
    );
    const input: AggregateVideoInput = {
      bestViews: best.viewCount ?? 0,
      rate: resolveRowRate(best, fallbackForRow(best)),
      override:
        group.find((r) => r.manualEarningsOverride !== null)
          ?.manualEarningsOverride ?? null,
      excluded: group.some((r) => r.excludeFromEarnings),
      postedAt: best.postedAt ?? null,
    };
    all.push(input);
    if (group.some((r) => thisGroupRowIds.has(r.id))) thisInput = input;
  }
  // The post's rows aren't in the campaign-wide set (e.g. not yet synced) —
  // nothing to attribute against; the per-post numbers stand.
  if (!thisInput) return perPost;
  // Excluded videos pay $0 (and don't feed the aggregate).
  if (thisInput.excluded) {
    return { base: 0, bonus: 0, cpm: 0, total: 0, isManualOverride: false };
  }
  if (thisInput.override !== null) return perPost;

  const agg = computeAggregatePay(all);

  // This post's own per-video components under the lib-resolved rate.
  const ownBase =
    thisInput.bestViews >= thisInput.rate.basePayMinViews
      ? new Prisma.Decimal(thisInput.rate.paymentPerVideo)
      : new Prisma.Decimal(0);
  const ownCpm = cpmPayForRate(thisInput.bestViews, thisInput.rate);

  // View share over the videos that actually compete for the bonus pool.
  const sharers = all.filter((v) => !v.excluded && v.override === null);
  const sharedViews = sharers.reduce((sum, v) => sum + v.bestViews, 0);
  const share =
    sharedViews > 0
      ? thisInput.bestViews / sharedViews
      : 1 / Math.max(1, sharers.length);

  // cpmMode REPLACE composition (canonical: max(bonusLane, cpmSum)):
  //   - CPM lane wins → every video's display IS its own CPM (per-video CPM
  //     sums exactly to the canonical cpmSum; base/bonus are subsumed).
  //   - bonus lane wins → the CPM lane contributes nothing; the base/bonus
  //     attribution below runs with a zero CPM line.
  // cpmMode ADD keeps today's behavior: own CPM rides on top.
  const bonusLane =
    agg.bonusMode === "REPLACE"
      ? Prisma.Decimal.max(agg.basePaySum, agg.bonusPay)
      : agg.basePaySum.plus(agg.bonusPay);
  if (agg.cpmMode === "REPLACE" && agg.cpmPay.gt(bonusLane)) {
    const cpmTotal = Math.max(0, roundCents(toNum(ownCpm)));
    return {
      base: 0,
      bonus: 0,
      cpm: cpmTotal,
      total: cpmTotal,
      isManualOverride: false,
    };
  }
  const cpmContrib =
    agg.cpmMode === "REPLACE" ? new Prisma.Decimal(0) : ownCpm;

  const replaceDominated =
    agg.bonusMode === "REPLACE" && agg.bonusPay.gt(agg.basePaySum);
  const totalDec = replaceDominated
    ? agg.bonusPay.times(share).plus(cpmContrib)
    : agg.bonusMode === "REPLACE"
      ? ownBase.plus(cpmContrib)
      : ownBase.plus(cpmContrib).plus(agg.bonusPay.times(share));

  const total = Math.max(0, roundCents(toNum(totalDec)));
  const cpm = Math.min(roundCents(toNum(cpmContrib)), total);
  const base = Math.min(
    roundCents(toNum(ownBase)),
    Math.max(0, roundCents(total - cpm)),
  );
  const bonus = Math.max(0, roundCents(total - base - cpm));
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
      unifiedVideoLink: { select: { unifiedVideoId: true } },
    },
  });
  return alignRevenueWithAggregate(rows, thisGroupRowIds, campaign, perPost);
}

// ─── GET ──────────────────────────────────────────────────────────────────────

export async function GET(_req: NextRequest, { params }: Params) {
  const { actingUserId: userId, error } = await resolveActingUserId();
  if (error) return error;

  const { id } = await params;

  const post = await prisma.scheduledPost.findFirst({
    where: { id, userId: userId! },
    include: {
      video: true,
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
        },
      },
      targets: {
        include: { connectedAccount: true },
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
      engagementSessions: {
        where: { recordingUrl: { not: null } },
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
    return handlePlatformPostFallback(id, userId!);
  }

  // Fetch PlatformPost metrics for each published target.
  // CRITICAL: must scope by connectedAccountId AND platformPostId — `platformPostId`
  // alone is the external platform ID and is only unique per (account, post).
  const targetKeys = post.targets
    .filter((t): t is typeof t & { platformPostId: string } => !!t.platformPostId)
    .map((t) => ({
      connectedAccountId: t.connectedAccountId,
      platformPostId: t.platformPostId,
    }));

  const platformPosts = targetKeys.length > 0
    ? await prisma.platformPost.findMany({
        where: {
          OR: targetKeys.map((k) => ({
            connectedAccountId: k.connectedAccountId,
            platformPostId: k.platformPostId,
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
          manualEarningsOverride: true,
        },
      })
    : [];

  // Key by composite (account, platformPostId) so two accounts with the
  // same external ID don't collide.
  const metricsMap = new Map(
    platformPosts.map((pp) => [`${pp.connectedAccountId}:${pp.platformPostId}`, pp]),
  );

  // Build enriched targets with metrics
  const enrichedTargets = post.targets.map((t) => {
    const metrics = t.platformPostId
      ? metricsMap.get(`${t.connectedAccountId}:${t.platformPostId}`)
      : null;
    return {
      ...t,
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
    };
  });

  // Compute total views across all targets — shown in the UI as the
  // post's combined reach.
  const totalViews = enrichedTargets.reduce(
    (sum, t) => sum + (t.metrics?.viewCount ?? t.viewCount ?? 0),
    0
  );

  // Per-platform view counts qualify the post for base pay + bonus tiers
  // using the HIGHEST single-platform count — never the cross-platform sum.
  // This matches the finances route and the campaign Revenue panel's
  // calcPay: two targets at 600 views each must NOT clear a 1000-view
  // minimum just because 600 + 600 = 1200.
  const bestPlatformViews = enrichedTargets.reduce(
    (max, t) => Math.max(max, t.metrics?.viewCount ?? t.viewCount ?? 0),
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
        new Set(platformPosts.map((p) => p.id)),
        computePayout(bestPlatformViews, platformPosts, post.campaign),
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

  return NextResponse.json({
    ...post,
    // Surface the latest decision (who/when) as a single object; drop the raw
    // relation array from the payload (`undefined` is stripped by JSON).
    approvalRecords: undefined,
    approvalDecision: post.approvalRecords[0] ?? null,
    // post.campaign.paymentPerVideo is a Decimal money column — serialize
    // it so the client receives a plain number, not a quoted string (P1-8).
    campaign: post.campaign
      ? {
          ...post.campaign,
          paymentPerVideo: toNumOrNull(post.campaign.paymentPerVideo),
          // cpmRate is the only other Decimal in the cpm field set — raw
          // Decimals stringify wrong in JSON (Bugbot).
          cpmRate: toNumOrNull(post.campaign.cpmRate ?? null),
        }
      : post.campaign,
    video: safeVideo,
    targets: enrichedTargets,
    totalViews,
    revenue,
    videoUrl,
  });
}

// ─── Fallback: PlatformPost / UnifiedVideo ───────────────────────────────────

async function handlePlatformPostFallback(id: string, userId: string) {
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
        platform: l.platformPost.connectedAccount.platform,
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
            },
          },
        },
      },
    },
  });

  if (platformPost) {
    const campaign = platformPost.connectedAccount.campaign;

    const targets = [{
      id: platformPost.id,
      platformPostId: platformPost.platformPostId,
      status: "PUBLISHED",
      publishedAt: platformPost.postedAt.toISOString(),
      viewCount: platformPost.viewCount,
      connectedAccount: {
        platform: platformPost.connectedAccount.platform,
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

// ─── PATCH ────────────────────────────────────────────────────────────────────

export async function PATCH(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;
  const post = await prisma.scheduledPost.findFirst({
    where: { id, userId: userId! },
  });
  if (!post) return NextResponse.json({ error: "Not found" }, { status: 404 });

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
  const body = await req.json();
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { description, hashtags, script, scheduledAt, videoId, postToAccountIds, status: nextStatus, creativePhase, manualPostUrls, sortOrder, postNow, tiktokSettings, youtubeSettings, instagramSettings, campaignId: nextCampaignId, footageAction } = parsed.data;

  let footageWorkflowPatch: Record<string, unknown> | null = null;
  if (footageAction) {
    const footagePlan = planFootageTransition(
      {
        creativePhase: post.creativePhase as string,
        editorState: post.editorState,
        hasVideo: Boolean(post.videoId),
        footageApprovedAt: post.footageApprovedAt,
      },
      footageAction,
    );
    if (!footagePlan.ok) {
      return NextResponse.json({ error: footagePlan.message }, { status: footagePlan.status });
    }
    footageWorkflowPatch = { ...(footagePlan.patch as Record<string, unknown>) };
    if (footagePlan.setFootageApproved) {
      footageWorkflowPatch.footageApprovedAt = new Date();
    }
    if (footagePlan.clearFootageApproved) {
      footageWorkflowPatch.footageApprovedAt = null;
    }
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

  // Buffer logic: a SCHEDULED post only needs ~30 sec for the queue to pick
  // it up (or 10 sec when Post Now is on). Approval was removed, so there's
  // no longer a 5-minute reviewer buffer.
  //
  // `postNow` mirrors POST /api/posts: drops the buffer from 30s → 10s
  // so a blank-draft slideout save with the Post Now toggle on always
  // clears the buffer (the slideout rounds to the next minute mark +15s
  // ahead which is only sometimes ≥ 30s in the future).
  const minBufferMs = postNow ? 10 * 1000 : 30 * 1000;
  const minBufferLabel = postNow ? "10 seconds" : "30 seconds";
  if (newDate && newDate.getTime() - Date.now() < minBufferMs) {
    return NextResponse.json(
      { error: `Posts must be scheduled at least ${minBufferLabel} in the future` },
      { status: 400 }
    );
  }

  // Rescheduling a failed post requires a new date
  if (isReschedule && !newDate) {
    return NextResponse.json(
      { error: "A new scheduledAt is required when rescheduling a failed post" },
      { status: 400 }
    );
  }

  // Validate video ownership if replacing
  if (videoId) {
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
  if (nextCampaignId) {
    const campaign = await prisma.campaign.findFirst({
      where: { id: nextCampaignId, userId: userId!, archivedAt: null },
      select: { id: true },
    });
    if (!campaign) {
      return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
    }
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
  let reHoldForApproval = false;
  if (isRequeueToScheduled || isCampaignMoveWhileHoldable) {
    const finalCampaignId =
      nextCampaignId !== undefined ? nextCampaignId : post.campaignId;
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
      reHoldForApproval = postNeedsApproval(finalCampaign);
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
  const releaseFromHold = isCampaignChangeOffHeld && !reHoldForApproval;
  // The status the re-queue paths persist: PENDING_APPROVAL when the gate holds
  // it, else SCHEDULED. Used for BOTH the explicit REJECTED → SCHEDULED move and
  // the FAILED reschedule path so neither can publish past an approval gate.
  const requeueStatus: PostStatus = reHoldForApproval
    ? "PENDING_APPROVAL"
    : "SCHEDULED";

  const updated = await prisma.scheduledPost.update({
    where: { id },
    data: {
      // Codex HIGH 4: use `!== undefined` so an explicit empty string
      // clears the description (matches the hashtags/script pattern
      // below). The truthy check would silently drop "" → keep prior.
      ...(description !== undefined ? { description } : {}),
      ...(hashtags !== undefined ? { hashtags: hashtags ?? null } : {}),
      ...(script !== undefined ? { script: script ?? null } : {}),
      ...(newDate ? { scheduledAt: newDate } : {}),
      ...(videoId ? { videoId } : {}),
      // Campaign reassignment — typically used by the blank-draft save
      // when the user picks a campaign in the slideout. Validate
      // ownership before writing (a crafted request must not bind one
      // user's post to another user's campaign).
      ...(nextCampaignId !== undefined
        ? { campaignId: nextCampaignId }
        : {}),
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
      ...(nextStatus && !isReschedule && nextStatus !== post.status
        ? { status: nextStatus === "SCHEDULED" ? requeueStatus : nextStatus }
        : {}),
      // Creative-production phase. Independent of status — purely a
      // content-creation workflow tag. No transition matrix; any value
      // accepted (zod restricts the literal set). The worker auto-syncs
      // `POSTED` when it flips status to PUBLISHED / PARTIALLY_PUBLISHED.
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
      ...(manualPostUrls
        ? { manualPostUrls: manualPostUrls as object }
        : {}),
      // Reset status when rescheduling a failed post. F2 re-hold: if the
      // campaign force-enables approval, the reschedule RE-ENTERS
      // PENDING_APPROVAL (requeueStatus) instead of SCHEDULED — the worker never
      // publishes it; only the brand's /approve releases it.
      ...(isReschedule ? { status: requeueStatus } : {}),
      // Bugbot re-hold: a bare campaign MOVE (no status change, no reschedule)
      // onto an approval-required brand campaign must flip the post to
      // PENDING_APPROVAL so its existing publish job is cancelled below and the
      // worker never claims it. The two status writes above don't cover this
      // path (nextStatus is unchanged / undefined and isReschedule is false), so
      // pin it explicitly when isCampaignMoveWhileHoldable drove the re-hold.
      ...(isCampaignMoveWhileHoldable && reHoldForApproval && !isReschedule
        ? { status: "PENDING_APPROVAL" as PostStatus }
        : {}),
      // Bugbot release: the symmetric case — a HELD post moved/detached onto a
      // campaign that no longer needs approval is RELEASED to SCHEDULED so it
      // can publish (its targets + publish job are set below). Without this the
      // post stays PENDING_APPROVAL forever with no approve path.
      ...(releaseFromHold ? { status: "SCHEDULED" as PostStatus } : {}),
    },
  });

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
    const ownedAccounts = await prisma.connectedAccount.findMany({
      where: { id: { in: postToAccountIds }, userId: userId! },
      select: { id: true, platform: true, username: true },
    });
    if (ownedAccounts.length !== postToAccountIds.length) {
      return NextResponse.json({ error: "One or more accounts not found" }, { status: 400 });
    }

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
        .filter((t) => t.tiktokPrivacyLevel)
        .map((t): [string, TikTokTargetSettings] => [
          t.connectedAccountId,
          {
            privacyLevel:
              t.tiktokPrivacyLevel as TikTokTargetSettings["privacyLevel"],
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
    const effectiveTikTok = (
      accountId: string,
    ): TikTokTargetSettings | undefined =>
      tiktokSettingsMap[accountId] ?? existingTikTokByAccount.get(accountId);
    for (const a of ownedAccounts.filter((x) => x.platform === "TIKTOK")) {
      const s = effectiveTikTok(a.id);
      if (!s) {
        return NextResponse.json(
          {
            error: `TikTok account @${a.username} requires privacy + interaction settings. Please review the TikTok section in the planner.`,
          },
          { status: 400 },
        );
      }
      if (s.isBrandedContent && s.privacyLevel === "SELF_ONLY") {
        return NextResponse.json(
          {
            error: `TikTok @${a.username}: branded content cannot use the private (Only Me) privacy level.`,
          },
          { status: 400 },
        );
      }
      if (s.disclosureEnabled && !s.isBrandOrganic && !s.isBrandedContent) {
        return NextResponse.json(
          {
            error: `TikTok @${a.username}: indicate whether your content promotes yourself ("Your brand"), a third party ("Branded content"), or both before posting.`,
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
    const fallbackYouTubeTitle =
      (description ?? "").trim().slice(0, 95) || "Untitled post";
    for (const a of ownedAccounts.filter((x) => x.platform === "YOUTUBE")) {
      if (!youtubeSettingsMap[a.id]) {
        youtubeSettingsMap[a.id] = {
          title: fallbackYouTubeTitle,
          privacy: "public",
          madeForKids: false,
        };
      }
    }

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
    const existingIgTrialByAccount = new Map(
      (
        await prisma.postTarget.findMany({
          where: {
            scheduledPostId: id,
            connectedAccount: { platform: "INSTAGRAM" },
          },
          select: { connectedAccountId: true, igTrialReelType: true },
        })
      ).map((t) => [t.connectedAccountId, t.igTrialReelType]),
    );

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
          ? instagramSettings?.[account.id]
          : null;
      const igTrialReelType = instagram
        ? instagram.trialReel
          ? instagram.trialReelType
          : null
        : account.platform === "INSTAGRAM"
          ? (existingIgTrialByAccount.get(account.id) ?? null)
          : null;
      return {
        scheduledPostId: id,
        connectedAccountId: account.id,
        status: updated.status,
        ...(tiktok
          ? {
              tiktokPrivacyLevel: tiktok.privacyLevel,
              tiktokAllowComment: tiktok.allowComment,
              tiktokAllowDuet: tiktok.allowDuet,
              tiktokAllowStitch: tiktok.allowStitch,
              tiktokIsBrandOrganic: tiktok.isBrandOrganic,
              tiktokIsBrandedContent: tiktok.isBrandedContent,
            }
          : {}),
        ...(youtube
          ? {
              youtubeTitle: youtube.title,
              youtubePrivacy: youtube.privacy,
              youtubeMadeForKids: youtube.madeForKids,
              ...(youtube.categoryId
                ? { youtubeCategoryId: youtube.categoryId }
                : {}),
            }
          : {}),
        ...(igTrialReelType ? { igTrialReelType } : {}),
      };
    });

    await prisma.$transaction(async (tx) => {
      await tx.postTarget.deleteMany({
        where: { scheduledPostId: id },
      });
      await tx.postTarget.createMany({
        data: targetRows,
      });
    });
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
    (tiktokSettings || youtubeSettings || instagramSettings)
  ) {
    const targets = await prisma.postTarget.findMany({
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
      if (t.connectedAccount.platform === "TIKTOK" && tt) {
        if (tt.isBrandedContent && tt.privacyLevel === "SELF_ONLY") {
          return NextResponse.json(
            {
              error: `TikTok @${t.connectedAccount.username}: branded content cannot use the private (Only Me) privacy level.`,
            },
            { status: 400 },
          );
        }
        await prisma.postTarget.update({
          where: { id: t.id },
          data: {
            tiktokPrivacyLevel: tt.privacyLevel,
            tiktokAllowComment: tt.allowComment,
            tiktokAllowDuet: tt.allowDuet,
            tiktokAllowStitch: tt.allowStitch,
            tiktokIsBrandOrganic: tt.isBrandOrganic,
            tiktokIsBrandedContent: tt.isBrandedContent,
          },
        });
      }

      const yt = youtubeSettings?.[t.connectedAccountId];
      if (t.connectedAccount.platform === "YOUTUBE" && yt) {
        await prisma.postTarget.update({
          where: { id: t.id },
          data: {
            youtubeTitle: yt.title,
            youtubePrivacy: yt.privacy,
            youtubeMadeForKids: yt.madeForKids,
            ...(yt.categoryId ? { youtubeCategoryId: yt.categoryId } : {}),
          },
        });
      }

      // Instagram Trial Reels — settings-only edit on a not-yet-published
      // target. trialReel=false explicitly CLEARS the column (back to a
      // normal reel); trialReel=true writes the graduation strategy. Only
      // INSTAGRAM targets are touched, so an entry keyed by a TikTok/
      // YouTube accountId is ignored.
      const ig = instagramSettings?.[t.connectedAccountId];
      if (t.connectedAccount.platform === "INSTAGRAM" && ig) {
        await prisma.postTarget.update({
          where: { id: t.id },
          data: {
            igTrialReelType: ig.trialReel ? ig.trialReelType : null,
          },
        });
      }
    }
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

  // Auto Feedback re-hold (Codex F2): when a re-queue RE-ENTERED
  // PENDING_APPROVAL (reHoldForApproval), the post is HELD again — it must NOT
  // get a publish job here (canEnqueue is gated below), and the targets are
  // pinned to PENDING_APPROVAL so the worker never claims them. We also notify
  // the brand on its DISCORD/SLACK connection (per-creator channel — R1),
  // mirroring the create route; ON_SITE needs no send (it surfaces in the
  // on-site queue). notifyApprovalRequest never throws.
  //
  // NOTE: there is NO creator self-release path. The user transition matrix
  // blocks PENDING_APPROVAL → SCHEDULED, so a held post can ONLY be released by
  // the brand via /api/posts/[id]/approve (handleApprovalDecision). A creator
  // can drop a held post (→ CANCELLED) but can never publish past the gate.
  if (reHoldForApproval) {
    await prisma.postTarget.updateMany({
      where: { scheduledPostId: id },
      data: { status: "PENDING_APPROVAL" },
    });
    // Clear any stale publish job from the prior SCHEDULED/FAILED life so the
    // worker can't pick it up while the post is held.
    if (post.publishJobId) {
      try {
        const stale = await postQueue.getJob(post.publishJobId);
        if (stale) await stale.remove();
      } catch {
        /* job may be gone/active — publishJobId mismatch guard aborts it */
      }
      await prisma.scheduledPost.update({
        where: { id },
        data: { publishJobId: null },
      });
    }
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

  // Bugbot release ("Campaign move leaves held posts stuck"): a HELD post moved
  // off approval is released back to SCHEDULED. The parent row was already
  // flipped to SCHEDULED in the update above; here we (1) flip its held targets
  // to SCHEDULED and (2) enqueue a publish job against its EXISTING scheduledAt
  // so it actually publishes — the normal canEnqueue path below requires a fresh
  // `newDate` and so never fires on a bare campaign move. Mirrors the brand
  // /approve release (handleApprovalDecision): a passed-due post gets a 5-min
  // buffer, and on enqueue failure we roll the row back to PENDING_APPROVAL so
  // nothing is left SCHEDULED with a phantom publishJobId. Skipped for tutorial
  // posts (never enqueued) and drafts (no video) — those just drop the hold.
  const releaseEligible =
    releaseFromHold &&
    !isTutorialPost &&
    Boolean(updated.videoId) &&
    (await prisma.postTarget.count({ where: { scheduledPostId: id } })) > 0;
  if (releaseFromHold) {
    await prisma.postTarget.updateMany({
      where: { scheduledPostId: id, status: "PENDING_APPROVAL" },
      data: { status: "SCHEDULED" },
    });
  }
  if (releaseEligible) {
    const RELEASE_BUFFER_MS = 5 * 60 * 1000;
    const timeUntilScheduled = updated.scheduledAt.getTime() - Date.now();
    const scheduledTimePassed = timeUntilScheduled <= 0;
    const releaseJobId = `post-${id}-${Date.now()}`;
    // Clear any stale job from the post's pre-hold life before minting a new one.
    if (post.publishJobId) {
      try {
        const stale = await postQueue.getJob(post.publishJobId);
        if (stale) await stale.remove();
      } catch {
        /* job may be gone/active — publishJobId mismatch guard aborts it */
      }
    }
    const newScheduledAt = scheduledTimePassed
      ? new Date(Date.now() + RELEASE_BUFFER_MS)
      : null;
    await prisma.scheduledPost.update({
      where: { id },
      data: {
        publishJobId: releaseJobId,
        ...(newScheduledAt ? { scheduledAt: newScheduledAt } : {}),
      },
    });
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
      // Enqueue failed — roll the row back to PENDING_APPROVAL (scoped to the
      // job we just minted) so the post isn't stranded SCHEDULED with a phantom
      // publishJobId. The held targets above stay SCHEDULED, but a held post can
      // still be re-released by re-saving; leaving them is harmless (the worker
      // only acts on the parent status). Logged, never thrown.
      await prisma.scheduledPost.updateMany({
        where: { id, status: "SCHEDULED", publishJobId: releaseJobId },
        data: { status: "PENDING_APPROVAL", publishJobId: null },
      });
      console.error(
        `[posts] release enqueue failed for ${id}; reset to PENDING_APPROVAL (retryable):`,
        err,
      );
    }
    publishPostEvent(id, { status: "SCHEDULED" });
  }

  // A held (re-entered PENDING_APPROVAL) post never enqueues a publish job —
  // only the brand's /approve does. Gate canEnqueue on !reHoldForApproval.
  // releaseFromHold has its own enqueue above, so exclude it here to avoid a
  // double-enqueue when a release coincides with a fresh scheduledAt.
  const canEnqueue =
    !isTutorialPost &&
    !reHoldForApproval &&
    !releaseFromHold &&
    Boolean(newDate) &&
    (updated.status === "SCHEDULED" || isReschedule) &&
    Boolean(updated.videoId) &&
    (await prisma.postTarget.count({ where: { scheduledPostId: id } })) > 0;
  if (canEnqueue && newDate) {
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

    // Use a versioned jobId so stale active jobs detect the mismatch and abort
    const newJobId = `post-${id}-${Date.now()}`;
    await prisma.scheduledPost.update({
      where: { id },
      data: { publishJobId: newJobId },
    });

    const delayMs = Math.max(0, newDate.getTime() - Date.now());
    await postQueue.add(
      "publish-post",
      { scheduledPostId: id },
      { delay: delayMs, jobId: newJobId }
    );

    // Re-time the warm-up reminder for the new publish time: remove the old
    // delayed reminder (BullMQ treats a duplicate jobId as a no-op, so we must
    // clear it before re-adding) then re-enqueue against the new time.
    await cancelPostReminderJob(id);
    await enqueuePostReminder(id, newDate);

    // Cancel any running warmup sessions for this post
    const runningWarmups = await prisma.engagementSession.findMany({
      where: { scheduledPostId: id, status: { in: ["PENDING", "RUNNING"] } },
    });
    if (runningWarmups.length > 0) {
      await prisma.engagementSession.updateMany({
        where: { id: { in: runningWarmups.map((s) => s.id) } },
        data: { status: "CANCELLED" },
      });
    }

    // Re-time warmup for the NEW publish time.
    //
    // Warmup is enqueued by the publish worker AT publish time, gated on
    // `warmupScheduled` (worker/index.ts is the single warmup-enqueue site).
    // So re-timing warmup is just: (1) remove any warmup jobs already queued
    // for this post (e.g. a FAILED-post retry that already enqueued warmup at
    // its old publish time — those `warmup-pre/post-<id>-<acct>` jobs must not
    // fire against the stale time) and (2) keep `warmupScheduled` accurate so
    // the next publish run re-enqueues warmup against the new time. Without
    // step (1), a stale warmup job from the prior attempt would still be
    // sitting in the queue tied to the old schedule.
    try {
      await cancelWarmupJobs(id);
    } catch (err) {
      console.warn(`[posts] Failed to cancel stale warmup jobs on reschedule for ${id}:`, err);
    }

    // Recompute whether this post still wants warmup, using the SAME
    // eligibility the worker uses (autoWarmup + cookies on a browser-bot
    // platform). A previously-warmup-scheduled post whose only eligible
    // accounts were removed should stop being treated as warmup-scheduled;
    // conversely, a reschedule that now includes eligible accounts on a post
    // that already had the flag stays scheduled. We never silently TURN ON
    // warmup the user opted out of — only posts that already had
    // `warmupScheduled` true (the per-post runWarmup decision) are kept, and
    // we clear it when no eligible target remains.
    if (updated.warmupScheduled) {
      const eligibleTargets = await prisma.postTarget.count({
        where: {
          scheduledPostId: id,
          connectedAccount: {
            autoWarmup: true,
            browserCookies: { not: null },
            platform: { in: ["INSTAGRAM", "TIKTOK"] },
          },
        },
      });
      if (eligibleTargets === 0) {
        await prisma.scheduledPost.update({
          where: { id },
          data: { warmupScheduled: false },
        });
      }
      // else: leave warmupScheduled=true — the worker re-enqueues warmup at
      // the new publish time on the next publish-post run.
    }
  }

  // When the post is being cancelled, remove any outstanding warmup jobs so
  // the warmup worker never fires for a post that will not publish.
  if (updated.status === "CANCELLED") {
    try {
      await cancelWarmupJobs(id);
      await cancelPostReminderJob(id);
      // Clear the warmupScheduled flag so the "Cancel warmup" button
      // never shows for a cancelled post.
      await prisma.scheduledPost.update({
        where: { id },
        data: { warmupScheduled: false },
      });
    } catch (err) {
      console.warn(`[posts] Failed to cancel warmup jobs on status=CANCELLED for ${id}:`, err);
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
    ...(newDate ? { scheduledAt: newDate.toISOString() } : {}),
  });

  // Editor/VA team-staff notifications (best-effort, money-free).
  const videoLabel =
    (updated.description?.trim() || updated.script?.trim() || "") as string;
  if (updated.creativePhase === "EDITING" && post.creativePhase !== "EDITING") {
    void notifyEditorsVideoHandedOff({
      creatorUserId: userId!,
      postId: id,
      videoLabel,
    }).catch((err) =>
      console.warn(`[posts] editor handoff notify failed for ${id}:`, err),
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

  return NextResponse.json(updated);
}

// ─── DELETE ───────────────────────────────────────────────────────────────────

export async function DELETE(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;
  const post = await prisma.scheduledPost.findFirst({
    where: { id, userId: userId! },
    include: {
      video: { select: { id: true, storagePath: true } },
      engagementSessions: { select: { id: true } },
    },
  });
  if (!post) return NextResponse.json({ error: "Not found" }, { status: 404 });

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

  // Remove queued engagement jobs (non-fatal)
  for (const session of post.engagementSessions) {
    try {
      const preJob = await engagementQueue.getJob(`engagement-pre-${session.id}`);
      if (preJob) await preJob.remove();
      const postJob = await engagementQueue.getJob(`engagement-post-${session.id}`);
      if (postJob) await postJob.remove();
    } catch (err) {
      console.warn(`[posts] Failed to remove engagement job for ${session.id}:`, err);
    }
  }

  // Remove queued warmup jobs + the warm-up reminder (non-fatal)
  try {
    await cancelWarmupJobs(id);
    await cancelPostReminderJob(id);
  } catch (err) {
    console.warn(`[posts] Failed to cancel warmup/reminder jobs for ${id}:`, err);
  }

  // HARDENING (LOW — storage-before-DB ordering): delete the Supabase object
  // BEFORE removing the DB rows. The previous order deleted the ScheduledPost
  // first and only then best-effort (catch + log) deleted storage, so a
  // storage failure (Supabase down / network) left the post row gone but the
  // object orphaned forever with no record of its path to reconcile. S3/Supabase
  // DeleteObject is idempotent (deleting a missing key succeeds), so doing it
  // first is safe: on success we proceed to the DB delete; on failure we abort
  // with the post row still intact, so the user can retry and nothing leaks.
  if (post.video) {
    try {
      await deleteStorageObject(post.video.storagePath);
    } catch (err) {
      console.error(`[posts] Failed to delete storage object ${post.video.storagePath}, aborting delete:`, err);
      return NextResponse.json(
        { error: "Could not delete the video file from storage. Please try again." },
        { status: 502 },
      );
    }
  }

  // Storage is gone (or there was no video) — now remove the DB rows.
  // Delete the post — cascades to targets, logs, approval records.
  await prisma.scheduledPost.delete({ where: { id } });

  if (post.video) {
    await prisma.video.delete({ where: { id: post.video.id } }).catch(() => {
      // Video may already be gone if cascade fired
    });
  }

  return NextResponse.json({ success: true });
}
