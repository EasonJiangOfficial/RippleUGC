/**
 * POST /api/campaigns/[id]/accounts
 * Body: { accountId: string }
 * Assigns an existing connected account to this campaign.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { triggerMatchIfCampaignCrossPlatform } from "@/lib/matching/trigger";
import {
  reconcileBrandInspiration,
  reconcileGroupInspiration,
  syncBrandInspirationForCreator,
  syncGroupInspirationForCreator,
} from "@/lib/brand-inspiration";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
import { campaignPlatformTakenMessage } from "@/lib/accounts/campaign-slot-conflict";
import {
  ADMIN_CONTROLLED_CONNECT_MESSAGE,
  isAdminControlledConnect,
} from "@/lib/connected-account/admin-connect-policy";
import {
  refuseAdminControlledCampaignWrite,
  adminControlledCampaignWriteResponse,
} from "@/lib/connected-account/campaign-bind-guard";

const schema = z.object({
  accountId: z.string().min(1),
});

type Params = { params: Promise<{ id: string }> };

async function postHandler(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id: campaignId } = await params;

  // Verify campaign belongs to user
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId: userId! },
  });
  if (!campaign) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  // ─── BOOSTED campaigns are ADMIN-CONNECTED ────────────────────────────────
  // A boosted campaign runs on the partner's phone farm and an ADMIN chooses
  // which account it posts from, so the creator does not re-point it from here
  // (owner, 2026-08 — lib/connected-account/admin-connect-policy.ts). This is
  // the ONLY behavioural change on this route, and `campaignConnectMode` reads
  // the row already fetched above: no extra query, and on a NORMAL campaign —
  // every campaign in production — the predicate is false and the request
  // proceeds exactly as it always has. 403, not 402/409: no amount of money or
  // retrying changes it.
  //
  // ⚠️ FAILS CLOSED TO NORMAL. `campaign` here is a full row, so `fulfilment`
  // is present when the migration is deployed and `undefined` when it is not —
  // and `undefined` reads as CREATOR_CONNECTED. An undeployed migration
  // therefore leaves this route byte-identical to its pre-feature behaviour
  // rather than locking every creator out of their own campaigns.
  if (isAdminControlledConnect(campaign)) {
    return NextResponse.json(
      {
        error: ADMIN_CONTROLLED_CONNECT_MESSAGE,
        reason: "ADMIN_CONTROLLED",
      },
      { status: 403 },
    );
  }

  const body = await parseJsonBody(req);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { accountId } = parsed.data;

  // Verify account belongs to user
  const account = await prisma.connectedAccount.findFirst({
    where: { id: accountId, userId: userId! },
  });
  if (!account) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }

  // ─── THE OTHER END OF THE MOVE ────────────────────────────────────────────
  // The check above asks about the campaign being attached TO. That is half a
  // check: an account currently bound to a BOOSTED campaign could be moved OFF
  // it onto a NORMAL one and the target-only test waved it through — the same
  // detach the report found on PATCH /api/accounts/[id], reached by a different
  // door. Routed through the shared guard so both doors ask one question.
  //
  // No extra round-trip in the ordinary case: attaching an ORPHAN passes an
  // empty id list and the guard returns without querying at all.
  const originRefusal = await refuseAdminControlledCampaignWrite(
    [account.campaignId],
    account.id,
  );
  if (originRefusal) return adminControlledCampaignWriteResponse(originRefusal);

  // Enforce 1 account per platform per campaign
  const existingSamePlatform = await prisma.connectedAccount.findFirst({
    where: {
      campaignId,
      platform: account.platform,
      disconnectedAt: null,
      id: { not: accountId },
    },
    select: { username: true },
  });
  if (existingSamePlatform) {
    return NextResponse.json(
      {
        error: campaignPlatformTakenMessage(
          account.platform,
          existingSamePlatform.username,
        ),
      },
      { status: 409 }
    );
  }

  const updated = await prisma.connectedAccount.update({
    where: { id: accountId },
    data: { campaignId },
    select: { id: true, platform: true, username: true, campaignId: true },
  });

  // If this campaign now has both an IG and a TikTok account, kick off
  // cross-platform matching so the same video on both platforms groups.
  await triggerMatchIfCampaignCrossPlatform(userId!, campaignId);

  // The account is now campaign-scoped — surface it in campaign-mates'
  // "Same-Campaign Creators" sections right away (both helpers swallow their
  // own errors; awaited because fire-and-forget is dropped on serverless).
  if (campaign.brandId) {
    await syncBrandInspirationForCreator(campaign.brandId, userId!);
  } else if (campaign.masterCampaignId) {
    await syncGroupInspirationForCreator(campaign.masterCampaignId, userId!);
  }

  // Moving the account here from ANOTHER campaign un-scopes it there — drop
  // it from the OLD campaign's peers' sync-managed rows right away, exactly
  // like the detach route does (the sync above is add-only, so this is needed
  // even when both campaigns share a brand). An account that still has posts
  // targeting the old campaign keeps qualifying via PostTarget.
  const warnings: string[] = [];
  const previousCampaignId = account.campaignId;
  if (previousCampaignId && previousCampaignId !== campaignId) {
    const previousCampaign = await prisma.campaign.findUnique({
      where: { id: previousCampaignId },
      select: { brandId: true, masterCampaignId: true },
    });
    // The reconcile helpers swallow their own errors but report ok — the move
    // itself succeeded, so a failed cleanup is a non-fatal warning, never a
    // route failure (the daily reconcile converges the stale links later).
    if (previousCampaign?.brandId) {
      const result = await reconcileBrandInspiration(previousCampaign.brandId);
      if (!result.ok) {
        warnings.push(
          "Inspiration cleanup for the previous UGC deal failed — stale Same-Campaign Creators may remain until the daily reconcile.",
        );
      }
    } else if (previousCampaign?.masterCampaignId) {
      const result = await reconcileGroupInspiration(previousCampaign.masterCampaignId);
      if (!result.ok) {
        warnings.push(
          "Inspiration cleanup for the previous UGC deal group failed — stale Same-Campaign Creators may remain until the daily reconcile.",
        );
      }
    }
  }

  return NextResponse.json(warnings.length > 0 ? { ...updated, warnings } : updated);
}

export const POST = routeHandler("campaigns/[id]/accounts POST", postHandler);
