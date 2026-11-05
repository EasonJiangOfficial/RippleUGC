/**
 * PATCH /api/brand/posts/[id]/override — brand sets / clears a per-video
 * custom pay amount (click-to-edit on the creator-detail video ledger).
 *
 * Body (zod): { override: number | null }
 *   - a non-negative finite number SETS the override (rounded to whole
 *     cents — the column is Decimal(12,2); 2dp is the currency contract);
 *   - null CLEARS it ("Reset to standard" — back to computed pay).
 *
 * REUSES the existing per-video override plumbing end-to-end: the value is
 * written to `PlatformPost.manualEarningsOverride`, the SAME column the
 * creator-side PATCH /api/finances/post-payment writes and the one the
 * canonical pay engine already honors everywhere:
 *   - lib/pay-aggregate computeAggregatePay — override REPLACES that video's
 *     base + CPM (its views still feed the bonus aggregate);
 *   - lib/video-earnings buildVideoEarningsBreakdown — `hasOverride` +
 *     row money on BOTH the brand ledger and the creator's own panel;
 *   - lib/pay-cycle-service — cycles pay the override.
 * No display-only math anywhere: totals, cycles, and creator-side views all
 * agree automatically because they all read this one column.
 *
 * Like the /irrelevant + /match siblings, the write propagates to EVERY
 * linked PlatformPost in the cross-platform UnifiedVideo group (the builder
 * resolves a group's override from ANY member row, and a post can be split
 * out later — every row carrying the value keeps that deterministic), using
 * the SAME locked membership re-resolution (../../_group-lock.ts) so a
 * concurrent add-link can't leave a mixed group.
 *
 * Auth: same guard family as /irrelevant — requireBrandSession (owner OR
 * manager), COMMUNITY org 403 (re-verified from the DB), guardBrandPost (no
 * IDOR: the post must live on THIS brand's campaigns and the owning
 * creator must still be a member; otherwise 404 — so a member's
 * personal-campaign posts, which the widened ledger DISPLAYS, can never be
 * overridden: they are not payable). Mutations during a read-only
 * impersonation session are blocked in middleware (assertNotImpersonating-
 * Mutation rejects every non-GET request while the cookie is live).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { roundCents } from "@/lib/money";
import {
  computeStandardVideoOwnPayCents,
  type VideoEarningsCampaign,
} from "@/lib/video-earnings";
import { guardBrandPost } from "../../_guard";
import { groupBusyResponse, updateGroupUnderLock } from "../../_group-lock";

/**
 * Thrown inside the override transaction when the brand tries to set a NONZERO
 * amount on a group that has a creator-suppressed member (excludeFromEarnings /
 * markedIrrelevantAt). Group pay is `.some()`, so such a write would still
 * resolve to $0 — a silent void of the brand's decision. Surfaced as a 409 so
 * no phantom "$0-effective BRAND" row is ever written (money-safety, F5).
 */
class SuppressedRowConflict extends Error {}

const schema = z.object({
  override: z.number().finite().nonnegative().nullable(),
  // Optional brand note explaining the adjustment — surfaced to the creator
  // alongside "$orig → $new". Trimmed; blank is treated as absent.
  reason: z.string().trim().max(500).optional(),
});

// The campaign rate columns computeStandardVideoOwnPayCents needs as the
// snapshot-less fallback (VideoEarningsCampaign shape).
const campaignRateSelect = {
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
} as const;

// A zero-rate fallback so the standard-pay helper always has a non-null
// campaign shape (the row snapshots win anyway; this only matters for legacy
// snapshot-less rows when the post's campaign row can't be read).
const EMPTY_CAMPAIGN_RATE: VideoEarningsCampaign = {
  paymentPerVideo: null,
  basePayMinViews: 0,
  viewBonuses: null,
  viewBonusMode: "REPLACE",
  cpmRate: null,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmTiers: null,
  cpmMode: "ADD",
  cpmMinViews: null,
};

// The snapshot + view + exclusion columns the standard-pay computation reads
// from every group member row.
const standardPayRowSelect = {
  viewCount: true,
  excludeFromEarnings: true,
  markedIrrelevantAt: true,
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
  // Required by StandardPayRow since #836 (tier-evaluation-mode) — the standard
  // own-pay computation reads the row's snapshotted tier-evaluation mode.
  tierEvaluationModeSnapshot: true,
} as const;

type Params = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: Params) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  // This writes PlatformPost.manualEarningsOverride — real money.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const { id: postId } = await params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Provide override: a non-negative amount, or null to reset" },
      { status: 400 },
    );
  }

  // Brand-ONLY: a COMMUNITY org is also role=BRAND. Re-verify the sub-type
  // from the DB (stale JWT orgType can't lie) and reject — mirrors the
  // /irrelevant sibling. Communities have no payout lens to override.
  const org = await prisma.user.findUnique({
    where: { id: brandId! },
    select: { orgType: true },
  });
  if (org?.orgType === COMMUNITY_ORG_TYPE) {
    return NextResponse.json(
      { error: "Community organizations cannot override video pay" },
      { status: 403 },
    );
  }

  const guard = await guardBrandPost(brandId!, postId);
  if (!guard.ok) {
    return NextResponse.json({ error: guard.message }, { status: guard.status });
  }

  // Whole cents only — the column is Decimal(12,2) and every consumer
  // formats 2dp; rounding here keeps float dust out of the canonical engine.
  const override =
    parsed.data.override === null ? null : roundCents(parsed.data.override);
  const reason = parsed.data.reason ? parsed.data.reason : null;

  // The post's campaign rate — the snapshot-less fallback for the standard-pay
  // computation (row snapshots win; this only covers legacy rows). Read only
  // when SETTING an override. `guard.campaignId` is the verified brand campaign.
  const campaignRate =
    override === null
      ? null
      : ((await prisma.campaign.findUnique({
          where: { id: guard.campaignId },
          select: campaignRateSelect,
        })) as VideoEarningsCampaign | null);

  // Group-wide write under the shared locks (see _group-lock.ts): every member
  // row ON THIS POST'S DEAL carries the same override / clear. Scoped to the
  // deal, not just the brand: a group spanning two deals of one brand must
  // not have the override paid by both deals.
  // Attribution (source / standard-original / reason) is stamped in lockstep so
  // the creator can see "Adjusted by your brand: $orig → $new".
  let result: { count: number };
  try {
    result = await updateGroupUnderLock(
      postId,
      guard.brandId,
      async (tx, memberIds) => {
        if (override === null) {
          // Reset to standard — clear the amount AND all attribution together.
          return tx.platformPost.updateMany({
            where: { id: { in: memberIds } },
            data: {
              manualEarningsOverride: null,
              overrideSource: null,
              overrideOriginalCents: null,
              overrideReason: null,
            },
          });
        }

        // Capture the STANDARD computed own-pay (base + CPM, no override, no
        // bonus) the override REPLACES — via the SAME canonical helper the
        // earnings ledger uses, over the exact group rows under lock.
        const rows = await tx.platformPost.findMany({
          where: { id: { in: memberIds } },
          select: standardPayRowSelect,
        });

        // F5 money-safety: a NONZERO brand override on a creator-suppressed
        // member would still pay $0 (group pay is `.some()`: any excluded or
        // marked-irrelevant member zeroes the whole video), silently voiding the
        // brand's payout decision. Refuse with 409 rather than persist a phantom
        // $0-effective BRAND row. A $0 override is allowed (it matches the
        // suppression — no silent void). CONSERVATIVE: we do NOT auto-clear the
        // creator's suppression here — that is a deferred product choice.
        if (
          override !== 0 &&
          rows.some(
            (r) =>
              r.excludeFromEarnings === true || r.markedIrrelevantAt != null,
          )
        ) {
          throw new SuppressedRowConflict();
        }

        const originalCents = computeStandardVideoOwnPayCents(
          campaignRate ?? EMPTY_CAMPAIGN_RATE,
          rows,
        );

        return tx.platformPost.updateMany({
          where: { id: { in: memberIds } },
          data: {
            manualEarningsOverride: override,
            overrideSource: "BRAND",
            overrideOriginalCents: originalCents,
            overrideReason: reason,
          },
        });
      },
      { campaignId: guard.campaignId },
    );
  } catch (err) {
    if (err instanceof SuppressedRowConflict) {
      return NextResponse.json(
        {
          error:
            "This video is excluded or marked irrelevant by the creator. Ask them to restore it before setting a pay amount.",
        },
        { status: 409 },
      );
    }
    const busy = groupBusyResponse(err);
    if (busy) return busy;
    throw err;
  }

  return NextResponse.json({
    success: true,
    override,
    updatedRows: result.count,
  });
}
