/**
 * Inline playback of one member post in the coach slideout
 * (GET /api/org/members/[creatorId]/posts/[postId]/play).
 *
 * Owner, 2026-10-24, verbatim: "I should be able to play these videos on
 * ripple, why is this a differnet slideout component I swear theres already a
 * slideout component that shows this for isnpraitoni posts, just use that but
 * wihtout the add to planner thing".
 *
 * Owner decision, 2026-10-25, on the money question, chosen option verbatim:
 * "Yes, fetch and save (Recommended)" = "Your screenshot's post plays. One paid
 * call per post, the first time a coach opens it, within the existing daily
 * caps. Videos a coach opened stay in S3, an exception to your Aug 31 rule that
 * clips don't stay in S3 forever. Needs one additive migration on
 * PlatformPost."
 *
 * RETENTION EXCEPTION (that decision, recorded here because this module is
 * what creates the objects): a mirrored member video lives at
 * `inspiration/videos/PLATFORM_POST/<postId><ext>` and stays in S3. The clip
 * retention sweep (worker/clip-retention-sweep.ts) deletes only
 * `Video.storagePath` (plus its derived Instagram-compat sibling) and
 * `EditRequestAsset.storagePath`, so it never touches these keys, and nothing
 * on this path ever calls `deleteStorageObject`. Only videos a coach actually
 * opened are mirrored; PLATFORM_POST is never warmed
 * (lib/inspiration/video-mirror.ts#WarmableVideoMirrorSource).
 *
 * THE GATE is the post-detail read's, exactly: `requireOrgMemberGate`, then a
 * lens-scoped `findFirst` through `postLensWhere` (lib/org/post-detail.ts). No
 * second copy of either exists here.
 *
 * RESOLUTION, cheapest first. Steps 1-3 and 6 are free; only 4-5 can spend.
 *  1. IMAGE / CAROUSEL -> unsupported "not-a-video" (the slideout shows the
 *     poster and never probes; this answers a stray probe honestly).
 *  2. The posted cut, while it still exists: the Ripple publish path posts
 *     `ScheduledPost.videoId` (never `editedVideo`: "Use this video" moves the
 *     editor's cut INTO `videoId`), reached through `scheduledPostTarget` or,
 *     for a Facebook crosspost, `facebookCrosspostTarget`. The clip retention
 *     sweep deletes those bytes about 7 days after posting and stamps
 *     `Video.clipsDeletedAt`, so a stamped clip is never presigned. Playable
 *     via a 1h presigned GET. Nothing is enqueued while the clip exists.
 *  3. Our own mirror (`PlatformPost.mirroredVideoKey`) -> 1h presign, origin
 *     "mirror". A presign failure answers unavailable; it never falls through
 *     to a paid call.
 *  4. INSTAGRAM -> the inspiration play route's own answer
 *     (lib/inspiration/playback-response.ts, source PLATFORM_POST): a Looter2
 *     single-post re-scrape on the INTERACTIVE budget tier, then one mirror
 *     job. `mediaUrl` is passed as null: `PlatformPost.mediaUrl` is a
 *     THUMBNAIL and is never selected here. The post URL is
 *     `getPlatformVideoUrl` (the stored `permalinkUrl` first; a shortcode id
 *     constructs; a numeric Graph id yields none) -> none is unsupported
 *     "missing-post-url" with no call.
 *  5. TIKTOK -> the same shared answer: `preparing` plus one tiktok-api23
 *     mirror job (`strategy: "yt-dlp"`, page URL gated by
 *     `isMirrorableTikTokPageUrl`), the 24h failure cooldown, and the
 *     `retry=1` force path (10/min per person), exactly as inspiration.
 *  6. FACEBOOK / YOUTUBE -> unsupported "no-playable-media-for-<PLATFORM>";
 *     anything else unavailable "no-source-video" / "source-clip-deleted".
 *
 * SPEND BOUND (the owner's "one paid call per post"):
 *  - Instagram: at most ONE Looter2 call per post per
 *    `IG_SCRAPE_WINDOW_SEC` (a per-post Redis single-flight, so two coaches,
 *    a double probe or a re-open before the mirror lands share one call; the
 *    loser answers `preparing` and polls until the mirror key appears). Once
 *    mirrored, step 3 answers before any paid code runs. Inside the 24h
 *    failure cooldown no call is made ("instagram-mirror-failed"), unless a
 *    person presses Retry (`retry=1`, 10/min per person).
 *  - TikTok: a `preparing` poll re-enqueues onto the SAME deterministic jobId
 *    (lib/queue.ts#videoMirrorJobId, one per post per 24h bucket), so polling
 *    never creates a second paid job; inside the cooldown nothing is enqueued.
 *  - Both run under the existing daily provider caps (Looter2 interactive
 *    tier, tiktok-api23 interactive tier) and the per-person play/probe
 *    buckets on the route.
 *
 * NEVER LOGS A URL: a presign failure logs the post id and a redacted error.
 */
import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";
import { redactLogText } from "@/lib/log-redact";
import { checkRateLimit } from "@/lib/rate-limit";
import { getPlatformVideoUrl } from "@/lib/platform-display";
import type { PlaybackResolution } from "@/lib/inspiration/media-proxy";
import type { RecoverMediaUrlDeps } from "@/lib/inspiration/transcript-recovery";
import {
  FORCE_RETRY_PER_MINUTE,
  playbackResponse,
  type PlaybackRowWithMirror,
} from "@/lib/inspiration/playback-response";
import { shouldEnqueueVideoMirror } from "@/lib/inspiration/video-mirror";
import { fetchInstagramPostViaRapidApi } from "@/lib/scrape/instagram-inspiration";
import { postLensWhere, type OrgMemberGate } from "@/lib/org/post-detail";

const CLIP_SELECT = {
  scheduledPost: {
    select: { video: { select: { storagePath: true, clipsDeletedAt: true } } },
  },
} satisfies Prisma.PostTargetSelect;

/**
 * The playback read's columns. Named, never `*`: no money column, no email,
 * no `accessToken`, no `mediaUrl` (a thumbnail, never a video).
 */
export const PLAYBACK_SELECT = {
  id: true,
  platform: true,
  platformPostId: true,
  permalinkUrl: true,
  mediaType: true,
  mirroredVideoKey: true,
  videoMirrorAttemptedAt: true,
  connectedAccount: { select: { username: true } },
  scheduledPostTarget: { select: CLIP_SELECT },
  facebookCrosspostTarget: { select: CLIP_SELECT },
} satisfies Prisma.PlatformPostSelect;

export type PostForPlayback = Prisma.PlatformPostGetPayload<{
  select: typeof PLAYBACK_SELECT;
}>;

/** The post when it is this creator's and inside the org's display lens, else null (404). */
export async function findPostForPlayback(
  gate: OrgMemberGate,
  creatorId: string,
  postId: string,
): Promise<PostForPlayback | null> {
  return prisma.platformPost.findFirst({
    where: { id: postId, connectedAccount: postLensWhere(gate, creatorId) },
    select: PLAYBACK_SELECT,
  });
}

/**
 * `PlaybackResolution` (lib/inspiration/media-proxy.ts) plus one origin: the
 * post's own published clip.
 */
export type OrgPostPlayback =
  | Exclude<PlaybackResolution, { status: "playable" }>
  | {
      readonly status: "playable";
      readonly url: string;
      readonly origin: Extract<PlaybackResolution, { status: "playable" }>["origin"] | "source-clip";
    };

/** The free resolution, or "the platform has to supply the bytes" (steps 4-5). */
export type FreeOrgPostPlayback = OrgPostPlayback | { readonly status: "from-platform" };

export interface OrgPostPlaybackDeps {
  /** Presign one storage key for GET (default: `createSignedDownloadUrl`, 1h). */
  readonly presign?: (storagePath: string) => Promise<string>;
  /** The Looter2 single-post scrape (default: the INTERACTIVE tier). */
  readonly scrapeInstagramPost?: RecoverMediaUrlDeps["scrapeInstagramPost"];
}

/** Media types that are stills: there is nothing to play. */
const STILL_MEDIA = new Set(["IMAGE", "CAROUSEL", "CAROUSEL_ALBUM"]);

export function isStillMediaType(mediaType: string | null | undefined): boolean {
  return STILL_MEDIA.has((mediaType ?? "").toUpperCase());
}

/** Platforms with no path to playable bytes once the posted clip is gone. */
const NO_RECOVERY = new Set(["FACEBOOK", "YOUTUBE"]);

/** Platforms whose bytes a paid provider can fetch (steps 4-5). */
const FROM_PLATFORM = new Set(["INSTAGRAM", "TIKTOK"]);

/**
 * One Looter2 call per Instagram post per this window. Ten minutes covers the
 * mirror job (seconds when healthy) with a wide margin, and matches the force
 * bucket width in lib/queue.ts#VIDEO_MIRROR_FORCE_BUCKET_MS.
 */
export const IG_SCRAPE_WINDOW_SEC = 600;

async function presignOrUnavailable(
  key: string,
  origin: "source-clip" | "mirror",
  postId: string,
  deps: OrgPostPlaybackDeps,
): Promise<OrgPostPlayback> {
  const presign = deps.presign ?? ((k: string) => createSignedDownloadUrl(k));
  try {
    const url = await presign(key);
    if (url) return { status: "playable", url, origin };
    return { status: "unavailable", reason: "presign-failed" };
  } catch (err) {
    console.warn(
      `[org-post-play] presign (${origin}) failed for post ${postId}: ${redactLogText(
        err instanceof Error ? err.message : String(err),
      )}`,
    );
    return { status: "unavailable", reason: "presign-failed" };
  }
}

/**
 * Steps 1-3 and 6: everything that costs nothing. `from-platform` means the
 * post is an INSTAGRAM or TIKTOK post with no live clip and no mirror yet.
 */
export async function resolveOrgPostPlayback(
  post: PostForPlayback,
  deps: OrgPostPlaybackDeps = {},
): Promise<FreeOrgPostPlayback> {
  if (isStillMediaType(post.mediaType)) {
    return { status: "unsupported", reason: "not-a-video" };
  }

  const platform = String(post.platform).toUpperCase();
  const video =
    post.scheduledPostTarget?.scheduledPost?.video ??
    post.facebookCrosspostTarget?.scheduledPost?.video ??
    null;

  if (video?.storagePath && video.clipsDeletedAt == null) {
    return presignOrUnavailable(video.storagePath, "source-clip", post.id, deps);
  }

  if (post.mirroredVideoKey) {
    return presignOrUnavailable(post.mirroredVideoKey, "mirror", post.id, deps);
  }

  if (FROM_PLATFORM.has(platform)) return { status: "from-platform" };

  if (NO_RECOVERY.has(platform)) {
    return { status: "unsupported", reason: `no-playable-media-for-${platform}` };
  }
  return {
    status: "unavailable",
    reason: video?.storagePath ? "source-clip-deleted" : "no-source-video",
  };
}

/** Every answer can carry, or lead to, a presigned URL: never cache one. */
export const NO_STORE = { "Cache-Control": "private, no-store" } as const;

/** Map a resolution onto the probe contract (200 JSON) or the bare one (302/202/501/503). */
export function orgPlaybackAnswer(resolution: OrgPostPlayback, probe: boolean): NextResponse {
  if (resolution.status === "playable") {
    if (probe) {
      return NextResponse.json(
        { state: "playable", reason: resolution.origin, url: resolution.url },
        { headers: NO_STORE },
      );
    }
    return NextResponse.redirect(resolution.url, { status: 302, headers: NO_STORE });
  }
  if (probe) {
    return NextResponse.json(
      { state: resolution.status, reason: resolution.reason },
      { headers: NO_STORE },
    );
  }
  if (resolution.status === "preparing") {
    return NextResponse.json(
      { state: "preparing", reason: resolution.reason },
      { status: 202, headers: NO_STORE },
    );
  }
  if (resolution.status === "unsupported") {
    return NextResponse.json(
      { error: "Playback not supported for this post", reason: resolution.reason },
      { status: 501, headers: NO_STORE },
    );
  }
  return NextResponse.json(
    { error: "Playback temporarily unavailable", reason: resolution.reason },
    { status: 503, headers: NO_STORE },
  );
}

/** The row the shared answer resolves: never `mediaUrl`, never the mirror key (step 3 owns it). */
export function platformPostPlaybackRow(post: PostForPlayback): PlaybackRowWithMirror {
  return {
    id: post.id,
    platform: String(post.platform),
    postUrl: getPlatformVideoUrl(
      String(post.platform),
      post.platformPostId,
      post.connectedAccount?.username ?? "",
      post.permalinkUrl,
    ),
    mediaUrl: null,
    platformVideoId: post.platformPostId,
    mirroredVideoKey: null,
    videoMirrorAttemptedAt: post.videoMirrorAttemptedAt,
  };
}

const interactiveInstagramScrape: NonNullable<RecoverMediaUrlDeps["scrapeInstagramPost"]> = async (
  postUrl,
) => {
  const result = await fetchInstagramPostViaRapidApi(postUrl, { tier: "interactive" });
  return result ? { mediaUrl: result.mediaUrl } : null;
};

export interface OrgPlaybackRequest {
  /** The signed-in person (`gate.userId`), for the force bucket. */
  readonly userId: string;
  readonly probe: boolean;
  /** `retry=1`: the player's Retry button (first probe of the retry only). */
  readonly retry: boolean;
}

/**
 * The whole answer for one post: the free steps, then (Instagram / TikTok
 * only) the spend-bounded platform fetch through the shared play answer.
 */
export async function playOrgPost(
  post: PostForPlayback,
  request: OrgPlaybackRequest,
  deps: OrgPostPlaybackDeps = {},
): Promise<NextResponse> {
  const free = await resolveOrgPostPlayback(post, deps);
  if (free.status !== "from-platform") return orgPlaybackAnswer(free, request.probe);

  const row = platformPostPlaybackRow(post);

  if (String(post.platform).toUpperCase() === "INSTAGRAM") {
    // No post URL: Looter2 cannot be asked, so answer without spending (the
    // same reason string `recoverFreshMediaUrl` would give).
    if (!row.postUrl) {
      return orgPlaybackAnswer({ status: "unsupported", reason: "missing-post-url" }, request.probe);
    }
    // An explicit Retry may spend once more, on the person's own 10/min
    // bucket (the TikTok force path's bucket and number).
    const forced =
      request.retry &&
      (
        await checkRateLimit(`org-post-video-mirror-force:${request.userId}`, {
          maxRequests: FORCE_RETRY_PER_MINUTE,
          windowSec: 60,
        })
      ).allowed;
    if (!forced) {
      // A mirror of this post failed inside the 24h cooldown: re-scraping
      // would pay again for a copy the worker could not make.
      if (!shouldEnqueueVideoMirror(row)) {
        return orgPlaybackAnswer(
          { status: "unavailable", reason: "instagram-mirror-failed" },
          request.probe,
        );
      }
      // Per-POST single flight: one Looter2 call per post per window, shared
      // by every coach. The loser is waiting on the winner's mirror job, so
      // it answers `preparing` and the player polls into step 3.
      const slot = await checkRateLimit(`org-post-video-scrape:${post.id}`, {
        maxRequests: 1,
        windowSec: IG_SCRAPE_WINDOW_SEC,
      });
      if (!slot.allowed) {
        return orgPlaybackAnswer(
          { status: "preparing", reason: "instagram-mirror-pending" },
          request.probe,
        );
      }
    }
  }

  return playbackResponse({
    source: "PLATFORM_POST",
    row,
    userId: request.userId,
    probe: request.probe,
    retry: request.retry,
    rateKeyPrefix: "org-post",
    // Never cache back onto the row: PlatformPost.mediaUrl is the thumbnail.
    resolveDeps: {
      recoveryDeps: { scrapeInstagramPost: deps.scrapeInstagramPost ?? interactiveInstagramScrape },
      ...(deps.presign ? { presignMirroredVideo: deps.presign } : {}),
    },
    headers: NO_STORE,
  });
}
