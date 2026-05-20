/**
 * PATCH  /api/accounts/[id] — update account (e.g. assign to campaign)
 * DELETE /api/accounts/[id] — disconnect a social account
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { removeCreatorFromBrandInspiration } from "@/lib/brand-inspiration";

const patchSchema = z.object({
  campaignId: z.string().optional(),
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
  const { campaignId } = parsed.data;

  const account = await prisma.connectedAccount.findFirst({
    where: { id, userId: userId! },
  });
  if (!account) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Verify the campaign belongs to this user (if setting one)
  if (campaignId) {
    const campaign = await prisma.campaign.findFirst({
      where: { id: campaignId, userId: userId! },
    });
    if (!campaign) {
      return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
    }

    // Enforce 1 account per platform per campaign
    const existingSamePlatform = await prisma.connectedAccount.findFirst({
      where: {
        campaignId,
        platform: account.platform,
        disconnectedAt: null,
        id: { not: id },
      },
      select: { username: true },
    });
    if (existingSamePlatform) {
      return NextResponse.json(
        { error: `This campaign already has a ${account.platform.toLowerCase()} account (@${existingSamePlatform.username}). Remove it first.` },
        { status: 409 }
      );
    }
  }

  const updated = await prisma.connectedAccount.update({
    where: { id },
    data: { campaignId: campaignId || null },
    select: {
      id: true,
      campaignId: true,
      campaign: { select: { id: true, name: true, color: true } },
    },
  });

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
    },
  });
  if (!account) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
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

  if (account.provider === "POST_FOR_ME" && account.providerAccountId) {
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

    for (const uvId of unifiedVideoIds) {
      const remaining = await tx.unifiedVideoLink.count({
        where: { unifiedVideoId: uvId },
      });
      if (remaining === 0) {
        await tx.unifiedVideo.delete({ where: { id: uvId } }).catch(() => {});
      }
    }

    for (const spId of scheduledPostIds) {
      const remaining = await tx.postTarget.count({
        where: { scheduledPostId: spId },
      });
      if (remaining === 0) {
        await tx.scheduledPost
          .delete({ where: { id: spId } })
          .catch(() => {});
      }
    }
  });

  // Strip this account from inspiration sources of every brand the creator
  // is a member of. Fire-and-forget.
  (async () => {
    try {
      const memberships = await prisma.brandMembership.findMany({
        where: { creatorId: userId! },
        select: { brandId: true },
      });
      await Promise.all(
        memberships.map((m) =>
          removeCreatorFromBrandInspiration(m.brandId, userId!, {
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
  })();

  return NextResponse.json({ success: true, pfmDisconnect });
}
