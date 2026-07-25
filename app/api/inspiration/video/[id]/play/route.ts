/**
 * GET /api/inspiration/video/[id]/play?source=<TREND_VIDEO|PUBLIC_CREATOR_VIDEO|TRENDING_FORMAT_EXAMPLE>
 *
 * Server-side resolve+redirect for inline playback of a trending/popular
 * inspiration video, reached from two surfaces via InlineVideoPlayer: the
 * "Add to Auto Poster" slide-out (components/inspiration/
 * AddToPlannerSlideout.tsx, any platform) and the browse-only Popular
 * Creators / Trending Formats video preview slide-out (VideoPreviewSlideout,
 * INSTAGRAM tiles only — TIKTOK/YOUTUBE tiles link out directly from the
 * tile instead and never reach this route; see PopularCreatorCard.tsx /
 * TrendingFormatCard.tsx's VideoThumb docs). The owner's ask is that videos
 * play ON RippleUGC wherever that's possible — this route resolves a
 * playable URL when it can and otherwise answers a non-2xx status that the
 * caller (InlineVideoPlayer) degrades to a poster + retry state. For an
 * INSTAGRAM video opened via VideoPreviewSlideout, that degraded state also
 * offers an "Open on Instagram" fallback link (owner's follow-up ruling: a
 * playback failure must not be a dead end) — see InlineVideoPlayer.tsx's doc
 * comment. AddToPlannerSlideout's call site doesn't opt into that fallback.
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
 * LAZY MIRROR ON FIRST PLAY. Because the stored CDN URL is nearly always dead
 * by the time anyone clicks (see media-proxy.ts's production sample), that
 * re-scrape fallback was firing on MOST play clicks — one paid RapidAPI call
 * each, and again the next day for the same video. So on any play that resolves
 * to an EXPIRING url, this route now also enqueues one background job to copy
 * the bytes into our own S3 bucket (lib/inspiration/video-mirror.ts,
 * worker/video-mirror.ts). Every later play of that video resolves from S3
 * instead — free, durable, and still a 302 so Range/seeking keeps working. The
 * enqueue is a pure side-effect: it never throws, never blocks the redirect on
 * a download, and if the mirror never succeeds this route behaves exactly as it
 * did before. TikTok is untouched — it has no playable media path to mirror.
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
import { enqueueVideoMirror } from "@/lib/queue";
import {
  shouldEnqueueVideoMirror,
  isMirrorableSourceUrl,
  type VideoMirrorState,
} from "@/lib/inspiration/video-mirror";

type Params = { params: Promise<{ id: string }> };

type VideoSource = "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" | "TRENDING_FORMAT_EXAMPLE";

/** Row shape this route needs: playback inputs plus the mirror bookkeeping. */
type PlaybackRowWithMirror = PlaybackRow & VideoMirrorState;

function parseSource(raw: string | null): VideoSource | null {
  if (raw === "TREND_VIDEO") return "TREND_VIDEO";
  if (raw === "PUBLIC_CREATOR_VIDEO") return "PUBLIC_CREATOR_VIDEO";
  if (raw === "TRENDING_FORMAT_EXAMPLE") return "TRENDING_FORMAT_EXAMPLE";
  return null;
}

/** The mirror columns every source table now carries (see prisma/schema.prisma). */
const MIRROR_SELECT = {
  mirroredVideoKey: true,
  videoMirrorAttemptedAt: true,
} as const;

async function loadRow(
  id: string,
  source: VideoSource,
): Promise<PlaybackRowWithMirror | null> {
  if (source === "TREND_VIDEO") {
    const row = await prisma.trendVideo.findUnique({
      where: { id },
      select: {
        id: true,
        platform: true,
        postUrl: true,
        mediaUrl: true,
        platformVideoId: true,
        ...MIRROR_SELECT,
      },
    });
    return row;
  }
  if (source === "TRENDING_FORMAT_EXAMPLE") {
    // TrendingFormatExampleVideo.mediaUrl is a cached fast path (added
    // alongside this route's INSTAGRAM-gated slide-out reachability — see
    // prisma/migrations/20260724100000_trending_format_example_media_url):
    // same free stored-url-then-probe path the other two sources get via
    // resolvePlayableVideoUrl.
    const row = await prisma.trendingFormatExampleVideo.findUnique({
      where: { id },
      select: {
        id: true,
        platform: true,
        postUrl: true,
        platformVideoId: true,
        mediaUrl: true,
        ...MIRROR_SELECT,
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      platform: row.platform,
      postUrl: row.postUrl,
      mediaUrl: row.mediaUrl,
      platformVideoId: row.platformVideoId,
      mirroredVideoKey: row.mirroredVideoKey,
      videoMirrorAttemptedAt: row.videoMirrorAttemptedAt,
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
      ...MIRROR_SELECT,
    },
  });
  if (!row) return null;
  return {
    id: row.id,
    platform: row.creator.platform,
    postUrl: row.postUrl,
    mediaUrl: row.mediaUrl,
    platformVideoId: row.platformVideoId,
    mirroredVideoKey: row.mirroredVideoKey,
    videoMirrorAttemptedAt: row.videoMirrorAttemptedAt,
  };
}

async function persistMediaUrl(source: VideoSource, id: string, mediaUrl: string): Promise<void> {
  if (source === "TREND_VIDEO") {
    await prisma.trendVideo.update({ where: { id }, data: { mediaUrl } });
    return;
  }
  if (source === "TRENDING_FORMAT_EXAMPLE") {
    await prisma.trendingFormatExampleVideo.update({ where: { id }, data: { mediaUrl } });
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
    // Background mirror on first play. We are about to serve an EXPIRING URL
    // (a live Instagram CDN link, whether stored or freshly re-scraped), so
    // this is the one moment we are guaranteed to hold bytes worth copying.
    // Strictly a side-effect: `enqueueVideoMirror` never throws, and nothing
    // below depends on its outcome, so a Redis outage or a failed mirror
    // leaves this response byte-identical to the pre-mirror behavior.
    //
    // `origin === "mirror"` means we are already serving from S3 — nothing to
    // copy. The two de-dup layers are `shouldEnqueueVideoMirror` (row already
    // mirrored / inside the failure cooldown) and the deterministic jobId in
    // `enqueueVideoMirror`, which collapses concurrent first-plays into one job.
    if (resolution.origin !== "mirror" && shouldEnqueueVideoMirror(row) && isMirrorableSourceUrl(resolution.url)) {
      await enqueueVideoMirror({ videoId: row.id, source, sourceUrl: resolution.url });
    }

    return NextResponse.redirect(resolution.url, {
      status: 302,
      headers: {
        // Never let the browser or an intermediary cache this redirect: the
        // target is either a short-lived signed CDN link that may already have
        // rotated on the next open, or a presigned S3 GET that expires in an
        // hour. Both are per-request; caching either would break playback.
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
