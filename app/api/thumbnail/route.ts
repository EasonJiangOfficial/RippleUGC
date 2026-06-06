/**
 * GET /api/thumbnail?id=<PublicCreatorVideo ID>
 *
 * Proxies inspiration video thumbnails. Instagram/TikTok CDN URLs expire
 * after a few hours, so this endpoint:
 * 1. Tries the stored thumbnailUrl first (fast if still valid)
 * 2. Falls back to fetching a fresh URL via the platform API
 * 3. Updates the stored URL on success so next request is fast
 *
 * Returns the image bytes with appropriate content-type headers + caching.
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
 * Best-effort: persist freshly-fetched thumbnail bytes to durable storage and
 * repoint the row at the durable URL, so an ephemeral Instagram/TikTok CDN URL
 * we just successfully fetched never expires into a blank again (self-healing).
 * Never throws.
 */
async function persistDurable(
  id: string,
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
      await prisma.publicCreatorVideo
        .update({ where: { id }, data: { thumbnailUrl: durable } })
        .catch(() => {});
    }
  } catch {
    /* best-effort — never block the image response */
  }
}

const CACHE_SECONDS = 3600; // cache proxied images for 1 hour

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const rl = await checkRateLimit(`thumbnail:${userId}`, { maxRequests: 60, windowSec: 60 });
  if (!rl.allowed) return NextResponse.json({ error: "Too many requests" }, { status: 429 });

  const id = req.nextUrl.searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "Missing id" }, { status: 400 });
  }

  const video = await prisma.publicCreatorVideo.findUnique({
    where: { id },
    select: {
      thumbnailUrl: true,
      postUrl: true,
      creator: { select: { platform: true } },
    },
  });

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
          await persistDurable(id, res.data, contentType);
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

  // Fallback: try Instagram oEmbed to get a fresh thumbnail
  if (video.creator.platform === "INSTAGRAM" && video.postUrl) {
    try {
      const oembedRes = await axios.get("https://graph.facebook.com/v25.0/instagram_oembed", {
        params: {
          url: video.postUrl,
          access_token: `${process.env.INSTAGRAM_APP_ID}|${process.env.INSTAGRAM_APP_SECRET}`,
        },
        timeout: 8_000,
      });

      const freshUrl: string | undefined = oembedRes.data?.thumbnail_url;
      if (freshUrl) {
        // Immediate improvement: store the fresh (still ephemeral) URL.
        await prisma.publicCreatorVideo.update({
          where: { id },
          data: { thumbnailUrl: freshUrl },
        }).catch(() => {});

        // Fetch the fresh image
        const imgRes = await axios.get(freshUrl, {
          responseType: "arraybuffer",
          timeout: 8_000,
        });

        if (imgRes.status === 200 && imgRes.data) {
          const ct = imgRes.headers["content-type"] ?? "image/jpeg";
          // Upgrade to a durable mirror so the freshly-recovered thumbnail
          // can't expire into a blank again.
          await persistDurable(id, imgRes.data, ct);
          return new NextResponse(imgRes.data, {
            headers: {
              "Content-Type": ct,
              "Cache-Control": `public, max-age=${CACHE_SECONDS}, stale-while-revalidate=86400`,
            },
          });
        }
      }
    } catch {
      // oEmbed failed too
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
