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
import axios, { type AxiosHeaderValue } from "axios";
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
 * Narrow an axios response header value down to the `Content-Type` string we
 * actually want. Response `Content-Type` is always either a single string or
 * absent — never a number/boolean/array/AxiosHeaders instance in practice —
 * but axios's `AxiosHeaderValue` type is a union of all of those, so this
 * narrows explicitly rather than assuming the shape.
 */
function resolveContentType(value: AxiosHeaderValue | undefined): string {
  return typeof value === "string" ? value : "image/jpeg";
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
 * Recover a fresh (still-ephemeral) Instagram thumbnail url via the FREE IG
 * oEmbed endpoint (app-token auth — never a paid scraper). Pure: no DB
 * writes, no image byte fetch. Never throws — returns null on any failure
 * (missing app credentials, network error, no thumbnail in the response).
 *
 * Exported so `scripts/backfill-mirror-thumbnails.ts` can reuse the EXACT
 * same recovery strategy the request-time heal-on-serve core
 * ({@link serveHealingThumbnail}) uses, instead of forking a second
 * implementation of the oEmbed call.
 */
export async function recoverFreshInstagramUrl(
  postUrl: string,
): Promise<string | null> {
  try {
    const oembedRes = await axios.get(
      "https://graph.facebook.com/v25.0/instagram_oembed",
      {
        params: {
          url: postUrl,
          access_token: `${process.env.INSTAGRAM_APP_ID}|${process.env.INSTAGRAM_APP_SECRET}`,
        },
        timeout: 8_000,
      },
    );
    return (oembedRes.data?.thumbnail_url as string | undefined) ?? null;
  } catch {
    return null;
  }
}

/**
 * Recover a fresh (still-ephemeral) TikTok thumbnail url via the FREE TikTok
 * oEmbed endpoint (no auth required). Pure: no DB writes, no image byte
 * fetch. Never throws — returns null on any failure. See
 * {@link recoverFreshInstagramUrl} for why this is exported.
 */
export async function recoverFreshTikTokUrl(
  postUrl: string,
): Promise<string | null> {
  try {
    const oembedRes = await axios.get("https://www.tiktok.com/oembed", {
      params: { url: postUrl },
      timeout: 8_000,
    });
    return (oembedRes.data?.thumbnail_url as string | undefined) ?? null;
  } catch {
    return null;
  }
}

/**
 * Recover a fresh YouTube thumbnail url DETERMINISTICALLY from the post url —
 * no API call, no expiry (`i.ytimg.com/vi/<id>/hqdefault.jpg` is stable for
 * the life of the video). Pure, synchronous. Returns null when `postUrl`
 * isn't a recognisable YouTube video url. See {@link recoverFreshInstagramUrl}
 * for why this is exported.
 */
export function recoverFreshYouTubeUrl(postUrl: string): string | null {
  const videoId = extractYouTubeVideoId(postUrl);
  return videoId
    ? `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`
    : null;
}

/**
 * Single dispatch entry point over the three per-platform recovery
 * strategies above — the same fallback ladder {@link serveHealingThumbnail}
 * uses, minus the stored-URL fast path (callers already know the stored URL
 * is dead; that's why they're calling this). Pure: no DB writes, no image
 * byte fetch, never throws. Returns null for an unrecognised platform, a
 * missing `postUrl`, or when the platform-specific strategy fails.
 */
export async function recoverFreshThumbnailUrl(
  platform: string,
  postUrl: string | null | undefined,
): Promise<string | null> {
  if (!postUrl) return null;
  if (platform === "INSTAGRAM") return recoverFreshInstagramUrl(postUrl);
  if (platform === "TIKTOK") return recoverFreshTikTokUrl(postUrl);
  if (platform === "YOUTUBE") return recoverFreshYouTubeUrl(postUrl);
  return null;
}

/**
 * Recover a fresh thumbnail via a platform oEmbed endpoint, then mirror it.
 * Returns the image response on success, or null so the caller can fall through
 * to the next strategy / the transparent pixel. Never throws.
 */
async function recoverThumbnailViaOEmbed(
  platform: "INSTAGRAM" | "TIKTOK",
  postUrl: string,
  id: string,
  source: ThumbnailSource,
): Promise<NextResponse | null> {
  try {
    const freshUrl =
      platform === "INSTAGRAM"
        ? await recoverFreshInstagramUrl(postUrl)
        : await recoverFreshTikTokUrl(postUrl);
    if (!freshUrl) return null;

    // Immediate improvement: store the fresh (still-ephemeral) URL.
    await updateRowThumbnail(id, source, freshUrl);

    const imgRes = await axios.get(freshUrl, {
      responseType: "arraybuffer",
      timeout: 8_000,
    });
    if (imgRes.status === 200 && imgRes.data) {
      const ct = resolveContentType(imgRes.headers["content-type"]);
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

/**
 * Extract the YouTube video id from a watch / youtu.be / shorts / embed URL.
 * Returns null when the URL isn't a recognisable YouTube video URL. YouTube
 * thumbnails on `i.ytimg.com` are DETERMINISTIC and never expire, so once we
 * have the id we can reconstruct a fresh thumbnail with zero API calls — the
 * same strategy the PlatformPost heal core uses.
 */
function extractYouTubeVideoId(url: string): string | null {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    if (host === "youtu.be") {
      const id = u.pathname.split("/").filter(Boolean)[0];
      return id || null;
    }
    if (host === "youtube.com" || host === "m.youtube.com") {
      const v = u.searchParams.get("v");
      if (v) return v;
      // /shorts/<id>, /embed/<id>, /v/<id>
      const parts = u.pathname.split("/").filter(Boolean);
      if (
        parts.length >= 2 &&
        (parts[0] === "shorts" || parts[0] === "embed" || parts[0] === "v")
      ) {
        return parts[1] || null;
      }
    }
  } catch {
    /* unparseable — no id */
  }
  return null;
}

/**
 * Recover a YouTube thumbnail deterministically from the post URL: no API, no
 * oEmbed, no expiry. Fetches `i.ytimg.com/vi/<id>/hqdefault.jpg`, mirrors it
 * durably, and repoints the row. Returns the image response or null so the
 * caller falls through to the transparent pixel. Never throws.
 */
async function recoverYouTubeThumbnail(
  postUrl: string,
  id: string,
  source: ThumbnailSource,
): Promise<NextResponse | null> {
  const freshUrl = recoverFreshYouTubeUrl(postUrl);
  if (!freshUrl) return null;
  try {
    await updateRowThumbnail(id, source, freshUrl);
    const imgRes = await axios.get(freshUrl, {
      responseType: "arraybuffer",
      timeout: 8_000,
    });
    if (imgRes.status === 200 && imgRes.data) {
      const ct = resolveContentType(imgRes.headers["content-type"]);
      await persistDurable(id, source, imgRes.data, ct);
      return new NextResponse(imgRes.data, {
        headers: {
          "Content-Type": ct,
          "Cache-Control": `public, max-age=${CACHE_SECONDS}, stale-while-revalidate=86400`,
        },
      });
    }
  } catch {
    // i.ytimg fetch failed — caller falls through.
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
        const contentType = resolveContentType(res.headers["content-type"]);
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

  // 2. Recover a fresh thumbnail per platform (the only way to refresh a CDN
  //    URL that already expired):
  //      - Instagram → free IG oEmbed via the app token.
  //      - TikTok    → free TikTok oEmbed.
  //      - YouTube   → DETERMINISTIC i.ytimg.com reconstruction (no API). A
  //        YouTube stored URL rarely expires, but a legacy/odd row can point at
  //        a dead variant — before this branch it fell straight to the blank
  //        pixel; now it self-repairs like the PlatformPost heal core.
  if (row.postUrl) {
    if (row.platform === "INSTAGRAM") {
      const recovered = await recoverThumbnailViaOEmbed(
        "INSTAGRAM",
        row.postUrl,
        id,
        source,
      );
      if (recovered) return recovered;
    } else if (row.platform === "TIKTOK") {
      const recovered = await recoverThumbnailViaOEmbed(
        "TIKTOK",
        row.postUrl,
        id,
        source,
      );
      if (recovered) return recovered;
    } else if (row.platform === "YOUTUBE") {
      const recovered = await recoverYouTubeThumbnail(row.postUrl, id, source);
      if (recovered) return recovered;
    }
  }

  // 3. All strategies failed — return a transparent 1×1 pixel.
  return transparentPixel();
}
