/**
 * GET /api/inspiration/video/[id]/play?source=<TREND_VIDEO|PUBLIC_CREATOR_VIDEO|TRENDING_FORMAT_EXAMPLE>[&probe=1]
 *
 * Server-side resolve+redirect for inline playback of a trending/popular
 * inspiration video, reached from two surfaces via InlineVideoPlayer: the
 * "Add to Auto Poster" slide-out (components/inspiration/
 * AddToPlannerSlideout.tsx, any platform) and the browse-only Popular
 * Creators / Trending Formats video preview slide-out (VideoPreviewSlideout).
 * The owner's ask is that videos play ON RippleUGC wherever that's possible,
 * TikTok included — this route resolves a playable URL when it can and
 * otherwise answers a non-2xx status that the caller (InlineVideoPlayer)
 * degrades to a poster + retry (or "preparing…") state. For an INSTAGRAM
 * video opened via VideoPreviewSlideout, an `unavailable` degraded state also
 * offers an "Open on Instagram" fallback link (owner's follow-up ruling: a
 * playback failure must not be a dead end) — see InlineVideoPlayer.tsx's doc
 * comment. AddToPlannerSlideout's call site doesn't opt into that fallback.
 *
 * A raw stored `mediaUrl` can't be handed to a <video> tag directly: Instagram
 * CDN URLs are signed and expire within hours, and TikTok's stored `mediaUrl`
 * (when present at all) is a byte-for-byte copy of the page URL, not media
 * (see lib/inspiration/media-proxy.ts's module doc for the full data-driven
 * writeup). So this route resolves a fresh URL close to request time —
 * reusing the stored value when it's still alive (Instagram), falling back to
 * the same single-post RapidAPI re-scrape transcript recovery already uses
 * (Instagram), or serving our own S3 mirror (any platform, see below) — and
 * REDIRECTS to it (302), rather than proxying bytes:
 *   - a byte-proxy would need to reimplement HTTP Range/206 support for video
 *     scrubbing, which a redirect gets for free from the origin CDN / S3;
 *   - it mirrors the already-accepted pattern in
 *     lib/planner/reference-video.ts#deriveEmbed's `mp4` case, which also
 *     points a <video src> straight at a raw signed CDN URL.
 *
 * LAZY MIRROR ON FIRST PLAY — INSTAGRAM. Because the stored CDN URL is nearly
 * always dead by the time anyone clicks (see media-proxy.ts's production
 * sample), the re-scrape fallback was firing on MOST play clicks — one paid
 * RapidAPI call each, and again the next day for the same video. So on any
 * Instagram play that resolves to an EXPIRING url, this route enqueues one
 * background job to copy the bytes into our own S3 bucket
 * (lib/inspiration/video-mirror.ts, worker/video-mirror.ts). Every later play
 * of that video resolves from S3 instead — free, durable, and still a 302 so
 * Range/seeking keeps working. The enqueue is a pure side-effect: it never
 * throws, never blocks the redirect on a download, and if the mirror never
 * succeeds this route behaves exactly as it did before.
 *
 * LAZY MIRROR ON FIRST PLAY — TIKTOK. TikTok has no stored-URL fast path and
 * no re-scrape at all — the S3 mirror is its ONLY route to playable bytes
 * (see media-proxy.ts's module doc). A plain `fetch()` of TikTok's own
 * CDN-listed play address 403s (Akamai edge ACL, no proxy involved), but
 * tiktok-api23's RapidAPI `/api/download/video` endpoint resolves a
 * DIFFERENT, directly-fetchable url for the same bytes — no proxy, no
 * subprocess (empirically proven 2026-07-25; see
 * lib/scrape/tiktok-inspiration.ts#resolveTikTokPlayableUrl). So when
 * `resolvePlayableVideoUrl` answers `preparing` (TikTok, no mirror key yet),
 * this route enqueues a `strategy: "yt-dlp"` mirror job carrying
 * `row.postUrl` as `pageUrl` (see lib/queue.ts#VideoMirrorJobData — the wire
 * value is a legacy name; the worker resolves via RapidAPI, not yt-dlp) and
 * answers 202 rather than redirecting — the caller polls `?probe=1` until
 * the worker finishes and the NEXT resolution hits step 0's mirror instead.
 *
 * HONEST TERMINAL STATE — no infinite "preparing". `preparing` on its own
 * doesn't distinguish "never tried" from "tried and failed" — TikTok posts do
 * get deleted or geo-blocked, and `resolvePlayableVideoUrl` has no visibility
 * into `videoMirrorAttemptedAt` (it only sees `mirroredVideoKey`). This route
 * makes that call: `shouldEnqueueVideoMirror(row)` FALSE on a `preparing`
 * result means a previous mirror attempt already failed and we're still
 * inside `MIRROR_FAILURE_COOLDOWN_MS` (24h) — so instead of enqueuing another
 * doomed job and reporting `preparing` forever, this route reports
 * `unavailable` / `"tiktok-mirror-failed"`. A deleted/400 TikTok post
 * therefore reaches a real dead end (poster + no infinite spinner) instead of
 * polling forever.
 *
 * ...WITH ONE ESCAPE HATCH: `retry=1`. A dead end that lasts 24h is honest
 * only if the failure really was permanent, and measurement says it usually is
 * not — the dominant cause is a TRANSIENT tiktok-api23 204 (2026-07-26: 5 of 6
 * posts whose resolve failed resolved fine within the next minute). So an
 * explicit human "Retry" (InlineVideoPlayer's button) overrides the cooldown
 * once per force-bucket, enqueuing a fresh mirror under a separate jobId
 * namespace (`lib/queue.ts#videoMirrorJobId`'s `force` option — the
 * cooldown-bucketed id would otherwise be a silent no-op) and answering
 * `preparing` again. Bounded by its own 10/min rate-limit bucket so it can
 * never become a RapidAPI budget hole.
 *
 * PROBE MODE (`?probe=1`) — added for the inline `<video>` player
 * (components/inspiration/InlineVideoPlayer.tsx), which now needs to poll
 * "is it ready yet" for a `preparing` TikTok row without repeatedly demanding
 * a redirect. `probe=1` runs the EXACT SAME resolution as the normal path (so
 * it can never re-scrape Instagram more aggressively — see the rate-limit
 * comment below) but always answers 200 JSON
 * `{ state: "playable"|"preparing"|"unavailable"|"unsupported", reason }`
 * instead of a redirect/202/501/503, so the client never has to special-case
 * a non-2xx response just to read a status off a poll.
 *
 * Auth matches the sibling "Get transcript" action on the same slide-out
 * (`/api/transcribe`) and `/api/thumbnail`: session-gated, not Pro-gated —
 * this is read access to already-public inspiration content, not a paid
 * feature.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireReferenceVideoViewer } from "@/lib/inspiration/reference-video-access";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  resolvePlayableVideoUrl,
  type PlaybackRow,
  type PlaybackResolution,
} from "@/lib/inspiration/media-proxy";
import { enqueueVideoMirror } from "@/lib/queue";
import {
  shouldEnqueueVideoMirror,
  isMirrorableSourceUrl,
  isMirrorableTikTokPageUrl,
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

/** The exact JSON body every `?probe=1` request answers with, regardless of
 *  which of the four PlaybackResolution states was resolved. Always 200. */
interface ProbeBody {
  readonly state: PlaybackResolution["status"];
  readonly reason: string;
  /**
   * The resolved playable URL — present ONLY when `state === "playable"`.
   *
   * Added 2026-07-26 to delete a whole round trip from every play. The probe
   * had already resolved a real playable URL (a presigned S3 GET, or a live CDN
   * link) and then threw it away; the client reacted by pointing
   * `<video src>` at THIS SAME ROUTE minus `probe=1`, which re-ran
   * requireSession + a second rate-limit EVAL + a second Prisma findUnique + a
   * fresh presign purely to 302 to a URL the previous request already held.
   *
   * This is NOT a new disclosure: the 302 hands that exact URL to that exact
   * browser one request later, so the client's capability is unchanged — only
   * the number of hops is. It also fixes SCRUBBING: the redirect is
   * `private, no-store`, so the browser could not cache it and re-entered this
   * route (session + rate limit + DB read + presign) on every media Range
   * request during a seek, which is what made the 60/min play bucket reachable
   * at all. Pointing `<video>` straight at the origin sends Range where it
   * belongs.
   */
  readonly url?: string;
}

export async function GET(req: NextRequest, { params }: Params) {
  // ⬅️ WAS `requireSession()` (2026-09-03) — see the insights sibling for the
  // full note. Playback resolves an inspiration-corpus row and can trigger a
  // PAID RapidAPI re-scrape on a cache miss, so leaving it session-only after
  // the library moved to PRO would have let a LITE account spend provider
  // budget on a library it can no longer open. `userId` still comes back from
  // the guard, so both rate-limit buckets below are unchanged.
  const { userId, error } = await requireReferenceVideoViewer();
  if (error) return error;

  const probe = req.nextUrl.searchParams.get("probe") === "1";

  // Two separate rate-limit buckets sharing the same underlying cost model:
  // both paths run the identical `resolvePlayableVideoUrl`, so probing cannot
  // trigger a paid Instagram RapidAPI re-scrape any more often than clicking
  // play directly would. What differs is call VOLUME, not call cost — the
  // inline player (InlineVideoPlayer.tsx) polls `?probe=1` on a ramp (600ms
  // rising to 3s, 23 polls across ~58s — see its POLL_SCHEDULE_MS) while a
  // TikTok row is `preparing`, which a 60/min budget shared with
  // the redirect path would exhaust well before the mirror finishes. That
  // polling loop only continues while the state stays `preparing`, and
  // `preparing` is TikTok-only and NEVER hits RapidAPI (no Instagram row can
  // ever resolve to `preparing` — see media-proxy.ts) — so in practice an
  // Instagram probe resolves once (playable/unavailable) and the polling loop
  // stops immediately; the higher ceiling only ever gets exercised by the
  // cheap TikTok DB-read-plus-presign path it was designed for.
  const rl = probe
    ? await checkRateLimit(`inspiration-video-probe:${userId}`, {
        maxRequests: 240,
        windowSec: 60,
      })
    : await checkRateLimit(`inspiration-video-play:${userId}`, {
        // Playback is a heavier action than a thumbnail fetch (it can trigger
        // a paid RapidAPI re-scrape on a cache miss) but is opened far less
        // often per page view than thumbnails — 60/min comfortably covers a
        // user clicking through many slide-outs while still bounding
        // worst-case scrape spend.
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

    if (probe) {
      return NextResponse.json(
        {
          state: "playable",
          reason: resolution.origin,
          url: resolution.url,
        } satisfies ProbeBody,
      );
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

  if (resolution.status === "preparing") {
    // TikTok, no mirror yet (see media-proxy.ts's module doc — this is
    // TikTok's ONLY path to playable bytes). `shouldEnqueueVideoMirror` is the
    // SAME dedup predicate the playable branch above uses for Instagram: it
    // is false only when a PRIOR attempt already failed and we're still
    // inside the 24h cooldown, which is exactly the "don't retry a
    // deleted/400 post forever" signal this route needs.
    // A mirror job is worthless without a page url to resolve against, and
    // enqueuing one anyway would cost the user the full 60s poll before the
    // worker rejected it as `missing-source`. `postUrl` is non-nullable in all
    // three source tables today, so this is defense-in-depth against a future
    // schema change rather than a live path — but the honest answer is
    // available immediately, so give it immediately.
    //
    // The url is ALSO host-gated here, mirroring the `isMirrorableSourceUrl`
    // check the Instagram branch above applies before enqueuing: `pageUrl`
    // becomes the `url` query param to tiktok-api23's RapidAPI
    // `/api/download/video` resolve endpoint on the worker, so it must
    // already be a real tiktok.com post url before it ever reaches Redis.
    // The worker re-validates at the point of use too — a job payload
    // crosses Redis in between — but a bad row must never become a job in
    // the first place.
    if (!row.postUrl || !isMirrorableTikTokPageUrl(row.postUrl)) {
      const body = {
        state: "unavailable",
        reason: row.postUrl ? "unmirrorable-post-url" : "missing-post-url",
      } as const;
      return probe
        ? NextResponse.json(body satisfies ProbeBody)
        : NextResponse.json(
            { error: "Playback temporarily unavailable", reason: body.reason },
            { status: 503 },
          );
    }

    // `retry=1` — the user pressed Retry on a `tiktok-mirror-failed` panel.
    //
    // Without this the button was a LIE. `shouldEnqueueVideoMirror` stays false
    // for the whole 24h `MIRROR_FAILURE_COOLDOWN_MS`, so Retry re-probed, got
    // the same `unavailable` / `tiktok-mirror-failed` answer, and rendered the
    // identical panel — for a full day, on a failure whose dominant cause is a
    // TRANSIENT tiktok-api23 204 (measured 2026-07-26: 5 of 6 posts that failed
    // a resolve resolved successfully within the next minute). An explicit
    // human "try this again" is exactly the signal the cooldown cannot see, so
    // it overrides it.
    //
    // Bounded three ways so it can never become a budget hole: it costs its own
    // narrow rate-limit bucket (below), repeated clicks inside
    // VIDEO_MIRROR_FORCE_BUCKET_MS collapse onto one deterministic jobId, and
    // the resolve itself still runs under `ensureTikTokApi23Budget`.
    const forceRetry = req.nextUrl.searchParams.get("retry") === "1";
    if (forceRetry && !shouldEnqueueVideoMirror(row)) {
      const forceRl = await checkRateLimit(`inspiration-video-mirror-force:${userId}`, {
        maxRequests: 10,
        windowSec: 60,
      });
      if (forceRl.allowed) {
        await enqueueVideoMirror(
          {
            videoId: row.id,
            source,
            pageUrl: row.postUrl,
            strategy: "yt-dlp",
          },
          { force: true },
        );
        const body = { state: "preparing", reason: "tiktok-mirror-pending" } as const;
        return probe
          ? NextResponse.json(body satisfies ProbeBody)
          : NextResponse.json(body, { status: 202 });
      }
      // Over the force budget: fall through to the honest terminal answer
      // below rather than inventing a `preparing` state nothing is working on.
    }

    if (shouldEnqueueVideoMirror(row)) {
      // The return value is deliberately OBSERVED rather than discarded.
      // `enqueueVideoMirror` never throws (by design — see its doc), so a
      // dropped job used to be indistinguishable from a queued one right here:
      // this branch answered `preparing` either way and the client polled for
      // 58 s regardless. Logging the false case is what makes "the user saw
      // Preparing but nothing was ever working on it" a greppable event
      // instead of an inference. Still NOT an error to the caller: a mirror we
      // could not queue is retried on the very next play (no
      // `videoMirrorAttemptedAt` is stamped), so failing the request would
      // turn a recoverable side-effect miss into a user-visible outage.
      const queued = await enqueueVideoMirror({
        videoId: row.id,
        source,
        // TikTok has no CDN url to hand the worker (see module doc) — only
        // the page url, which the worker exchanges for a directly-fetchable
        // CDN url via tiktok-api23's RapidAPI `/api/download/video` endpoint
        // (lib/inspiration/video-mirror.ts#mirrorTikTokVideoToStorage).
        pageUrl: row.postUrl,
        // Wire value is a legacy name kept for backward compat with in-flight
        // Redis jobs — nothing on this path spawns yt-dlp any more.
        strategy: "yt-dlp",
      });

      if (!queued) {
        console.warn(
          `[video-mirror] play route could NOT confirm a mirror job for ${source}/${row.id} — answering "preparing" anyway, but this play has nothing working on it`,
        );
      }

      if (probe) {
        return NextResponse.json(
          { state: "preparing", reason: resolution.reason } satisfies ProbeBody,
        );
      }
      return NextResponse.json(
        { state: "preparing", reason: resolution.reason },
        { status: 202 },
      );
    }

    // shouldEnqueueVideoMirror() is false: a previous mirror attempt already
    // failed and we're still inside MIRROR_FAILURE_COOLDOWN_MS (24h). Report
    // this honestly as a terminal failure rather than `preparing` again —
    // otherwise a deleted/geo-blocked/400 TikTok post would poll forever.
    if (probe) {
      return NextResponse.json(
        { state: "unavailable", reason: "tiktok-mirror-failed" } satisfies ProbeBody,
      );
    }
    return NextResponse.json(
      { error: "Playback temporarily unavailable", reason: "tiktok-mirror-failed" },
      { status: 503 },
    );
  }

  if (resolution.status === "unsupported") {
    if (probe) {
      return NextResponse.json(
        { state: "unsupported", reason: resolution.reason } satisfies ProbeBody,
      );
    }
    return NextResponse.json(
      { error: "Playback not supported for this video", reason: resolution.reason },
      { status: 501 },
    );
  }

  if (probe) {
    return NextResponse.json(
      { state: "unavailable", reason: resolution.reason } satisfies ProbeBody,
    );
  }
  return NextResponse.json(
    { error: "Playback temporarily unavailable", reason: resolution.reason },
    { status: 503 },
  );
}
