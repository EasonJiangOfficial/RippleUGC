/**
 * DELETE /api/campaigns/[id]/accounts/[accountId]
 * Removes an account from a campaign (sets campaignId to null).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import {
  reconcileBrandInspiration,
  reconcileGroupInspiration,
} from "@/lib/brand-inspiration";
import { routeHandler } from "@/lib/api/json-boundary";
import {
  refuseAdminControlledCampaignWrite,
  adminControlledCampaignWriteResponse,
} from "@/lib/connected-account/campaign-bind-guard";

type Params = { params: Promise<{ id: string; accountId: string }> };

async function deleteHandler(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id: campaignId, accountId } = await params;

  const account = await prisma.connectedAccount.findFirst({
    where: { id: accountId, userId: userId!, campaignId },
  });
  if (!account) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // ─── THE BOOSTED INVARIANT ────────────────────────────────────────────────
  // This route IS a detach, so it is the plainest possible way for a creator to
  // take an account off a BOOSTED campaign an admin bound it to. Same shared
  // guard as every other write path. After the 404 above, so a stranger probing
  // ids still learns nothing about which campaigns exist.
  const refusal = await refuseAdminControlledCampaignWrite(
    [campaignId],
    account.id,
  );
  if (refusal) return adminControlledCampaignWriteResponse(refusal);

  await prisma.connectedAccount.update({
    where: { id: accountId },
    data: { campaignId: null },
  });

  // The account is no longer campaign-scoped — drop it from campaign-mates'
  // sync-managed "Same-Campaign Creators" rows now instead of waiting for the
  // daily reconcile cron. (Both helpers swallow their own errors; an account
  // that still has posts targeting the campaign keeps qualifying.)
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { brandId: true, masterCampaignId: true },
  });
  // The reconcile helpers swallow their own errors but report ok — the detach
  // itself succeeded, so a failed cleanup is a non-fatal warning, never a
  // route failure (the daily reconcile converges the stale links later).
  const warnings: string[] = [];
  if (campaign?.brandId) {
    const result = await reconcileBrandInspiration(campaign.brandId);
    if (!result.ok) {
      warnings.push(
        "Inspiration cleanup failed. Stale Same-Campaign Creators may remain until the daily reconcile.",
      );
    }
  } else if (campaign?.masterCampaignId) {
    const result = await reconcileGroupInspiration(campaign.masterCampaignId);
    if (!result.ok) {
      warnings.push(
        "Inspiration cleanup failed. Stale Same-Campaign Creators may remain until the daily reconcile.",
      );
    }
  }

  return NextResponse.json(
    warnings.length > 0 ? { success: true, warnings } : { success: true },
  );
}

export const DELETE = routeHandler("campaigns/[id]/accounts/[accountId] DELETE", deleteHandler);
