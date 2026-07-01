/**
 * GET /api/marketplace/thumbnail?postId=<PlatformPost id>
 *
 * PUBLIC self-healing thumbnail for a marketplace creator's published video.
 *
 * The public creator profile (/creators/[slug]) is unauthenticated, so it can't
 * use the session-gated /api/thumbnail — but its video thumbnails are IG/TikTok
 * signed CDN URLs that expire within hours, which left the "Trending now" /
 * "Top performing" tiles as broken-image glyphs. This route heals them the same
 * way (stored → oEmbed recovery → durable mirror → 1×1 pixel), scoped to
 * PUBLICLY-LISTED creators only (role=CREATOR + marketplaceHidden=false — the
 * exact marketplace visibility rule), so it can never heal a private/org-scoped
 * post. A foreign / since-hidden / non-creator id fails closed (404), no leak.
 *
 * Because the heal-serve core mirrors freshly-fetched bytes to durable storage
 * and repoints PlatformPost.mediaUrl, a given thumbnail self-heals ONCE and
 * then serves from media.rippleugc.com forever.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { serveHealingThumbnail } from "@/lib/inspiration/heal-thumbnail";

export async function GET(req: NextRequest) {
  // IP rate-limit (no session on a public route). Generous — a profile page can
  // fan out to a couple dozen tiles; browser caching keeps repeats cheap.
  const rl = await checkRateLimit(`mkt-thumb:${getClientIp(req)}`, {
    maxRequests: 300,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const postId = req.nextUrl.searchParams.get("postId");
  if (!postId) {
    return NextResponse.json({ error: "Missing postId" }, { status: 400 });
  }

  // Scope to a MARKETPLACE-VISIBLE creator's post (public by design). Mirrors
  // the directory visibility rule; a hidden / non-creator owner fails closed.
  const row = await prisma.platformPost.findFirst({
    where: {
      id: postId,
      connectedAccount: {
        user: { role: "CREATOR", marketplaceHidden: false },
      },
    },
    select: { mediaUrl: true, permalinkUrl: true, platform: true },
  });
  if (!row) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return serveHealingThumbnail(postId, "PLATFORM_POST", {
    thumbnailUrl: row.mediaUrl,
    postUrl: row.permalinkUrl,
    platform: row.platform,
  });
}
