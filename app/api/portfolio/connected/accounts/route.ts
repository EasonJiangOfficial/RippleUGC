/**
 * GET /api/portfolio/connected/accounts
 *
 * Session-authed. Lists the signed-in creator's connected Instagram + TikTok
 * accounts (ONLY those platforms — the portfolio live-examples feature covers
 * IG/TikTok per the product ask) so the portfolio form's Example-UGC step can
 * offer "use my connected accounts".
 *
 * 401 when signed out — the form turns that into a "sign in to Ripple"
 * prompt; the manual upload path stays fully usable without an account.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { countSyncedPosts } from "@/lib/connected-account/synced-post-counts";

export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;

  try {
    const accounts = await prisma.connectedAccount.findMany({
      where: {
        userId: userId!,
        disconnectedAt: null,
        platform: { in: ["INSTAGRAM", "TIKTOK"] },
      },
      select: {
        id: true,
        platform: true,
        username: true,
        displayName: true,
        profilePictureUrl: true,
        followersCount: true,
        campaign: {
          select: {
            name: true,
            brand: { select: { brandName: true } },
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });
    const postCounts = await countSyncedPosts(accounts.map((a) => a.id));

    return NextResponse.json({
      accounts: accounts.map((a) => ({
        id: a.id,
        platform: a.platform,
        username: a.username,
        displayName: a.displayName,
        profilePictureUrl: a.profilePictureUrl,
        followersCount: a.followersCount,
        postCount: postCounts.get(a.id) ?? 0,
        brandName: a.campaign?.brand?.brandName ?? null,
        campaignName: a.campaign?.name ?? null,
      })),
    });
  } catch (err) {
    console.error("[portfolio/connected/accounts] failed:", err);
    return NextResponse.json(
      { error: "Could not load your connected accounts." },
      { status: 500 },
    );
  }
}
