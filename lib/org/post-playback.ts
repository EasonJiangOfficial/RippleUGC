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
 *     "missing-post-url" with no call. A paid attempt that failed in the last
 *     24h answers unavailable with no call (see SPEND BOUND).
 *  5. TIKTOK -> the same shared answer: `preparing` plus one tiktok-api23
 *     mirror job (`strategy: "yt-dlp"`, page URL gated by
 *     `isMirrorableTikTokPageUrl`), the 24h failure cooldown, and the
 *     `retry=1` force path (10/min per person), exactly as inspiration.
 *  6. FACEBOOK / YOUTUBE -> unsupported "no-playable-media-for-<PLATFORM>";
 *     anything else unavailable "no-source-video" / "source-clip-deleted".
 *
 * SPEND BOUND (the owner's "one paid call per post"):
 *  - Instagram, nothing failed yet: at most ONE Looter2 call per post per
 *    `IG_SCRAPE_WINDOW_SEC` (a per-post Redis single-flight, so two coaches,
 *    a double probe, a Retry or a re-open before the mirror lands share one
 *    call; the loser answers `preparing` and polls until the mirror key
 *    appears). Once mirrored, step 3 answers before any paid code runs.
 *  - Instagram, a paid attempt failed inside the last 24h: no call at all.
 *    A failed MIRROR is the worker's `videoMirrorAttemptedAt` stamp
 *    ("instagram-mirror-failed"); a failed FETCH (null, dead, budget
 *    exhausted, off-allowlist URL: no job, so no stamp) is the per-post Redis
 *    marker `igScrapeFailedKey`, 24h ("instagram-scrape-failed"). Only Retry
 *    (`retry=1`) spends here, on TikTok's force rules: the person's 10/min
 *    bucket AND one forced call per POST per `IG_FORCE_WINDOW_SEC` across
 *    every coach, and a forced success enqueues its mirror `{ force: true }`
 *    so the Retry actually produces the S3 copy. Worst case, a post that
 *    fails every time and has someone pressing Retry all day: 144 calls/day,
 *    the same bound as TikTok's forced jobs.
 *  - Every Instagram spend slot fails CLOSED: a Redis outage answers
 *    `preparing` / the terminal reason and never calls Looter2 (the Looter2
 *    daily budget check itself fails open, so it cannot be the guard).
 *  - TikTok: a `preparing` poll re-enqueues onto the SAME deterministic jobId
 *    (lib/queue.ts#videoMirrorJobId, one per post per 24h bucket). That
 *    collapses polls only while the job is waiting or active: a re-add after
 *    a FINISHED job replaces it (addWithoutCorpse), so the guarantee rests on
 *    the worker RECORDING the outcome (the key, or the cooldown stamp) on
 *    PlatformPost, after which the next poll presigns or answers
 *    "tiktok-mirror-failed". An older worker that does not know PLATFORM_POST
 *    records nothing, and then every poll after a finished job is another
 *    paid tiktok-api23 job: deploy the Railway worker before (or with) the
 *    app; that is a requirement, not a preference.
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
import { checkRateLimit, peekRateLimit } from "@/lib/rate-limit";
import { getPlatformVideoUrl } from "@/lib/platform-display";
import type { PlaybackResolution } from "@/lib/inspiration/media-proxy";
import type { RecoverMediaUrlDeps } from "@/lib/inspiration/transcript-recovery";
import {
  FORCE_RETRY_PER_MINUTE,
  playbackResponse,
  type PlaybackRowWithMirror,
} from "@/lib/inspiration/playback-response";
import { MIRROR_FAILURE_COOLDOWN_MS, shouldEnqueueVideoMirror } from "@/lib/inspiration/video-mirror";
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

/**
 * A Retry may buy at most one forced Looter2 call per post per this window:
 * lib/queue.ts#VIDEO_MIRROR_FORCE_BUCKET_MS, TikTok's forced-job width (a
 * literal, not an import, so this module stays clear of the BullMQ module;
 * route.spend.test.ts pins the two equal).
 */
export const IG_FORCE_WINDOW_SEC = 600;

/** A failed Looter2 fetch locks the post out this long, the mirror failure cooldown's width. */
export const IG_SCRAPE_FAILURE_COOLDOWN_SEC = MIRROR_FAILURE_COOLDOWN_MS / 1000;

/** The per-post "a paid Looter2 fetch failed" marker (a 1-entry sliding window). */
export const igScrapeFailedKey = (postId: string) => `org-post-video-scrape-failed:${postId}`;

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

  let forceMirror = false;
  let onResolution: ((resolution: PlaybackResolution) => Promise<void>) | undefined;

  if (String(post.platform).toUpperCase() === "INSTAGRAM") {
    // No post URL: Looter2 cannot be asked, so answer without spending (the
    // same reason string `recoverFreshMediaUrl` would give).
    if (!row.postUrl) {
      return orgPlaybackAnswer({ status: "unsupported", reason: "missing-post-url" }, request.probe);
    }

    // BLOCKED = a paid attempt on this post already failed inside the 24h
    // window: the worker's mirror failed (`videoMirrorAttemptedAt`, the
    // cooldown) or the Looter2 fetch itself failed (the per-post failure
    // marker, below). Re-asking would pay again for an answer we already have.
    // The marker peek fails OPEN on purpose: every spend below sits behind a
    // fail-CLOSED slot, so a Redis error here can never become a paid call.
    const mirrorFailed = !shouldEnqueueVideoMirror(row);
    const scrapeFailed =
      !mirrorFailed &&
      !(
        await peekRateLimit(igScrapeFailedKey(post.id), {
          maxRequests: 1,
          windowSec: IG_SCRAPE_FAILURE_COOLDOWN_SEC,
        })
      ).allowed;

    if (mirrorFailed || scrapeFailed) {
      const blocked = {
        status: "unavailable",
        reason: mirrorFailed ? "instagram-mirror-failed" : "instagram-scrape-failed",
      } as const;
      if (!request.retry) return orgPlaybackAnswer(blocked, request.probe);
      // Retry (TikTok's force rules): the person's own 10/min bucket, then ONE
      // forced Looter2 call per POST per force bucket, shared by every coach.
      // Over either, the honest terminal answer, never a `preparing` nothing
      // is working on.
      const personOk = (
        await checkRateLimit(`org-post-video-mirror-force:${request.userId}`, {
          maxRequests: FORCE_RETRY_PER_MINUTE,
          windowSec: 60,
          failClosed: true,
        })
      ).allowed;
      const postOk =
        personOk &&
        (
          await checkRateLimit(`org-post-video-scrape-force:${post.id}`, {
            maxRequests: 1,
            windowSec: IG_FORCE_WINDOW_SEC,
            failClosed: true,
          })
        ).allowed;
      if (!postOk) return orgPlaybackAnswer(blocked, request.probe);
      // The Retry paid for bytes: make sure they become the S3 copy.
      forceMirror = true;
    } else {
      // Per-POST single flight: one Looter2 call per post per window, shared
      // by every coach and by Retry (nothing has failed yet, so Retry is an
      // ordinary open). The loser is waiting on the winner's mirror job, so it
      // answers `preparing` and the player polls into step 3. Fails CLOSED: a
      // Redis outage must answer, not spend.
      const slot = await checkRateLimit(`org-post-video-scrape:${post.id}`, {
        maxRequests: 1,
        windowSec: IG_SCRAPE_WINDOW_SEC,
        failClosed: true,
      });
      if (!slot.allowed) {
        return orgPlaybackAnswer(
          { status: "preparing", reason: "instagram-mirror-pending" },
          request.probe,
        );
      }
    }

    // Past this point Looter2 is asked. A fetch that yields nothing playable
    // (null, dead, budget exhausted, off-allowlist) enqueues no job, so the
    // worker never stamps the cooldown: record it here, or every new window
    // would pay again.
    onResolution = async (resolution) => {
      if (resolution.status === "playable") return;
      await checkRateLimit(igScrapeFailedKey(post.id), {
        maxRequests: 1,
        windowSec: IG_SCRAPE_FAILURE_COOLDOWN_SEC,
      });
    };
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
    ...(forceMirror ? { forceMirror } : {}),
    ...(onResolution ? { onResolution } : {}),
  });
}
