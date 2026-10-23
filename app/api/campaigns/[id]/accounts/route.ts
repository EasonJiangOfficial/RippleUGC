/**
 * POST /api/campaigns/[id]/accounts
 * Body: { accountId: string }
 * Assigns an existing connected account to this campaign.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { campaignPlatformTakenMessage } from "@/lib/accounts/campaign-slot-conflict";
import { sameRailAsWhere } from "@/lib/connected-account/rails";
import { prisma } from "@/lib/prisma";
import { triggerMatchIfCampaignCrossPlatform } from "@/lib/matching/trigger";
import {
  reconcileBrandInspiration,
  reconcileGroupInspiration,
  syncBrandInspirationForCreator,
  syncGroupInspirationForCreator,
} from "@/lib/brand-inspiration";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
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

  const impersonating = await guardAdminImpersonation();
  if (impersonating) return impersonating;

  const { id: campaignId } = await params;

  // Verify campaign belongs to user
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId: userId! },
  });
  if (!campaign) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  // ⛳ THE BOOSTED REFUSAL MOVED DOWN, AND NARROWED (owner 2026-08-29).
  //
  // This route used to refuse EVERY attach onto an admin-controlled (boosted)
  // campaign, right here, before the body was even parsed. That was correct
  // while a boosted deal had exactly ONE account set — the partner's. The owner
  // asked for two (*"there would be 2 sets of accounts for a ugc deal"*), and
  // the second set is the creator's OWN OAuth accounts, which they must
  // therefore be able to attach to a boosted deal.
  //
  // So the question is no longer "is this campaign boosted" but "is this
  // ACCOUNT the partner's", and that cannot be asked until the account is
  // known. It is now asked ONCE, below, through the shared guard
  // (`refuseAdminControlledCampaignWrite`) with BOTH ends of the move — which
  // is strictly more coverage than the pair of checks it replaces, because the
  // old target-only 403 and the old origin-only guard call were two different
  // questions asked in two different places.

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

  // ─── BOTH ENDS OF THE MOVE, ONE QUESTION ──────────────────────────────────
  // A target-only check is half a check: an account currently bound to a
  // BOOSTED campaign could be moved OFF it onto a NORMAL one and a target-only
  // test waves it through — the same detach the report found on PATCH
  // /api/accounts/[id], reached by a different door. Both ids go in.
  //
  // The guard reads the account's rail itself: a token-less PARTNER handle on
  // an admin-controlled campaign is still refused at EITHER end, while the
  // creator's own OAuth account is theirs to point wherever they like.
  //
  // No extra round-trip in the ordinary case: attaching an ORPHAN to a normal
  // campaign passes ids the guard finds nothing admin-controlled in, and it
  // never reads the account at all.
  const refusal = await refuseAdminControlledCampaignWrite(
    [account.campaignId, campaignId],
    account.id,
  );
  if (refusal) return adminControlledCampaignWriteResponse(refusal);


  // Creator OAuth accounts may share a platform; partner bindings retain their slot guard.
  if (account.provider === "PARTNER") {
  // Enforce 1 account per platform per campaign PER RAIL. On a boosted deal the
  // partner's handle and the creator's own OAuth account for the SAME platform
  // are two different slots — that is what lets the deal post both ways. See
  // `sameRailWhere`. On a normal deal there are no partner handles, so this
  // reads exactly as the old one-per-platform rule.
  const existingSamePlatform = await prisma.connectedAccount.findFirst({
    where: {
      campaignId,
      platform: account.platform,
      disconnectedAt: null,
      id: { not: accountId },
      ...sameRailAsWhere(account),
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
