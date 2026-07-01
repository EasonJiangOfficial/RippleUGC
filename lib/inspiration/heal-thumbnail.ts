/**
 * Self-healing thumbnail serve CORE — shared by the session-scoped
 * `/api/thumbnail` route and the PUBLIC `/api/marketplace/thumbnail` route.
 *
 * Given a resolved row (thumbnailUrl + postUrl + platform), it:
 *   1. Serves the stored URL if it still resolves (mirroring ephemeral bytes to
 *      durable storage on the way through so the next expiry can't blank it).
 *   2. Recovers a fresh URL via the platform's FREE oEmbed endpoint when the
 *      stored URL 403s (expired) — Instagram (app-token) + TikTok (no auth) —
 *      mirrors it durably, and repoints the row.
 *   3. Falls back to a transparent 1×1 GIF (HTTP 200) so the UI never shows a
 *      browser broken-image glyph (callers detect it via
 *      `loadedTerminalThumbPixel`).
 *
 * Row LOADING and its auth/visibility scoping are the CALLER'S job — this
 * module only heals + serves what it is handed, so the byte-fetch + oEmbed +
 * durable-mirror pipeline lives in exactly ONE place.
 *
 * Recovery deliberately uses ONLY the free oEmbed endpoints — never the paid
 * RapidAPI scrapers — so thumbnail traffic can't burn scraper quota.
 */
import { NextResponse } from "next/server";
import axios from "axios";
import { prisma } from "@/lib/prisma";
import {
  isDurableThumbnailUrl,
  mirrorThumbnailBytes,
} from "@/lib/inspiration/thumbnail-mirror";

/**
 * Which source model a thumbnail id belongs to. Mirrors
 * `SelfHealingThumbSource` in lib/inspiration/thumbnail-proxy.ts so the wire
 * shapes stay in lockstep.
 */
export type ThumbnailSource =
  | "TREND_VIDEO"
  | "PUBLIC_CREATOR_VIDEO"
  | "TRENDING_FORMAT_EXAMPLE"
  | "PLATFORM_POST";

/** Resolved thumbnail row — common shape across all source models. */
export interface HealableThumbnailRow {
  readonly thumbnailUrl: string | null;
  readonly postUrl: string | null;
  readonly platform: string;
}

const CACHE_SECONDS = 3600; // cache proxied images for 1 hour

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
 * we just successfully fetched never expires into a blank again. Never throws.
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

/**
 * Recover a fresh thumbnail via a platform oEmbed endpoint, then mirror it.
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

/** A transparent 1×1 GIF — the terminal placeholder so feeds never show the
 *  browser's broken-image glyph (detected client-side via
 *  `loadedTerminalThumbPixel`). */
function transparentPixel(): NextResponse {
  const pixel = Buffer.from(
    "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
    "base64",
  );
  return new NextResponse(pixel, {
    status: 200,
    headers: {
      "Content-Type": "image/gif",
      "Cache-Control": "public, max-age=60",
    },
  });
}

/**
 * Heal + serve a thumbnail for an already-loaded row. This is the shared core:
 * stored-URL fast path → oEmbed recovery → durable mirror → transparent pixel.
 * Always resolves to a 200 image response (never throws, never leaks).
 */
export async function serveHealingThumbnail(
  id: string,
  source: ThumbnailSource,
  row: HealableThumbnailRow,
): Promise<NextResponse> {
  // 1. Try fetching the stored thumbnail URL (fast if still valid).
  if (row.thumbnailUrl) {
    try {
      const res = await axios.get(row.thumbnailUrl, {
        responseType: "arraybuffer",
        timeout: 8_000,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
        },
      });

      if (res.status === 200 && res.data) {
        const contentType = res.headers["content-type"] ?? "image/jpeg";
        // Self-heal: if the stored URL is an ephemeral CDN URL (not yet
        // mirrored), persist these bytes durably so the next expiry can't blank
        // it. One-time per thumbnail — once durable, this branch is skipped.
        if (!isDurableThumbnailUrl(row.thumbnailUrl)) {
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
      // URL expired — fall through to oEmbed recovery.
    }
  }

  // 2. Recover a fresh thumbnail via the platform's public oEmbed endpoint (the
  //    only way to refresh a CDN URL that already expired). YouTube thumbnails
  //    are deterministic (i.ytimg.com) and don't expire, so they skip this.
  if (row.postUrl) {
    if (row.platform === "INSTAGRAM") {
      const recovered = await recoverThumbnailViaOEmbed(
        "https://graph.facebook.com/v25.0/instagram_oembed",
        {
          url: row.postUrl,
          access_token: `${process.env.INSTAGRAM_APP_ID}|${process.env.INSTAGRAM_APP_SECRET}`,
        },
        id,
        source,
      );
      if (recovered) return recovered;
    } else if (row.platform === "TIKTOK") {
      const recovered = await recoverThumbnailViaOEmbed(
        "https://www.tiktok.com/oembed",
        { url: row.postUrl },
        id,
        source,
      );
      if (recovered) return recovered;
    }
  }

  // 3. All strategies failed — return a transparent 1×1 pixel.
  return transparentPixel();
}
