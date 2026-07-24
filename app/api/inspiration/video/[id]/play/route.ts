/**
 * GET /api/inspiration/video/[id]/play?source=<TREND_VIDEO|PUBLIC_CREATOR_VIDEO|TRENDING_FORMAT_EXAMPLE>
 *
 * Server-side resolve+redirect for inline playback of a trending/popular
 * inspiration video inside the "Add to Auto Poster" slide-out
 * (components/inspiration/AddToPlannerSlideout.tsx via InlineVideoPlayer). The
 * owner's ask is that these videos play ON RippleUGC — never a "View on
 * Instagram/TikTok" link out.
 *
 * A raw stored `mediaUrl` can't be handed to a <video> tag directly: Instagram
 * CDN URLs are signed and expire within hours, and TikTok never has a playable
 * one at all (see lib/inspiration/media-proxy.ts's module doc for the full
 * data-driven writeup). So this route resolves a fresh URL close to request
 * time — reusing the stored value when it's still alive, otherwise falling
 * back to the same single-post RapidAPI re-scrape transcript recovery already
 * uses — and REDIRECTS to it (302), rather than proxying bytes:
 *   - a byte-proxy would need to reimplement HTTP Range/206 support for video
 *     scrubbing, which a redirect gets for free from the origin CDN;
 *   - it mirrors the already-accepted pattern in
 *     lib/planner/reference-video.ts#deriveEmbed's `mp4` case, which also
 *     points a <video src> straight at a raw signed CDN URL.
 *
 * Auth matches the sibling "Get transcript" action on the same slide-out
 * (`/api/transcribe`) and `/api/thumbnail`: session-gated, not Pro-gated —
 * this is read access to already-public inspiration content, not a paid
 * feature.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { checkRateLimit } from "@/lib/rate-limit";
import { resolvePlayableVideoUrl, type PlaybackRow } from "@/lib/inspiration/media-proxy";

type Params = { params: Promise<{ id: string }> };

type VideoSource = "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" | "TRENDING_FORMAT_EXAMPLE";

function parseSource(raw: string | null): VideoSource | null {
  if (raw === "TREND_VIDEO") return "TREND_VIDEO";
  if (raw === "PUBLIC_CREATOR_VIDEO") return "PUBLIC_CREATOR_VIDEO";
  if (raw === "TRENDING_FORMAT_EXAMPLE") return "TRENDING_FORMAT_EXAMPLE";
  return null;
}

async function loadRow(id: string, source: VideoSource): Promise<PlaybackRow | null> {
  if (source === "TREND_VIDEO") {
    const row = await prisma.trendVideo.findUnique({
      where: { id },
      select: { id: true, platform: true, postUrl: true, mediaUrl: true, platformVideoId: true },
    });
    return row;
  }
  if (source === "TRENDING_FORMAT_EXAMPLE") {
    // TrendingFormatExampleVideo has NO mediaUrl column at all (unlike its two
    // siblings) — there is nothing to try as a stored fast path, so every open
    // goes straight to resolvePlayableVideoUrl's re-scrape recovery branch.
    // Accepted follow-up, not attempted here (schema/migrations are outside
    // this fix's scope): add a mediaUrl column so this source gets the same
    // free stored-url path and persisted cache the other two sources have.
    const row = await prisma.trendingFormatExampleVideo.findUnique({
      where: { id },
      select: { id: true, platform: true, postUrl: true, platformVideoId: true },
    });
    if (!row) return null;
    return {
      id: row.id,
      platform: row.platform,
      postUrl: row.postUrl,
      mediaUrl: null,
      platformVideoId: row.platformVideoId,
    };
  }
  const row = await prisma.publicCreatorVideo.findUnique({
    where: { id },
    select: {
      id: true,
      postUrl: true,
      mediaUrl: true,
      platformVideoId: true,
      creator: { select: { platform: true } },
    },
  });
  if (!row) return null;
  return {
    id: row.id,
    platform: row.creator.platform,
    postUrl: row.postUrl,
    mediaUrl: row.mediaUrl,
    platformVideoId: row.platformVideoId,
  };
}

async function persistMediaUrl(source: VideoSource, id: string, mediaUrl: string): Promise<void> {
  if (source === "TREND_VIDEO") {
    await prisma.trendVideo.update({ where: { id }, data: { mediaUrl } });
    return;
  }
  if (source === "TRENDING_FORMAT_EXAMPLE") {
    // No mediaUrl column to cache to on this model — see loadRow's comment.
    // A no-op here only costs a future re-resolve, never today's playback.
    return;
  }
  await prisma.publicCreatorVideo.update({ where: { id }, data: { mediaUrl } });
}

export async function GET(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Playback is a heavier action than a thumbnail fetch (it can trigger a
  // paid RapidAPI re-scrape on a cache miss) but is opened far less often per
  // page view than thumbnails — 60/min comfortably covers a user clicking
  // through many slide-outs while still bounding worst-case scrape spend.
  const rl = await checkRateLimit(`inspiration-video-play:${userId}`, {
    maxRequests: 60,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const { id } = await params;
  const source = parseSource(req.nextUrl.searchParams.get("source"));
  if (!source) {
    return NextResponse.json({ error: "Missing or invalid source" }, { status: 400 });
  }

  const row = await loadRow(id, source);
  if (!row) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const resolution = await resolvePlayableVideoUrl(row, {
    persistMediaUrl: (rowId, mediaUrl) => persistMediaUrl(source, rowId, mediaUrl),
  });

  if (resolution.status === "playable") {
    return NextResponse.redirect(resolution.url, {
      status: 302,
      headers: {
        // Never let the browser or an intermediary cache this redirect: the
        // target URL is a short-lived signed CDN link that may already have
        // rotated on the next open.
        "Cache-Control": "private, no-store",
      },
    });
  }

  if (resolution.status === "unsupported") {
    return NextResponse.json(
      { error: "Playback not supported for this video", reason: resolution.reason },
      { status: 501 },
    );
  }

  return NextResponse.json(
    { error: "Playback temporarily unavailable", reason: resolution.reason },
    { status: 503 },
  );
}
