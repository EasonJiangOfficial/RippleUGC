/**
 * GET /api/sapient/my-videos — the caller's recently-posted videos, for the
 * "pick one of your posts" input on the Video Feedback page. MAX/ADMIN-gated.
 *
 * NOTE: IG mediaUrls can be thumbnails / expire; the most reliable scan inputs
 * are Upload + a direct/Drive link. We surface posts as a convenience and let
 * a failed scan report back honestly.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSapientAccess } from "@/lib/sapient/access";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";

export async function GET() {
  const access = await requireSapientAccess();
  if (access.error) return access.error;

  const posts = await prisma.platformPost.findMany({
    where: {
      connectedAccount: { userId: access.userId },
      mediaUrl: { not: null },
    },
    orderBy: { postedAt: "desc" },
    take: 80,
    select: {
      id: true,
      platform: true,
      caption: true,
      mediaUrl: true,
      permalinkUrl: true,
      viewCount: true,
      postedAt: true,
      // Same video cross-posted to IG + TikTok shares a UnifiedVideo — group
      // those into ONE picker card instead of showing duplicates per platform.
      unifiedVideoLink: { select: { unifiedVideoId: true } },
    },
  });

  // Group by unified-video id (the cross-platform identity); ungrouped posts
  // stand alone. Map insertion order preserves the postedAt-desc recency
  // (first occurrence of a group = its most recent post).
  const groups = new Map<string, typeof posts>();
  for (const p of posts) {
    const key = p.unifiedVideoLink?.unifiedVideoId ?? `solo:${p.id}`;
    const bucket = groups.get(key);
    if (bucket) bucket.push(p);
    else groups.set(key, [p]);
  }

  const videos = [...groups.values()].map((rows) => {
    // Representative = the highest-viewed platform row (best thumbnail + the
    // most reliable scan URL); views = max across the group (matches the
    // earnings "max views across platforms" convention).
    const rep = rows.reduce((a, b) => (b.viewCount > a.viewCount ? b : a));
    const platforms = [...new Set(rows.map((r) => r.platform))];
    const viewCount = Math.max(...rows.map((r) => r.viewCount));
    return {
      id: rep.id,
      platforms,
      caption: rep.caption?.slice(0, 120) ?? null,
      // Display thumbnail routes through the self-heal /api/thumbnail proxy —
      // rep.mediaUrl is an ephemeral IG/TikTok CDN URL that expires in hours.
      // (videoUrl below still uses the raw mediaUrl — that's the scan input,
      // not a rendered thumbnail.)
      thumbnailUrl: selfHealingThumbUrl(rep.id, "PLATFORM_POST", rep.mediaUrl),
      // Prefer the canonical permalink; fall back to the media URL.
      videoUrl: rep.permalinkUrl ?? rep.mediaUrl,
      viewCount,
      postedAt: rep.postedAt,
    };
  });

  return NextResponse.json({ videos });
}
