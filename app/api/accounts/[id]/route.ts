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
  });
  if (!account) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // For POST_FOR_ME accounts, propagate the disconnect to Post for Me so
  // they release the IG/TikTok auth on their side too. Fire-and-forget —
  // if the provider call fails we still soft-delete locally so the user
  // isn't blocked.
  if (account.provider === "POST_FOR_ME" && account.providerAccountId) {
    void (async () => {
      try {
        const { disconnectSocialAccount } = await import(
          "@/lib/providers/post-for-me"
        );
        await disconnectSocialAccount(account.providerAccountId!);
      } catch (err) {
        console.warn(
          `[accounts/${id}] Post for Me disconnect failed:`,
          err instanceof Error ? err.message : err,
        );
      }
    })();
  }

  // Soft-delete: preserve PostTargets, PlatformPosts, and historical data.
  // Clear tokens so they can't be used, but keep the row for reconnect.
  await prisma.connectedAccount.update({
    where: { id },
    data: {
      disconnectedAt: new Date(),
      accessToken: "",
      refreshToken: null,
      tokenExpiresAt: null,
      browserCookies: null,
      cookieLinkedAt: null,
      cookieExpiresAt: null,
      autoWarmup: false,
    },
  });

  // Cancel any SCHEDULED PostTargets for this account
  await prisma.postTarget.updateMany({
    where: {
      connectedAccountId: id,
      status: { in: ["SCHEDULED", "PENDING_APPROVAL"] },
    },
    data: { status: "CANCELLED" },
  });

  // Strip this account from inspiration sources of every brand the creator
  // is a member of. Scoped to platform+username so other accounts under the
  // same creator are preserved. Fire-and-forget: never block disconnect on
  // inspiration cleanup failures.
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

  return NextResponse.json({ success: true });
}
