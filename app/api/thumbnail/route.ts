/**
 * GET /api/thumbnail?id=<row id>
 *   &type=<TREND_VIDEO|PUBLIC_CREATOR_VIDEO|TRENDING_FORMAT_EXAMPLE|PLATFORM_POST>
 *
 * Self-healing proxy for inspiration video thumbnails. Instagram/TikTok CDN
 * URLs are SIGNED and EXPIRE within hours. This route resolves the row (with
 * session + org-scoped visibility) and hands it to the shared heal-serve core
 * (`serveHealingThumbnail`), which fetches the stored URL, recovers a fresh one
 * via the platform's FREE oEmbed endpoint when it expired, and mirrors the
 * bytes to durable storage — so a once-expiring CDN URL never blanks again.
 *
 * `type` selects the source model. It is OPTIONAL and defaults to
 * PUBLIC_CREATOR_VIDEO for backwards compatibility with existing callers that
 * only pass `id` (e.g. components/campaigns/InspirationCard.tsx).
 *
 * Returns image bytes, or a transparent 1×1 pixel when every recovery strategy
 * fails (so the UI shows an empty frame rather than a broken-image glyph).
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  serveHealingThumbnail,
  type HealableThumbnailRow,
  type ThumbnailSource,
} from "@/lib/inspiration/heal-thumbnail";
import {
  servePlatformPostThumbnail,
  type HealablePost,
} from "@/lib/platform-posts/thumbnail-heal";

/**
 * A heal is a chain of network hops — fetch the stored URL, fall back to the
 * platform's oEmbed endpoint, re-download the recovered image, then mirror the
 * bytes to S3 — and the worst case measured in production is ~33s. With NO
 * `maxDuration` the route inherits the account default, which is shorter than
 * that, so the slowest heals were being guillotined mid-flight: AFTER the
 * upstream recovery call had been made and billed, but BEFORE the S3 mirror
 * persisted. The row stayed unmirrored, so the next view paid the same cost
 * again and the tile never stopped blanking.
 *
 * 60s gives that ~33s worst case a ~2x margin without letting a wedged upstream
 * pin a function for minutes while the user stares at an empty tile — an image
 * request should fail fast enough for the card to fall back to its
 * "Preview unavailable" state. Matches app/api/sapient/scans; the 300s used by
 * app/api/brand/refresh and app/api/community/refresh is for batch refresh jobs,
 * not a single user-facing image.
 *
 * Expect the real p99 to drop well under this: already-durable rows no longer
 * reach this route at all (they are served straight from the CDN by
 * `selfHealingThumbUrl`), so what is left here is genuinely the healing minority.
 */
export const maxDuration = 60;

function parseSource(raw: string | null): ThumbnailSource {
  if (raw === "TREND_VIDEO") return "TREND_VIDEO";
  if (raw === "TRENDING_FORMAT_EXAMPLE") return "TRENDING_FORMAT_EXAMPLE";
  if (raw === "PLATFORM_POST") return "PLATFORM_POST";
  // Default for missing/unknown values — back-compat with callers that only
  // pass `id` (e.g. components/campaigns/InspirationCard.tsx).
  return "PUBLIC_CREATOR_VIDEO";
}

/**
 * Load a PLATFORM_POST for the strong PlatformPost heal, gated by the
 * org-scoped IDOR guard.
 *
 * VISIBILITY (IDOR guard): unlike the PUBLIC inspiration sources, a published
 * post is ORG-SCOPED — it must not be healable by any session that happens to
 * know a row id. The viewer may load it only when it is THEIRS or belongs to a
 * creator who shares an org with them — exactly the relationship that surfaces
 * the post on their community/brand dashboard to begin with:
 *   • the viewer owns the post, OR
 *   • the post owner is a member of an org where the viewer is the org User
 *     itself (a community/brand leader), a team owner/manager, or a co-member
 *     (the community-leaderboard peer case).
 * A foreign id fails closed (findFirst → null → 404), no existence leak. This
 * mirrors the scoped /api/{brand,platform}-posts/[id]/thumbnail routes.
 *
 * Returns the full {@link HealablePost} (platformPostId + account provider/
 * token/username) so the shared {@link servePlatformPostThumbnail} core can
 * recover an EXPIRED IG/TikTok/YouTube thumbnail even when no `permalinkUrl`
 * is stored — the oEmbed-only {@link serveHealingThumbnail} core cannot, which
 * blanked most community/brand Top-Videos tiles.
 */
async function loadPlatformPost(
  id: string,
  viewerId: string,
): Promise<HealablePost | null> {
  const row = await prisma.platformPost.findFirst({
    where: {
      id,
      connectedAccount: {
        user: {
          OR: [
            { id: viewerId },
            {
              creatorMemberships: {
                some: {
                  brand: {
                    OR: [
                      { id: viewerId },
                      { brandTeam: { some: { userId: viewerId } } },
                      { brandMembers: { some: { creatorId: viewerId } } },
                    ],
                  },
                },
              },
            },
          ],
        },
      },
    },
    select: {
      id: true,
      platform: true,
      platformPostId: true,
      mediaUrl: true,
      permalinkUrl: true,
      connectedAccount: {
        select: { username: true, provider: true, accessToken: true },
      },
    },
  });
  if (!row) return null;
  return {
    id: row.id,
    platform: row.platform,
    platformPostId: row.platformPostId,
    mediaUrl: row.mediaUrl,
    permalinkUrl: row.permalinkUrl,
    account: {
      username: row.connectedAccount.username,
      provider: row.connectedAccount.provider,
      accessToken: row.connectedAccount.accessToken,
    },
  };
}

/** Load the thumbnail row for an id from the requested source model. Handles
 * the PUBLIC inspiration sources only; PLATFORM_POST is served by the strong
 * PlatformPost heal via {@link loadPlatformPost} in the route handler. */
async function loadRow(
  id: string,
  source: ThumbnailSource,
): Promise<HealableThumbnailRow | null> {
  if (source === "TREND_VIDEO") {
    const row = await prisma.trendVideo.findUnique({
      where: { id },
      select: { thumbnailUrl: true, postUrl: true, platform: true },
    });
    if (!row) return null;
    return {
      thumbnailUrl: row.thumbnailUrl,
      postUrl: row.postUrl,
      platform: row.platform,
    };
  }
  if (source === "TRENDING_FORMAT_EXAMPLE") {
    const row = await prisma.trendingFormatExampleVideo.findUnique({
      where: { id },
      select: { thumbnailUrl: true, postUrl: true, platform: true },
    });
    if (!row) return null;
    return {
      thumbnailUrl: row.thumbnailUrl,
      postUrl: row.postUrl,
      platform: row.platform,
    };
  }
  const row = await prisma.publicCreatorVideo.findUnique({
    where: { id },
    select: {
      thumbnailUrl: true,
      postUrl: true,
      creator: { select: { platform: true } },
    },
  });
  if (!row) return null;
  return {
    thumbnailUrl: row.thumbnailUrl,
    postUrl: row.postUrl,
    platform: row.creator.platform,
  };
}

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // 300/min, NOT 60: this endpoint now serves every inspiration surface
  // (picker, Trending Now, Trending Formats example grids, popular-creator top
  // videos, Ask citations). A single inspiration-page load can fan out to
  // 100+ thumbnails; at 60/min the page itself trips the limiter and the
  // excess images 429 into placeholders — recreating the exact "thumbnails
  // don't load" bug this route exists to fix. Browser caching (max-age=3600)
  // keeps repeat views well under the cap.
  const rl = await checkRateLimit(`thumbnail:${userId}`, { maxRequests: 300, windowSec: 60 });
  if (!rl.allowed) return NextResponse.json({ error: "Too many requests" }, { status: 429 });

  const id = req.nextUrl.searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "Missing id" }, { status: 400 });
  }
  const source = parseSource(req.nextUrl.searchParams.get("type"));

  // A creator's published post heals through the PURPOSE-BUILT PlatformPost
  // core (TikTok id+username oEmbed, IG own-token Graph, deterministic YouTube
  // reconstruction) — it recovers an expired thumbnail even with NO stored
  // permalink, which the oEmbed-only inspiration core below cannot, so the
  // community/brand Top-Videos grids stop blanking. Auth is the org-scoped
  // IDOR guard in `loadPlatformPost`.
  if (source === "PLATFORM_POST") {
    const post = await loadPlatformPost(id, userId!);
    if (!post) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    return servePlatformPostThumbnail(post);
  }

  const video = await loadRow(id, source);
  if (!video) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return serveHealingThumbnail(id, source, video);
}
