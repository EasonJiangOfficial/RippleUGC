/**
 * The play-route answer for one resolved mirrorable row: resolve, then
 * playable (+ the lazy mirror enqueue), preparing (TikTok enqueue, the 24h
 * cooldown and the `retry=1` force path), then the terminal answers.
 *
 * A PURE MOVE of app/api/inspiration/video/[id]/play/route.ts's response half
 * (that route's module doc carries the full reasoning for every branch, and
 * its two suites, `__tests__/route.test.ts` and
 * __tests__/api/inspiration-video-play-mirror.test.ts, still drive it through
 * that route unedited). Moved so the coach slideout's member-post play route
 * (lib/org/post-playback.ts, source `PLATFORM_POST`) runs the SAME spend
 * rules instead of a copy that drifts:
 *   - a mirror is enqueued only while `shouldEnqueueVideoMirror(row)` is true
 *     (never mirrored, or past the 24h failure cooldown), and the jobId in
 *     `enqueueVideoMirror` is deterministic per (source, id, 24h bucket), so a
 *     burst or a polling loop collapses onto ONE job;
 *   - inside the cooldown a TikTok row answers `unavailable` /
 *     "tiktok-mirror-failed" instead of paying again;
 *   - `retry=1` overrides the cooldown at most `FORCE_RETRY_PER_MINUTE` times
 *     a minute per person, and forced jobs collapse per 10-minute bucket.
 *
 * Parameterised only where the two callers differ: the `source` table, who is
 * asking (`userId`, for the force bucket `${rateKeyPrefix}-video-mirror-force`),
 * whether a refreshed media URL is cached back on the row (`persistMediaUrl`:
 * the inspiration tables yes, PlatformPost never, its `mediaUrl` is a
 * thumbnail), resolver seams (`resolveDeps`, e.g. the Looter2 tier), and extra
 * headers on every answer (the org route marks all of them no-store).
 *
 * Never logs a URL: the one log line names the source and row id.
 */
import { NextResponse } from "next/server";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  resolvePlayableVideoUrl,
  type PlaybackRow,
  type PlaybackResolution,
  type ResolvePlaybackDeps,
} from "@/lib/inspiration/media-proxy";
import { enqueueVideoMirror } from "@/lib/queue";
import {
  shouldEnqueueVideoMirror,
  isMirrorableSourceUrl,
  isMirrorableTikTokPageUrl,
  type VideoMirrorSource,
  type VideoMirrorState,
} from "@/lib/inspiration/video-mirror";

/** Row shape the answer needs: playback inputs plus the mirror bookkeeping. */
export type PlaybackRowWithMirror = PlaybackRow & VideoMirrorState;

/** Explicit Retry overrides of the failure cooldown, per person per minute. */
export const FORCE_RETRY_PER_MINUTE = 10;

/** The exact JSON body every `?probe=1` request answers with, regardless of
 *  which of the four PlaybackResolution states was resolved. Always 200. */
export interface ProbeBody {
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

export interface PlaybackResponseInput {
  /** The table `row` lives in; also the mirror job's `source`. */
  readonly source: VideoMirrorSource;
  readonly row: PlaybackRowWithMirror;
  /** The signed-in person, for the force-retry bucket (interpolated as-is). */
  readonly userId: string | null;
  /** `?probe=1`: always 200 JSON instead of 302 / 202 / 501 / 503. */
  readonly probe: boolean;
  /** `?retry=1`: the Retry button, allowed to override the failure cooldown. */
  readonly retry: boolean;
  /** Force bucket key = `${rateKeyPrefix}-video-mirror-force:${userId}`. */
  readonly rateKeyPrefix: string;
  /** Best-effort cache of a refreshed media URL on the row (omit to never write). */
  readonly persistMediaUrl?: (id: string, mediaUrl: string) => Promise<void>;
  /** Resolver seams other than `persistMediaUrl` (e.g. the Looter2 tier). */
  readonly resolveDeps?: Omit<ResolvePlaybackDeps, "persistMediaUrl">;
  /** Extra headers on every answer (the redirect always carries no-store). */
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * The caller already spent a Retry override on this request (the org route's
   * Instagram force path): a playable non-mirror answer enqueues its mirror
   * with `{ force: true }` even inside the failure cooldown, so the paid fetch
   * the Retry bought actually produces the S3 copy. Omitted by the inspiration
   * route, whose playable branch is then exactly the pre-move one.
   */
  readonly forceMirror?: boolean;
  /** Observe the resolution before any answer is built (the org route records a failed paid fetch). */
  readonly onResolution?: (resolution: PlaybackResolution) => Promise<void>;
}

/**
 * The play answer for one row, with every side effect (the lazy mirror
 * enqueue, the TikTok job, the Retry force bucket) already done but no HTTP
 * response built. Split out of {@link playbackResponse} (2026-10-29) so the
 * coach route (lib/org/post-playback.ts) can try one copy of a video, see that
 * it cannot play, and try the next copy before answering. `playbackResponse`
 * is exactly `playbackAnswerResponse(await resolvePlaybackAnswer(input))`, so
 * the inspiration route's answers are unchanged.
 */
export type PlaybackAnswer =
  | { readonly status: "playable"; readonly url: string; readonly origin: string }
  | { readonly status: "preparing" | "unsupported" | "unavailable"; readonly reason: string };

export async function resolvePlaybackAnswer(input: PlaybackResponseInput): Promise<PlaybackAnswer> {
  const { source, row, userId, rateKeyPrefix, persistMediaUrl, resolveDeps } = input;

  const resolution = await resolvePlayableVideoUrl(row, {
    ...resolveDeps,
    ...(persistMediaUrl ? { persistMediaUrl } : {}),
  });
  if (input.onResolution) await input.onResolution(resolution);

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
    // `forceMirror` (a Retry the caller already bounded) skips only the
    // cooldown predicate, onto the forced 10-minute jobId namespace.
    if (resolution.origin !== "mirror" && isMirrorableSourceUrl(resolution.url)) {
      if (input.forceMirror) {
        await enqueueVideoMirror({ videoId: row.id, source, sourceUrl: resolution.url }, { force: true });
      } else if (shouldEnqueueVideoMirror(row)) {
        await enqueueVideoMirror({ videoId: row.id, source, sourceUrl: resolution.url });
      }
    }
    return { status: "playable", url: resolution.url, origin: resolution.origin };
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
    // worker rejected it as `missing-source`. The honest answer is available
    // immediately, so give it immediately.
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
      return {
        status: "unavailable",
        reason: row.postUrl ? "unmirrorable-post-url" : "missing-post-url",
      };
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
    if (input.retry && !shouldEnqueueVideoMirror(row)) {
      const forceRl = await checkRateLimit(`${rateKeyPrefix}-video-mirror-force:${userId}`, {
        maxRequests: FORCE_RETRY_PER_MINUTE,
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
        return { status: "preparing", reason: "tiktok-mirror-pending" };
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
      return { status: "preparing", reason: resolution.reason };
    }

    // shouldEnqueueVideoMirror() is false: a previous mirror attempt already
    // failed and we're still inside MIRROR_FAILURE_COOLDOWN_MS (24h). Report
    // this honestly as a terminal failure rather than `preparing` again —
    // otherwise a deleted/geo-blocked/400 TikTok post would poll forever.
    return { status: "unavailable", reason: "tiktok-mirror-failed" };
  }

  return { status: resolution.status, reason: resolution.reason };
}

/**
 * The HTTP shape of one {@link PlaybackAnswer}: `probe=1` is always 200 JSON
 * ({@link ProbeBody}); bare is a 302 to the bytes (never cached), 202
 * preparing, 501 unsupported, 503 unavailable.
 */
export function playbackAnswerResponse(
  answer: PlaybackAnswer,
  opts: { readonly probe: boolean; readonly headers?: Readonly<Record<string, string>> },
): NextResponse {
  const { probe, headers } = opts;
  const json = (body: unknown, init: { status?: number } = {}) =>
    headers ? NextResponse.json(body, { ...init, headers }) : NextResponse.json(body, init);

  if (answer.status === "playable") {
    if (probe) {
      return json(
        {
          state: "playable",
          reason: answer.origin,
          url: answer.url,
        } satisfies ProbeBody,
      );
    }
    return NextResponse.redirect(answer.url, {
      status: 302,
      headers: {
        ...headers,
        // Never let the browser or an intermediary cache this redirect: the
        // target is either a short-lived signed CDN link that may already have
        // rotated on the next open, or a presigned S3 GET that expires in an
        // hour. Both are per-request; caching either would break playback.
        "Cache-Control": "private, no-store",
      },
    });
  }

  if (probe) {
    return json({ state: answer.status, reason: answer.reason } satisfies ProbeBody);
  }
  if (answer.status === "preparing") {
    return json({ state: "preparing", reason: answer.reason }, { status: 202 });
  }
  if (answer.status === "unsupported") {
    return json(
      { error: "Playback not supported for this video", reason: answer.reason },
      { status: 501 },
    );
  }
  return json(
    { error: "Playback temporarily unavailable", reason: answer.reason },
    { status: 503 },
  );
}

export async function playbackResponse(input: PlaybackResponseInput): Promise<NextResponse> {
  return playbackAnswerResponse(await resolvePlaybackAnswer(input), {
    probe: input.probe,
    headers: input.headers,
  });
}
