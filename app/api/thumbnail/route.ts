/**
 * GET /api/thumbnail?id=<row id>
 *   &type=<TREND_VIDEO|PUBLIC_CREATOR_VIDEO|TRENDING_FORMAT_EXAMPLE|PLATFORM_POST>
 *
 * Self-healing proxy for inspiration video thumbnails. Instagram/TikTok CDN
 * URLs are SIGNED and EXPIRE within hours, so this endpoint:
 *   1. Tries the stored thumbnailUrl first (fast if still valid).
 *   2. Falls back to a fresh URL via the platform's PUBLIC oEmbed endpoint —
 *      Instagram (app-token) and TikTok (no auth). YouTube thumbnails are
 *      deterministic (i.ytimg.com) and never expire, so they skip this branch.
 *      NOTE: recovery deliberately uses ONLY the free oEmbed endpoints — it
 *      must never call the paid RapidAPI scrapers, so thumbnail traffic can't
 *      burn scraper quota.
 *   3. Mirrors freshly-fetched bytes to durable storage (media.rippleugc.com)
 *      and repoints the row at the durable URL, so a once-expiring CDN URL we
 *      successfully fetched never blanks out again.
 *
 * `type` selects the source model. It is OPTIONAL and defaults to
 * PUBLIC_CREATOR_VIDEO for backwards compatibility with existing callers that
 * only pass `id` (e.g. components/campaigns/InspirationCard.tsx).
 *
 * Returns the image bytes with content-type headers + caching, or a transparent
 * 1x1 pixel when every recovery strategy fails (so the UI shows an empty frame
 * rather than a browser broken-image glyph).
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  isDurableThumbnailUrl,
  mirrorThumbnailBytes,
} from "@/lib/inspiration/thumbnail-mirror";
import axios from "axios";

/**
 * Which source model a thumbnail id belongs to. Mirrors
 * `SelfHealingThumbSource` in lib/inspiration/thumbnail-proxy.ts (and through
 * it `InspirationVideoType` in videos-list.ts + `AskCitationSource` in ask.ts)
 * so the wire shapes stay in lockstep.
 */
type ThumbnailSource =
  | "TREND_VIDEO"
  | "PUBLIC_CREATOR_VIDEO"
  | "TRENDING_FORMAT_EXAMPLE"
  | "PLATFORM_POST";

/** Resolved thumbnail row — common shape across all source models. */
interface ThumbnailRow {
  readonly thumbnailUrl: string | null;
  readonly postUrl: string | null;
  readonly platform: string;
}

function parseSource(raw: string | null): ThumbnailSource {
  if (raw === "TREND_VIDEO") return "TREND_VIDEO";
  if (raw === "TRENDING_FORMAT_EXAMPLE") return "TRENDING_FORMAT_EXAMPLE";
  if (raw === "PLATFORM_POST") return "PLATFORM_POST";
  // Default for missing/unknown values — back-compat with callers that only
  // pass `id` (e.g. components/campaigns/InspirationCard.tsx).
  return "PUBLIC_CREATOR_VIDEO";
}

/** Load the thumbnail row for an id from the requested source model.
 *
 * `viewerId` is the session user — only consulted for the org-scoped
 * PLATFORM_POST source (the public inspiration sources are visible to any
 * session). */
async function loadRow(
  id: string,
  source: ThumbnailSource,
  viewerId: string,
): Promise<ThumbnailRow | null> {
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
  if (source === "PLATFORM_POST") {
    // A creator's published post. The thumbnail lives on `mediaUrl` (an
    // ephemeral IG/TikTok signed URL) and the post permalink on `permalinkUrl`
    // — recovery + healing route through the same pipeline as the others.
    //
    // VISIBILITY (IDOR guard): unlike the PUBLIC inspiration sources above, a
    // published post is ORG-SCOPED — it must not be healable by any session that
    // happens to know a row id. The viewer may load it only when it is THEIRS or
    // belongs to a creator who shares an org with them — exactly the relationship
    // that surfaces the post on their community/brand dashboard to begin with:
    //   • the viewer owns the post, OR
    //   • the post owner is a member of an org where the viewer is the org User
    //     itself (a community/brand leader), a team owner/manager, or a co-member
    //     (the community-leaderboard peer case).
    // A foreign id fails closed (findFirst → null → 404), no existence leak. This
    // mirrors the scoped /api/{brand,platform}-posts/[id]/thumbnail routes.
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
      select: { mediaUrl: true, permalinkUrl: true, platform: true },
    });
    if (!row) return null;
    return {
      thumbnailUrl: row.mediaUrl,
      postUrl: row.permalinkUrl,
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

/**
 * Repoint a row at a (durable) thumbnail URL. Best-effort — a write failure
 * must never block the image response. Routes to the correct model by source.
 */
async function updateRowThumbnail(
  id: string,
  source: ThumbnailSource,
  url: string,
): Promise<void> {
  try {
    if (source === "TREND_VIDEO") {
      await prisma.trendVideo
        .update({ where: { id }, data: { thumbnailUrl: url } })
        .catch(() => {});
    } else if (source === "TRENDING_FORMAT_EXAMPLE") {
      await prisma.trendingFormatExampleVideo
        .update({ where: { id }, data: { thumbnailUrl: url } })
        .catch(() => {});
    } else if (source === "PLATFORM_POST") {
      // The PlatformPost thumbnail lives on `mediaUrl`, not `thumbnailUrl`.
      await prisma.platformPost
        .update({ where: { id }, data: { mediaUrl: url } })
        .catch(() => {});
    } else {
      await prisma.publicCreatorVideo
        .update({ where: { id }, data: { thumbnailUrl: url } })
        .catch(() => {});
    }
  } catch {
    /* best-effort */
  }
}

/**
 * Best-effort: persist freshly-fetched thumbnail bytes to durable storage and
 * repoint the row at the durable URL, so an ephemeral Instagram/TikTok CDN URL
 * we just successfully fetched never expires into a blank again (self-healing).
 * Never throws.
 */
async function persistDurable(
  id: string,
  source: ThumbnailSource,
  data: ArrayBuffer | Buffer,
  contentType: string,
): Promise<void> {
  try {
    const durable = await mirrorThumbnailBytes(
      id,
      Buffer.from(data as ArrayBuffer),
      contentType,
    );
    if (durable) {
      await updateRowThumbnail(id, source, durable);
    }
  } catch {
    /* best-effort — never block the image response */
  }
}

const CACHE_SECONDS = 3600; // cache proxied images for 1 hour

/**
 * Recover a fresh thumbnail via a platform oEmbed endpoint, then mirror it.
 *
 * Both Instagram and TikTok publish a public oEmbed endpoint that returns a
 * `thumbnail_url` for a post permalink — the only durable way to refresh a
 * signed CDN thumbnail that already expired (the stored URL 403s, so the
 * fast-path fetch above can't help). On success the freshly-fetched bytes are
 * persisted to durable storage so the next expiry can't blank the row again.
 *
 * Returns the image response on success, or null so the caller can fall through
 * to the next strategy / the transparent pixel. Never throws.
 */
async function recoverThumbnailViaOEmbed(
  endpoint: string,
  params: Record<string, string>,
  id: string,
  source: ThumbnailSource,
): Promise<NextResponse | null> {
  try {
    const oembedRes = await axios.get(endpoint, { params, timeout: 8_000 });
    const freshUrl: string | undefined = oembedRes.data?.thumbnail_url;
    if (!freshUrl) return null;

    // Immediate improvement: store the fresh (still ephemeral) URL.
    await updateRowThumbnail(id, source, freshUrl);

    const imgRes = await axios.get(freshUrl, {
      responseType: "arraybuffer",
      timeout: 8_000,
    });
    if (imgRes.status === 200 && imgRes.data) {
      const ct = imgRes.headers["content-type"] ?? "image/jpeg";
      // Upgrade to a durable mirror so the freshly-recovered thumbnail can't
      // expire into a blank again.
      await persistDurable(id, source, imgRes.data, ct);
      return new NextResponse(imgRes.data, {
        headers: {
          "Content-Type": ct,
          "Cache-Control": `public, max-age=${CACHE_SECONDS}, stale-while-revalidate=86400`,
        },
      });
    }
  } catch {
    // oEmbed failed — caller falls through.
  }
  return null;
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

  const video = await loadRow(id, source, userId!);

  if (!video) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Try fetching the stored thumbnail URL
  if (video.thumbnailUrl) {
    try {
      const res = await axios.get(video.thumbnailUrl, {
        responseType: "arraybuffer",
        timeout: 8_000,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
        },
      });

      if (res.status === 200 && res.data) {
        const contentType =
          res.headers["content-type"] ?? "image/jpeg";
        // Self-heal: if the stored URL is an ephemeral CDN URL (not yet
        // mirrored), persist these bytes durably so the next expiry can't blank
        // it. One-time per thumbnail — once durable, this branch is skipped.
        if (!isDurableThumbnailUrl(video.thumbnailUrl)) {
          await persistDurable(id, source, res.data, contentType);
        }
        return new NextResponse(res.data, {
          headers: {
            "Content-Type": contentType,
            "Cache-Control": `public, max-age=${CACHE_SECONDS}, stale-while-revalidate=86400`,
          },
        });
      }
    } catch {
      // URL expired — fall through to fallback
    }
  }

  // Fallback: recover a fresh thumbnail via the platform's public oEmbed
  // endpoint (the only way to refresh a CDN URL that already expired). Both IG
  // and TikTok expose one; YouTube thumbnails are deterministic (i.ytimg.com)
  // and don't expire, so they never need this branch.
  if (video.postUrl) {
    if (video.platform === "INSTAGRAM") {
      // IG oEmbed needs an app-token; deliberately the FREE oEmbed endpoint
      // only (never the paid RapidAPI scrapers) so thumbnail traffic can't burn
      // scraper quota.
      const recovered = await recoverThumbnailViaOEmbed(
        "https://graph.facebook.com/v25.0/instagram_oembed",
        {
          url: video.postUrl,
          access_token: `${process.env.INSTAGRAM_APP_ID}|${process.env.INSTAGRAM_APP_SECRET}`,
        },
        id,
        source,
      );
      if (recovered) return recovered;
    } else if (video.platform === "TIKTOK") {
      // TikTok oEmbed is public (no auth/token). Fixes the big share of
      // inspiration + community/brand thumbnails whose `cover_image_url` signed
      // CDN URL expired with no other recovery path (the gap that left TikTok
      // tiles blank on the video-inspo page).
      const recovered = await recoverThumbnailViaOEmbed(
        "https://www.tiktok.com/oembed",
        { url: video.postUrl },
        id,
        source,
      );
      if (recovered) return recovered;
    }
  }

  // All strategies failed — return a transparent 1x1 pixel
  const pixel = Buffer.from(
    "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
    "base64"
  );
  return new NextResponse(pixel, {
    status: 200,
    headers: {
      "Content-Type": "image/gif",
      "Cache-Control": "public, max-age=60",
    },
  });
}
