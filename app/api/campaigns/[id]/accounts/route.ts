/**
 * POST /api/campaigns/[id]/accounts
 * Body: { accountId: string, replace?: true }
 * Assigns an existing connected account to this campaign.
 *
 * `replace: true` is the SWITCH (the deal page's Facebook Page picker, owner
 * 2026-10-22: "there should be a selector of which one for each ugc deal"):
 * the Page takes the deal's Facebook slot and the Page holding it is unbound —
 * still connected, just unassigned. Facebook only (400 otherwise). Without it,
 * a taken slot is 409.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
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
  refuseAdminControlledCampaignWrite,
  adminControlledCampaignWriteResponse,
} from "@/lib/connected-account/campaign-bind-guard";
import {
  PARTNER_PROVIDER,
  PUBLIC_HANDLE_PROVIDER,
  sameRailAsWhere,
} from "@/lib/connected-account/rails";
import { isBrandSponsoredReplica } from "@/lib/campaigns/deal-write";
import {
  countPendingDealTargets,
  decideCampaignAttach,
} from "@/lib/providers/pfm-reconcile";
import { assertNotImpersonatingMutation } from "@/lib/community/mutation-guard";
import { isRetryableTxConflict } from "@/lib/db/tx-conflict";

const schema = z.object({
  accountId: z.string().min(1),
  replace: z.literal(true).optional(),
});

type SwitchOutcome =
  | {
      kind: "noop" | "switched";
      account: { id: string; platform: string; username: string; campaignId: string | null };
      detachedId: string | null;
    }
  | { kind: "refused"; body: Record<string, unknown> };

/**
 * The switch, in ONE transaction: decide through THE attach safety line
 * (`decideCampaignAttach` — a Page live on another deal is never moved),
 * refuse while the current holder has pending posts here, unbind the holder,
 * repoint the deal's Drive folder, bind the pick. Re-asking for the Page
 * already on the deal is a no-op.
 *
 * READ COMMITTED + ROW LOCKS, NOT SERIALIZABLE. Serializable only conflicts
 * with other serializable transactions, and the composer, the scheduler and
 * the Drive worker insert post targets at Read Committed — so a post scheduled
 * on the holder mid-switch slipped past the pending count (measured on real
 * Postgres). Every Page in play is locked FOR UPDATE first, in id order. A
 * target insert's foreign-key check takes KEY SHARE on its account row, which
 * FOR UPDATE waits for and blocks: an in-flight insert commits before the count
 * runs (and each statement here reads fresh), a later one waits for the switch.
 * The locks also serialize two switches, so the later pick simply wins.
 * ponytail: a FAILED target re-queued to SCHEDULED by an UPDATE takes no account
 * lock and is not covered; lock in that path too if it ever races a switch.
 */
async function switchAccountSlot(
  userId: string,
  campaignId: string,
  accountId: string,
): Promise<SwitchOutcome> {
  try {
    return await prisma.$transaction(
      async (tx): Promise<SwitchOutcome> => {
        await tx.$queryRaw`
          SELECT id FROM "ConnectedAccount"
          WHERE platform = 'FACEBOOK' AND ("userId" = ${userId} OR "campaignId" = ${campaignId})
          ORDER BY id
          FOR UPDATE`;
        const acc = await tx.connectedAccount.findFirst({
          where: { id: accountId, userId },
          select: {
            id: true,
            platform: true,
            username: true,
            provider: true,
            accessToken: true,
            campaignId: true,
            disconnectedAt: true,
          },
        });
        if (!acc || acc.disconnectedAt) {
          return { kind: "refused", body: { error: "Reconnect this account first" } };
        }
        const view = (campaign: string | null) => ({
          id: acc.id,
          platform: acc.platform,
          username: acc.username,
          campaignId: campaign,
        });
        const decision = decideCampaignAttach(acc, campaignId);
        if (decision.action === "noop") {
          return { kind: "noop", account: view(campaignId), detachedId: null };
        }
        if (decision.action === "bound_elsewhere") {
          const other = await tx.campaign.findFirst({
            where: { id: decision.currentCampaignId, userId },
            select: { name: true },
          });
          const name = other?.name ?? null;
          return {
            kind: "refused",
            body: {
              error: `This Page is on ${name ?? "another UGC deal"}`,
              code: "bound_elsewhere",
              campaignName: name,
            },
          };
        }

        const holder = await tx.connectedAccount.findFirst({
          where: {
            campaignId,
            platform: acc.platform,
            disconnectedAt: null,
            id: { not: acc.id },
            ...sameRailAsWhere(acc),
          },
          select: { id: true },
        });
        if (holder) {
          // A switch never re-routes posts that have not gone out, so it is
          // refused while any wait on the Page being unbound.
          const pendingCount = await countPendingDealTargets(tx, holder.id, campaignId);
          if (pendingCount > 0) {
            return {
              kind: "refused",
              body: {
                error:
                  pendingCount === 1
                    ? "1 scheduled post uses this Page"
                    : `${pendingCount} scheduled posts use this Page`,
                code: "pending_posts",
                pendingCount,
              },
            };
          }
          // The holder is being DETACHED — the other end of the move.
          const refusal = await refuseAdminControlledCampaignWrite(
            [campaignId],
            holder.id,
          );
          if (refusal) {
            return {
              kind: "refused",
              body: { error: refusal.message, reason: "ADMIN_CONTROLLED" },
            };
          }
          await tx.connectedAccount.update({
            where: { id: holder.id },
            data: { campaignId: null },
          });
          // The deal's Drive folder posts to the deal's Page, not the old one:
          // the worker resolves `postToAccountIds` with no deal filter, so a
          // stale id kept auto-posting this deal to the unbound Page.
          await tx.$executeRaw`
            UPDATE "DriveWatchFolder"
            SET "postToAccountIds" = CASE
                  WHEN ${acc.id} = ANY("postToAccountIds")
                    THEN array_remove("postToAccountIds", ${holder.id})
                  ELSE array_replace("postToAccountIds", ${holder.id}, ${acc.id})
                END,
                "updatedAt" = now()
            WHERE "campaignId" = ${campaignId}
              AND "userId" = ${userId}
              AND ${holder.id} = ANY("postToAccountIds")`;
        }
        await tx.connectedAccount.update({
          where: { id: acc.id },
          data: { campaignId },
        });
        return { kind: "switched", account: view(campaignId), detachedId: holder?.id ?? null };
      },
    );
  } catch (err) {
    if (isRetryableTxConflict(err)) {
      return { kind: "refused", body: { error: "Try again", code: "conflict" } };
    }
    throw err;
  }
}

type Params = { params: Promise<{ id: string }> };

async function postHandler(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Read-only View-as. middleware.ts walls every non-GET already; asked here
  // too so this write's refusal does not depend on a file far away.
  const viewAs = assertNotImpersonatingMutation(req);
  if (viewAs) return viewAs;

  const impersonating = await guardAdminImpersonation();
  if (impersonating) return impersonating;

  const { id: campaignId } = await params;

  // Verify campaign belongs to user
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId: userId! },
    include: { brand: { select: { orgType: true } } },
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

  const { accountId, replace } = parsed.data;

  // Verify account belongs to user
  const account = await prisma.connectedAccount.findFirst({
    where: { id: accountId, userId: userId! },
  });
  if (!account) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }

  // A username is tracking-only and UNVERIFIED (a coach can add any handle for
  // a student). It must never be bound to a brand-sponsored deal: the refresh
  // engine would import that account's posts under the deal with a pay
  // snapshot, paying for views the student has not proven they own. Fail
  // closed (isBrandSponsoredReplica) when the brand's orgType did not load.
  if (account.provider === PUBLIC_HANDLE_PROVIDER && isBrandSponsoredReplica(campaign)) {
    return NextResponse.json(
      {
        error:
          "A username-only account can't be attached to a brand-sponsored UGC deal. Connect the account with login first.",
      },
      { status: 403 },
    );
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

  let updated: { id: string; platform: string; username: string; campaignId: string | null };
  let detachedId: string | null = null;
  if (replace && account.platform !== "FACEBOOK") {
    return NextResponse.json(
      { error: "Only a Facebook Page can be switched" },
      { status: 400 },
    );
  }
  if (replace) {
    const outcome = await switchAccountSlot(userId!, campaignId, accountId);
    if (outcome.kind === "refused") {
      return NextResponse.json(outcome.body, { status: 409 });
    }
    // Idempotent: the Page is already this deal's — nothing moved, no side effects.
    if (outcome.kind === "noop") return NextResponse.json(outcome.account);
    updated = outcome.account;
    detachedId = outcome.detachedId;
  } else {
    // Creator accounts may share a platform; Facebook Pages retain explicit
    // switching. A tracking-only handle (PUBLIC_HANDLE, added by username)
    // binds like a login account: no slot check, so a deal can hold it beside
    // the student's own login accounts on the same platform.
    if (account.provider === PARTNER_PROVIDER || account.platform === "FACEBOOK") {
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

    updated = await prisma.connectedAccount.update({
      where: { id: accountId },
      data: { campaignId },
      select: { id: true, platform: true, username: true, campaignId: true },
    });
  }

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
  // A switch also UNBOUND the Page that held this slot — drop it from this
  // deal's peers' rows the way the detach route does.
  if (detachedId) {
    const result = campaign.brandId
      ? await reconcileBrandInspiration(campaign.brandId)
      : campaign.masterCampaignId
        ? await reconcileGroupInspiration(campaign.masterCampaignId)
        : { ok: true };
    if (!result.ok) {
      warnings.push(
        "Inspiration cleanup failed. Stale Same-Campaign Creators may remain until the daily reconcile.",
      );
    }
  }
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
