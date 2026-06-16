/**
 * GET /api/brand/posts/[id]/thumbnail — BRAND-lens self-healing thumbnail
 * for one PlatformPost (B4). `id` is the PlatformPost ROW id.
 *
 * Serves the brand surfaces that render post thumbnails (dashboard Top
 * Videos rows, the creator-detail matching panel cards): the client <img>
 * swaps to this route once its direct CDN URL errors; the route re-fetches
 * a fresh thumbnail when the stored one expired, persists it, and returns
 * the bytes — see lib/platform-posts/thumbnail-heal.ts for the heal design
 * (in-flight dedupe + failure negative-cache included).
 *
 * AUTH — the SAME access rules as the surfaces it serves:
 *  - requireBrandSession (brand owner or team manager);
 *  - guardBrandMatchingCreator: COMMUNITY orgs rejected (403), the post's
 *    creator must be a current BrandMembership member (404 — no existence
 *    leak on foreign ids);
 *  - MEMBER VISIBILITY: the post's account must be on THIS brand's campaign
 *    OR a personal/no-campaign account (the matching panel shows those as
 *    display-only). A post on ANOTHER brand's campaign 404s — the #244
 *    cross-brand privacy line.
 *
 * This is intentionally LOOSER than guardBrandPost (mutations are campaign-
 * only) and exactly as loose as the matching-panel READ scope — a brand can
 * heal any thumbnail it can already see, nothing more.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { guardBrandMatchingCreator } from "@/app/api/brand/creators/[id]/matching/_guard";
import { servePlatformPostThumbnail } from "@/lib/platform-posts/thumbnail-heal";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  // 120/min per brand seat: this route only loads as the onError fallback
  // for already-broken thumbnails, so normal pages stay far below the cap
  // while a scripted hammer still gets cut off.
  const rl = await checkRateLimit(`pp-thumbnail:brand:${brandId}`, {
    maxRequests: 120,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const { id } = await params;
  const post = await prisma.platformPost.findUnique({
    where: { id },
    select: {
      id: true,
      platform: true,
      platformPostId: true,
      mediaUrl: true,
      permalinkUrl: true,
      connectedAccount: {
        select: {
          userId: true,
          username: true,
          provider: true,
          accessToken: true,
          campaignId: true,
          campaign: { select: { brandId: true } },
        },
      },
    },
  });
  if (!post) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  // Creator must be a member of THIS brand (404 on foreign creators — no
  // existence leak); COMMUNITY orgs are rejected (403). Same guard the
  // matching family uses, so the visibility rules can't drift apart.
  const guard = await guardBrandMatchingCreator(
    brandId!,
    post.connectedAccount.userId,
  );
  if (!guard.ok) {
    return NextResponse.json({ error: guard.message }, { status: guard.status });
  }

  // Member visibility: this brand's campaigns, a personal campaign
  // (brandId null), or no campaign. An account on ANOTHER brand's campaign
  // never matches any clause — fail closed with the same 404.
  const account = post.connectedAccount;
  const visible =
    account.campaign?.brandId === guard.brandId ||
    account.campaignId === null ||
    account.campaign?.brandId === null;
  if (!visible) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  return servePlatformPostThumbnail({
    id: post.id,
    platform: post.platform,
    platformPostId: post.platformPostId,
    mediaUrl: post.mediaUrl,
    permalinkUrl: post.permalinkUrl,
    account: {
      username: account.username,
      provider: account.provider,
      accessToken: account.accessToken,
    },
  });
}
