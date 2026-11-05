/**
 * PATCH  /api/accounts/[id] — update account (e.g. assign to campaign)
 * DELETE /api/accounts/[id] — disconnect a social account
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { campaignPlatformTakenMessage } from "@/lib/accounts/campaign-slot-conflict";
import {
  isPublicHandleAccount,
  sameRailAsWhere,
} from "@/lib/connected-account/rails";
import {
  disconnectPublicHandleAccount,
  refusesTrackingOnlyOnBrandDeal,
  TRACKING_ONLY_BRAND_DEAL_MESSAGE,
} from "@/lib/connected-account/public-handle";
import { prisma } from "@/lib/prisma";
import { kickFirstSyncOnAttach } from "@/lib/sync/first-sync-on-attach";
import type { Platform } from "@prisma/client";
import { z } from "zod";
import { removeCreatorFromBrandInspiration } from "@/lib/brand-inspiration";
import { triggerMatchIfCampaignCrossPlatform } from "@/lib/matching/trigger";
import {
  recomputeScheduledPostStatusAfterRecovery,
  emitRecomputedPostStatus,
  type RecomputeOutcome,
} from "@/lib/posts/recompute-status";
import {
  refuseAdminControlledCampaignWrite,
  adminControlledCampaignWriteResponse,
} from "@/lib/connected-account/campaign-bind-guard";

const patchSchema = z.object({
  /**
   * `null` DETACHES. `""` IS A 400, NOT A DETACH.
   *
   * This was `z.string().optional()`, so `{"campaignId":""}` parsed clean, fell
   * past the `if (campaignId)` ownership branch as though no campaign had been
   * supplied, and then `campaignId || null` wrote NULL — a self-serve detach of
   * an account an admin had bound to a BOOSTED campaign, with no ownership
   * check and no connect-mode check on the way through. An empty string is a
   * malformed campaign id, not the absence of one, and a money invariant must
   * never be reachable through a hole in a validator.
   *
   * `.nullable()` is the other half: the accounts page sends an explicit
   * `null` to detach (components/accounts/AccountsContent.tsx sends
   * `campaignId || null`), which the old schema REJECTED with a 400. So the
   * documented way to detach was broken and the undocumented one worked.
   */
  campaignId: z.string().min(1).nullable().optional(),
  // Manual @handle override — needed for TikTok-via-PFM because PFM's
  // SocialAccountDto exposes `username` as TikTok's *display_name*, not the
  // @handle (TikTok's `username` field requires the `user.info.profile`
  // scope which PFM doesn't request).
  username: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9._]+$/, "Use letters, numbers, dots, and underscores")
    .optional(),
});

type Params = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;
  const body = await req.json();
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const { campaignId, username } = parsed.data;

  const account = await prisma.connectedAccount.findFirst({
    where: { id, userId: userId! },
  });
  if (!account) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // ─── THE BOOSTED INVARIANT — BOTH ENDS OF THE MOVE ────────────────────────
  // A boosted campaign's posting account is bound by an ADMIN and is not the
  // creator's to re-point (lib/connected-account/admin-connect-policy.ts).
  // Checked here through the ONE shared guard every write path routes through,
  // and given BOTH campaign ids because the reported damage was a DETACH —
  // which has no target campaign at all, so a target-only check sees nothing.
  if (campaignId !== undefined) {
    // `account` is the row being moved. A creator's own OAuth account is
    // theirs to re-point even on a boosted deal (2026-08-29); a token-less
    // partner handle is still admin-only.
    const refusal = await refuseAdminControlledCampaignWrite(
      [account.campaignId, campaignId],
      account.id,
    );
    if (refusal) return adminControlledCampaignWriteResponse(refusal);
  }

  // Verify the campaign belongs to this user (if setting one)
  if (campaignId) {
    const campaign = await prisma.campaign.findFirst({
      where: { id: campaignId, userId: userId! },
      include: { brand: { select: { orgType: true } } },
    });
    if (!campaign) {
      return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
    }
    // A username-only account is unverified: never on a brand-sponsored deal
    // (the same refusal the attach route makes).
    if (refusesTrackingOnlyOnBrandDeal(account, campaign)) {
      return NextResponse.json({ error: TRACKING_ONLY_BRAND_DEAL_MESSAGE }, { status: 403 });
    }


    // Creator OAuth accounts may share a platform; partner bindings retain their slot guard.
    if (account.provider === "PARTNER") {
    // Enforce 1 account per platform per campaign PER RAIL — a boosted deal
    // holds the partner's handle AND the creator's own OAuth account for the
    // same platform, in two separate slots (see `sameRailWhere`). A normal deal
    // has no partner handles, so this is the old rule verbatim.
    const existingSamePlatform = await prisma.connectedAccount.findFirst({
      where: {
        campaignId,
        platform: account.platform,
        disconnectedAt: null,
        id: { not: id },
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

  }

  // Manual username override is only meaningful for TikTok-via-PFM (the
  // upstream display_name vs @handle mismatch). Reject elsewhere so we
  // don't accidentally rename an IG account we sync metadata for.
  if (username !== undefined) {
    if (account.platform !== "TIKTOK" || account.provider !== "POST_FOR_ME") {
      return NextResponse.json(
        {
          error:
            "Username override is only supported for TikTok accounts connected via Post for Me",
        },
        { status: 400 },
      );
    }
  }

  const updated = await prisma.connectedAccount.update({
    where: { id },
    data: {
      // `?? null`, not `|| null`: "" can no longer reach here (the schema 400s
      // it), and `??` says what this actually means — an explicit null detaches.
      ...(campaignId !== undefined ? { campaignId: campaignId ?? null } : {}),
      ...(username !== undefined ? { username } : {}),
    },
    select: {
      id: true,
      username: true,
      campaignId: true,
      campaign: { select: { id: true, name: true, color: true } },
    },
  });

  // If the account was just attached to a campaign and that campaign now
  // spans both IG + TikTok, kick off cross-platform matching.
  if (campaignId) {
    // Put on a deal: a never-read account is read now, after the response
    // (owner 2026-11-05; lib/sync/first-sync-on-attach.ts). Before the match
    // trigger, so a throw there cannot skip it.
    kickFirstSyncOnAttach(updated.id, "student-account-edit");
    await triggerMatchIfCampaignCrossPlatform(userId!, campaignId);
  }

  return NextResponse.json(updated);
}

export async function DELETE(
  _req: NextRequest,
  { params }: Params
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const account = await prisma.connectedAccount.findFirst({
    where: { id, userId: userId! },
    select: {
      id: true,
      platform: true,
      username: true,
      provider: true,
      providerAccountId: true,
      campaignId: true,
    },
  });
  if (!account) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // ─── THE BOOSTED INVARIANT ────────────────────────────────────────────────
  // Deleting the account is a detach with extra steps: the row is HARD-deleted
  // below, so an admin-bound boosted campaign silently loses the account it
  // posts from and the admin board keeps reading "Live". Same shared guard as
  // PATCH — a creator who wants this account off a boosted campaign goes
  // through support, which is what the refusal says.
  const refusal = await refuseAdminControlledCampaignWrite(
    [account.campaignId],
    account.id,
  );
  if (refusal) return adminControlledCampaignWriteResponse(refusal);

  // A tracking-only account (added by username) is SOFT-disconnected: its
  // tracked posts and views stay on the row. No cascade, no Post for Me call.
  if (isPublicHandleAccount(account)) {
    const result = await prisma.$transaction((tx) =>
      disconnectPublicHandleAccount(tx, { userId: userId!, accountId: id }),
    );
    if (result.kind === "not-found") {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    if (result.kind === "invalid") {
      return NextResponse.json({ error: result.error }, { status: 403 });
    }
    void stripFromBrandInspiration(userId!, account);
    return NextResponse.json({ success: true, pfmDisconnect: { attempted: false } });
  }

  // Propagate to Post for Me so they release the underlying auth on their
  // side. We AWAIT this (with a tight timeout below) before hard-deleting
  // locally so the user can see in the API response whether PFM cleaned
  // up, and so a stale/missing PFM call doesn't fail silently.
  //
  // Per PFM docs: POST /v1/social-accounts/{id}/disconnect removes auth
  // tokens and marks the row as disconnected — the dashboard row IS
  // intentionally kept so the user can reconnect later. That's PFM's
  // design, not a bug; there's no DELETE endpoint exposed.
  let pfmDisconnect:
    | { attempted: false }
    | { attempted: true; success: true }
    | { attempted: true; success: false; error: string } = { attempted: false };

  // A YOUTUBE_DIRECT row that kept its PFM id was converted in place from Post
  // for Me (lib/connected-account/youtube-direct-connect.ts) and is STILL
  // connected there. Release it too, or the next reconcile pulls the channel
  // back in as a fresh Post for Me row the creator just deleted.
  if (
    (account.provider === "POST_FOR_ME" ||
      account.provider === "YOUTUBE_DIRECT") &&
    account.providerAccountId
  ) {
    try {
      const { disconnectSocialAccount } = await import(
        "@/lib/providers/post-for-me"
      );
      await disconnectSocialAccount(account.providerAccountId);
      pfmDisconnect = { attempted: true, success: true };
      console.log(
        `[accounts/${id}] PFM disconnect succeeded for ${account.providerAccountId}`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pfmDisconnect = { attempted: true, success: false, error: msg };
      console.warn(
        `[accounts/${id}] PFM disconnect failed for ${account.providerAccountId}: ${msg}`,
      );
    }
  }

  // Hard delete: cascade removes PostTarget, PlatformPost, AccountSnapshot,
  // and UnifiedVideoLink (via PlatformPost). After that we clean up any
  // UnifiedVideo / ScheduledPost rows left with zero children.
  const recomputed: RecomputeOutcome[] = [];
  await prisma.$transaction(async (tx) => {
    const links = await tx.unifiedVideoLink.findMany({
      where: { platformPost: { connectedAccountId: id } },
      select: { unifiedVideoId: true },
    });
    const unifiedVideoIds = Array.from(
      new Set(links.map((l) => l.unifiedVideoId)),
    );

    const targets = await tx.postTarget.findMany({
      where: { connectedAccountId: id },
      select: { scheduledPostId: true },
    });
    const scheduledPostIds = Array.from(
      new Set(targets.map((t) => t.scheduledPostId)),
    );

    await tx.connectedAccount.delete({ where: { id } });

    // Dissolve any UnifiedVideo left with fewer than 2 links. A group
    // with 1 link isn't unifying anything across platforms — worse, the
    // surviving post keeps a non-null unifiedVideoLink, which the matcher
    // treats as "already grouped" and skips. Deleting the dead group
    // frees that post to be re-matched when the other side reconnects.
    for (const uvId of unifiedVideoIds) {
      const remaining = await tx.unifiedVideoLink.count({
        where: { unifiedVideoId: uvId },
      });
      if (remaining < 2) {
        await tx.unifiedVideo.delete({ where: { id: uvId } }).catch(() => {});
      }
    }

    // ── The parent post must be re-settled, not just garbage-collected ──
    //
    // `remaining === 0` (delete the shell) used to be the ONLY case handled
    // here. When targets SURVIVED, ScheduledPost.status / creativePhase were
    // left describing the target set as it was BEFORE the cascade — and
    // nothing downstream can ever fix that: the worker's recovery only settles
    // targets FROM PUBLISHING and `retryPublishTarget` only recomputes when a
    // retry publishes a target, but the row either would have acted on has
    // just been deleted. Production 2026-08-02: 156 ScheduledPosts pinned at
    // PARTIALLY_PUBLISHED (creativePhase ERROR) with EVERY surviving target
    // PUBLISHED, unrepairable through the UI (PATCH 409s — PARTIALLY_PUBLISHED
    // is not editable; DELETE 409s on the live-parent guard).
    //
    // Runs on `tx` so the recompute commits atomically with the cascade that
    // caused it; the realtime events are emitted AFTER commit (below) so a
    // rolled-back transaction never announces a status that does not exist.
    //
    // `runOutcomeEffects: false` for two reasons. Mechanically, that helper
    // uses the SHARED prisma client, so calling it from inside this open
    // transaction would read uncommitted rows and could email about a
    // settlement that then rolls back. On the merits, this is a data repair,
    // not a publish: the surviving targets went live long ago, and one account
    // delete can settle many posts at once — a "your post published" email for
    // each would be noise about an action the user just took by hand.
    for (const spId of scheduledPostIds) {
      const remaining = await tx.postTarget.count({
        where: { scheduledPostId: spId },
      });
      if (remaining === 0) {
        await tx.scheduledPost
          .delete({ where: { id: spId } })
          .catch(() => {});
      } else {
        const outcome = await recomputeScheduledPostStatusAfterRecovery(spId, {
          db: tx,
          emitEvent: false,
          runOutcomeEffects: false,
        }).catch(() => null);
        if (outcome) recomputed.push(outcome);
      }
    }
  });

  // Post-commit: announce the statuses the cascade actually settled.
  for (const outcome of recomputed) emitRecomputedPostStatus(outcome);

  void stripFromBrandInspiration(userId!, account);

  return NextResponse.json({ success: true, pfmDisconnect });
}

/**
 * Strip this account from inspiration sources of every brand the creator
 * is a member of. Fire-and-forget.
 */
async function stripFromBrandInspiration(
  userId: string,
  account: { platform: Platform; username: string },
): Promise<void> {
  try {
    const memberships = await prisma.brandMembership.findMany({
      where: { creatorId: userId },
      select: { brandId: true },
    });
    await Promise.all(
      memberships.map((m) =>
        removeCreatorFromBrandInspiration(m.brandId, userId, {
          platform: account.platform,
          username: account.username,
        }),
      ),
    );
  } catch (err) {
    console.error(
      "[accounts/disconnect] Brand inspiration cleanup failed:",
      err,
    );
  }
}
