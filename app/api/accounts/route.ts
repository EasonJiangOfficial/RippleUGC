/**
 * GET /api/accounts — list all connected social accounts for the user
 * Optional query param: ?campaignId=xxx to filter by campaign
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { addHours, differenceInDays, isBefore } from "date-fns";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const campaignId = searchParams.get("campaignId");

  const accounts = await prisma.connectedAccount.findMany({
    where: {
      userId: userId!,
      disconnectedAt: null,
      ...(campaignId ? { campaignId } : {}),
    },
    select: {
      id: true,
      platform: true,
      username: true,
      platformUserId: true,
      // provider is needed so we can skip the tokenExpired computation
      // for POST_FOR_ME accounts (PFM auto-refreshes underlying tokens,
      // so OUR tokenExpiresAt is meaningless for those rows).
      provider: true,
      tokenExpiresAt: true,
      cookieLinkedAt: true,
      cookieExpiresAt: true,
      autoWarmup: true,
      // proxyUrl is encrypted; we only surface a boolean to the client.
      proxyUrl: true,
      createdAt: true,
      campaignId: true,
      // brandId + brand.orgType let the client apply the brand-only auto-warmup
      // gate (a campaign is brand-sponsored ⇔ brandId != null AND the brand
      // isn't a COMMUNITY org).
      campaign: {
        select: {
          id: true,
          name: true,
          color: true,
          brandId: true,
          brand: { select: { orgType: true } },
        },
      },
      // Instagram Business profile data (refreshed periodically)
      displayName: true,
      profilePictureUrl: true,
      followersCount: true,
      followsCount: true,
      mediaCount: true,
      biography: true,
      website: true,
      profileSyncedAt: true,
      // Facebook Page link metadata
      fbPageName: true,
      // POST_FOR_ME accounts don't get mediaCount from upstream — fall
      // back to counting synced PlatformPost rows. Single aggregated
      // query, no N+1.
      _count: { select: { platformPosts: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  return NextResponse.json(
    accounts.map((a) => {
      // Strip the encrypted proxyUrl before sending to client — only expose
      // a boolean so UI can show "configured / not configured".
      const { proxyUrl, profileSyncedAt, _count, ...rest } = a;
      return {
        ...rest,
        // Fall back to synced PlatformPost count when upstream mediaCount
        // is absent (POST_FOR_ME accounts).
        mediaCount: a.mediaCount ?? _count.platformPosts,
        // POST_FOR_ME accounts: PFM handles refresh transparently — our
        // tokenExpiresAt is null and meaningless. Always report not-expired.
        // Direct accounts: TikTok access tokens expire every 24h, so we
        // give a 24h grace window past expiry (one refresh cycle).
        tokenExpired:
          a.provider === "POST_FOR_ME"
            ? false
            : a.tokenExpiresAt
              ? a.platform.toUpperCase() === "TIKTOK"
                ? isBefore(addHours(a.tokenExpiresAt, 24), new Date())
                : isBefore(a.tokenExpiresAt, new Date())
              : false,
        tokenExpiresInDays:
          a.provider === "POST_FOR_ME"
            ? null
            : a.tokenExpiresAt
              ? differenceInDays(a.tokenExpiresAt, new Date())
              : null,
        cookieLinked: !!a.cookieLinkedAt,
        cookieExpired: a.cookieExpiresAt
          ? isBefore(a.cookieExpiresAt, new Date())
          : false,
        cookieExpiresInDays: a.cookieExpiresAt
          ? differenceInDays(a.cookieExpiresAt, new Date())
          : null,
        hasProxy: !!proxyUrl,
        profileSyncedAt: profileSyncedAt ? profileSyncedAt.toISOString() : null,
      };
    })
  );
}
