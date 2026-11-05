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
 * Owner report, 2026-10-29, verbatim: "sometimes on the creator page from the
 * community side, when I look at my creators, it doesn't allow me to play the
 * video." The Videos card opens a video's most-viewed copy, which is often the
 * Facebook one, and Facebook has no path to bytes; so the answer now comes
 * from whichever copy of the SAME video can play (SIBLING FALLBACK below).
 *
 * RETENTION EXCEPTION (that decision, recorded here because this module is
 * what creates the objects): a mirrored member video lives at
 * `inspiration/videos/PLATFORM_POST/<postId><ext>` and stays in S3. The clip
 * retention sweep (worker/clip-retention-sweep.ts) deletes only
 * `Video.storagePath` (plus its derived Instagram-compat sibling) and
 * `EditRequestAsset.storagePath`, so it never touches these keys, and nothing
 * on this path ever calls `deleteStorageObject`.
 *
 * WARMED AHEAD OF THE CLICK (owner, 2026-11-04, verbatim: "also the videso
 * never load for when I hit on the vids, if theyre scraped why are they not
 * automatically downloaded"). This REPLACES the 2026-10-25 "only videos a
 * coach actually opened are mirrored" rule. The `member-video-warm` cron
 * (lib/inspiration/member-video-warm.ts, scrape role, every 15 min) reads
 * each roster member's recent video through THIS module's
 * `findSiblingCopiesForPlayback`, once per org lens that can see it, and
 * mirrors ONE copy when a lens has no playable copy yet (TikTok first, else
 * Instagram via a BULK-tier Looter2 call), on the warm mirror pool. A
 * Ripple-published video's live clip is copied to the mirror key (free)
 * before the clip retention sweep deletes it. Measured 2026-11-04: a TikTok
 * click waited 6-25 s on `tiktok-mirror-pending`, and many were abandoned
 * after 2-4 polls. Spend: `MEMBER_VIDEO_WARM_DAILY_MAX` (default 300) paid
 * warms per UTC day, fleet-wide, fail-closed on Redis; tiktok-api23 "warm"
 * tier and Looter2 "bulk" tier only, so a warm never spends a click's
 * interactive headroom. A warm failure never stamps `videoMirrorAttemptedAt`,
 * so it never adds a lockout to the click path below. Once one copy is
 * mirrored, SIBLING FALLBACK step a plays it for every copy, Facebook and
 * YouTube included.
 *
 * THE GATE is the post-detail read's, exactly: `requireOrgMemberGate`, then a
 * lens-scoped `findFirst` through `postLensWhere` (lib/org/post-detail.ts). No
 * second copy of either exists here. The sibling read is that file's
 * `loadSameVideoRows` + `openedVideoGroup` (the slideout's own group, the
 * brand's marked-irrelevant copies dropped exactly as there), and the
 * playback rows are re-read through the same lens: a copy outside the lens is
 * never played.
 *
 * RESOLUTION for ONE copy, cheapest first. Steps 1-3 and 6 are free; only 4-5
 * can spend.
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
 *     "missing-post-url" with no call. See SPEND BOUND for the lockouts.
 *  5. TIKTOK -> the same shared answer: `preparing` plus one tiktok-api23
 *     mirror job (`strategy: "yt-dlp"`, page URL gated by
 *     `isMirrorableTikTokPageUrl`), the 24h failure cooldown, and the
 *     `retry=1` force path (10/min per person), exactly as inspiration.
 *  6. FACEBOOK / YOUTUBE -> unsupported "no-playable-media-for-<PLATFORM>";
 *     anything else unavailable "no-source-video" / "source-clip-deleted".
 *
 * SIBLING FALLBACK (owner 2026-10-29). When the opened copy has no bytes of
 * its own (steps 2-3), the request walks the video's other copies:
 *  a. FREE, every copy: its live Ripple clip, else its mirror. Any presign
 *     failure on the way still never leads to a paid call.
 *  b. TIKTOK copies (step 5): the first `preparing` / playable answer wins.
 *  c. INSTAGRAM copies (step 4), each on its OWN per-post guards.
 * One candidate per clip in b-c (a rail or provider duplicate is the same
 * post), and at most ONE paid attempt per request: the first copy that
 * actually reaches Looter2 answers, whatever it yields. With nothing playable,
 * the opened copy's own answer stands unless it is a dead end (unsupported)
 * and a sibling's is retryable, in which case that one is answered so Retry
 * (`retry=1`) can reach it. The probe JSON names the copy that answered as
 * `playedPostId` when it is not the opened one.
 *
 * SPEND BOUND (the owner's "one paid call per post"), per Instagram post id:
 *  - Nothing failed yet: at most ONE Looter2 call per `IG_SCRAPE_WINDOW_SEC`
 *    (a per-post Redis single flight, so two coaches, a double probe, a Retry
 *    or a re-open before the mirror lands share one call; the loser answers
 *    `preparing` and polls until the mirror key appears). Once mirrored, step
 *    3 answers before any paid code runs.
 *  - A paid attempt failed: no call until the lockout ends. A failed MIRROR is
 *    the worker's `videoMirrorAttemptedAt` stamp, 24h
 *    ("instagram-mirror-failed"). A failed FETCH enqueues no job, so it is
 *    recorded here: a DEFINITE failure (the post positively has no video: a
 *    permanent provider error, no media, an off-allowlist URL) locks for
 *    `IG_SCRAPE_FAILURE_COOLDOWN_SEC` (24h); a TRANSIENT one (an ambiguous
 *    null, a timeout, a 429, our daily budget) for
 *    `IG_SCRAPE_TRANSIENT_COOLDOWN_SEC` (1h). Both answer
 *    "instagram-scrape-failed". Until 2026-10-29 every failure locked for 24h,
 *    so one budget-exhausted minute made each post opened in it unplayable for
 *    a day, with no log line and no DB row to show for it.
 *  - Retry (`retry=1`) may override a lockout on TikTok's force rules: the
 *    person's 10/min bucket AND one forced call per POST per
 *    `IG_FORCE_WINDOW_SEC`, and a forced success enqueues its mirror
 *    `{ force: true }` so the Retry produces the S3 copy.
 *  - Over all of that, a hard ceiling: `IG_SCRAPE_DAILY_MAX` (24) Looter2
 *    calls per post per rolling 24h, opens and Retries together
 *    ("instagram-scrape-capped" past it). route.spend.test.ts walks a day.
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
 * LOGGING: one `console.info` line per resolution (`[org-post-play] post=
 * platform= [played=] status= reason=`), so "it doesn't play" is greppable.
 * NEVER A URL: the reason is redacted and any URL in it replaced, and a
 * presign failure logs the post id and a redacted error.
 */
import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";
import { redactLogText } from "@/lib/log-redact";
import { checkRateLimit, peekRateLimit } from "@/lib/rate-limit";
import { getPlatformVideoUrl } from "@/lib/platform-display";
import type { PlaybackResolution } from "@/lib/inspiration/media-proxy";
import { RECOVERY_REASON, type RecoverMediaUrlDeps } from "@/lib/inspiration/transcript-recovery";
import {
  FORCE_RETRY_PER_MINUTE,
  resolvePlaybackAnswer,
  type PlaybackAnswer,
  type PlaybackRowWithMirror,
} from "@/lib/inspiration/playback-response";
import { MIRROR_FAILURE_COOLDOWN_MS, shouldEnqueueVideoMirror } from "@/lib/inspiration/video-mirror";
import { fetchInstagramPostViaRapidApi } from "@/lib/scrape/instagram-inspiration";
import {
  loadSameVideoRows,
  openedVideoGroup,
  postLensWhere,
  type OrgMemberGate,
} from "@/lib/org/post-detail";

const CLIP_SELECT = {
  scheduledPostId: true,
  scheduledPost: {
    select: { video: { select: { storagePath: true, clipsDeletedAt: true } } },
  },
} satisfies Prisma.PostTargetSelect;

/**
 * The playback read's columns. Named, never `*`: no money column, no email,
 * no `accessToken`, no `mediaUrl` (a thumbnail, never a video). The counts and
 * identities are what the same-video group read takes as its seed.
 */
export const PLAYBACK_SELECT = {
  id: true,
  platform: true,
  platformPostId: true,
  permalinkUrl: true,
  mediaType: true,
  mirroredVideoKey: true,
  videoMirrorAttemptedAt: true,
  viewCount: true,
  likeCount: true,
  commentCount: true,
  shareCount: true,
  savedCount: true,
  postedAt: true,
  unifiedVideoLink: { select: { unifiedVideoId: true } },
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

/** The other copies of the opened post's video, each tagged with its clip. */
export interface SiblingCopies {
  /** The opened copy's clip tag (a rail or provider duplicate shares it). */
  readonly openedClip: string;
  /** In the group's clip order, each clip's most-viewed row first. */
  readonly copies: readonly { readonly post: PostForPlayback; readonly clip: string }[];
}

/**
 * The opened post's same-video copies, through the slideout's own group read
 * and this org's lens (re-asserted on the playback read, never widened).
 */
export async function findSiblingCopiesForPlayback(
  gate: OrgMemberGate,
  creatorId: string,
  post: PostForPlayback,
): Promise<SiblingCopies> {
  const rows = await loadSameVideoRows(gate, creatorId, post);
  const group = openedVideoGroup(gate, post.id, rows);
  if (!group) return { openedClip: post.id, copies: [] };
  const clipOf = new Map<string, string>();
  const order: string[] = [];
  group.clips.forEach((rep, i) => {
    for (const id of [rep.id, ...group.clipMemberIds[i].filter((m) => m !== rep.id)]) {
      clipOf.set(id, `clip-${i}`);
      order.push(id);
    }
  });
  const openedClip = clipOf.get(post.id) ?? post.id;
  const ids = order.filter((id) => id !== post.id);
  if (ids.length === 0) return { openedClip, copies: [] };
  const found = await prisma.platformPost.findMany({
    where: { id: { in: ids }, connectedAccount: postLensWhere(gate, creatorId) },
    select: PLAYBACK_SELECT,
  });
  const byId = new Map(found.map((r) => [r.id, r]));
  return {
    openedClip,
    copies: ids.flatMap((id) => {
      const p = byId.get(id);
      return p ? [{ post: p, clip: clipOf.get(id) ?? id }] : [];
    }),
  };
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
  /** The same video's other copies in this lens (the route wires the group read); none when omitted. */
  readonly siblings?: () => Promise<SiblingCopies>;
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

const platformOf = (post: { platform: unknown }) => String(post.platform).toUpperCase();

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

/** A DEFINITE failed Looter2 fetch locks the post out this long, the mirror failure cooldown's width. */
export const IG_SCRAPE_FAILURE_COOLDOWN_SEC = MIRROR_FAILURE_COOLDOWN_MS / 1000;

/** A TRANSIENT failed Looter2 fetch (ambiguous null, timeout, 429, budget) locks the post out this long. */
export const IG_SCRAPE_TRANSIENT_COOLDOWN_SEC = 60 * 60;

/** Hard ceiling on Looter2 calls per post per rolling day, opens and Retries together. */
export const IG_SCRAPE_DAILY_MAX = 24;
export const IG_SCRAPE_DAILY_WINDOW_SEC = 24 * 60 * 60;

/** The per-post "a paid Looter2 fetch failed DEFINITELY" marker (a 1-entry sliding window). */
export const igScrapeFailedKey = (postId: string) => `org-post-video-scrape-failed:${postId}`;
/** The per-post "a paid Looter2 fetch failed TRANSIENTLY" marker. */
export const igScrapeTransientKey = (postId: string) => `org-post-video-scrape-transient:${postId}`;
/** The per-post daily ceiling bucket. */
export const igScrapeDayKey = (postId: string) => `org-post-video-scrape-day:${postId}`;

/**
 * Failures that say something permanent about the post: a permanent provider
 * error, a post with no video, a URL off the CDN allowlist. Everything else
 * (an ambiguous null, a thrown timeout / 429 / 402, our own daily budget, a
 * missing key) can clear by itself within the hour.
 */
const DEFINITE_SCRAPE_FAILURES = new Set<string>([
  RECOVERY_REASON.DEAD,
  RECOVERY_REASON.NO_MEDIA,
  "refreshed-url-off-allowlist",
]);

export function isDefiniteScrapeFailure(resolution: Exclude<PlaybackResolution, { status: "playable" }>): boolean {
  return resolution.status === "unsupported" || DEFINITE_SCRAPE_FAILURES.has(resolution.reason);
}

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

/** Steps 2-3 for one copy: its live clip, else its mirror; null when it holds no bytes of ours. */
async function ownedBytes(post: PostForPlayback, deps: OrgPostPlaybackDeps): Promise<OrgPostPlayback | null> {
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
  return null;
}

/**
 * Steps 1-3 and 6 for ONE copy: everything that costs nothing.
 * `from-platform` means an INSTAGRAM or TIKTOK post with no live clip and no
 * mirror yet.
 */
export async function resolveOrgPostPlayback(
  post: PostForPlayback,
  deps: OrgPostPlaybackDeps = {},
): Promise<FreeOrgPostPlayback> {
  if (isStillMediaType(post.mediaType)) {
    return { status: "unsupported", reason: "not-a-video" };
  }
  const owned = await ownedBytes(post, deps);
  if (owned) return owned;
  return noBytesAnswer(post);
}

/** Step 6, or `from-platform`, for a copy with no bytes of ours. */
function noBytesAnswer(post: PostForPlayback): FreeOrgPostPlayback {
  const platform = platformOf(post);
  if (FROM_PLATFORM.has(platform)) return { status: "from-platform" };
  if (NO_RECOVERY.has(platform)) {
    return { status: "unsupported", reason: `no-playable-media-for-${platform}` };
  }
  const video =
    post.scheduledPostTarget?.scheduledPost?.video ??
    post.facebookCrosspostTarget?.scheduledPost?.video ??
    null;
  return {
    status: "unavailable",
    reason: video?.storagePath ? "source-clip-deleted" : "no-source-video",
  };
}

/** Every answer can carry, or lead to, a presigned URL: never cache one. */
export const NO_STORE = { "Cache-Control": "private, no-store" } as const;

/**
 * Map an answer onto the probe contract (200 JSON) or the bare one
 * (302/202/501/503). `playedPostId` (probe only) names the copy that answered
 * when it is not the opened one.
 */
export function orgPlaybackAnswer(
  resolution: PlaybackAnswer,
  probe: boolean,
  playedPostId?: string,
): NextResponse {
  const played = playedPostId ? { playedPostId } : {};
  if (resolution.status === "playable") {
    if (probe) {
      return NextResponse.json(
        { state: "playable", reason: resolution.origin, url: resolution.url, ...played },
        { headers: NO_STORE },
      );
    }
    return NextResponse.redirect(resolution.url, { status: 302, headers: NO_STORE });
  }
  if (probe) {
    return NextResponse.json(
      { state: resolution.status, reason: resolution.reason, ...played },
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

/** The shared answer's inputs for one PlatformPost copy. */
function sharedInput(post: PostForPlayback, request: OrgPlaybackRequest, deps: OrgPostPlaybackDeps) {
  return {
    source: "PLATFORM_POST" as const,
    row: platformPostPlaybackRow(post),
    userId: request.userId,
    probe: request.probe,
    retry: request.retry,
    rateKeyPrefix: "org-post",
    // Never cache back onto the row: PlatformPost.mediaUrl is the thumbnail.
    resolveDeps: {
      recoveryDeps: { scrapeInstagramPost: deps.scrapeInstagramPost ?? interactiveInstagramScrape },
      ...(deps.presign ? { presignMirroredVideo: deps.presign } : {}),
    },
  };
}

/** A failed paid fetch (either lockout) is still inside its window. Fails OPEN: every spend below is fail-CLOSED. */
async function scrapeLockedOut(postId: string): Promise<boolean> {
  const [definite, transient] = await Promise.all([
    peekRateLimit(igScrapeFailedKey(postId), { maxRequests: 1, windowSec: IG_SCRAPE_FAILURE_COOLDOWN_SEC }),
    peekRateLimit(igScrapeTransientKey(postId), { maxRequests: 1, windowSec: IG_SCRAPE_TRANSIENT_COOLDOWN_SEC }),
  ]);
  return !definite.allowed || !transient.allowed;
}

const CAPPED = { status: "unavailable", reason: "instagram-scrape-capped" } as const;

/**
 * The daily ceiling is already full, read before any spend bucket is taken.
 * Fails OPEN: the consuming check right before the call is fail-CLOSED and is
 * the bound; this read only keeps the answer honest.
 */
async function dailyCeilingReached(postId: string): Promise<boolean> {
  const day = await peekRateLimit(igScrapeDayKey(postId), {
    maxRequests: IG_SCRAPE_DAILY_MAX,
    windowSec: IG_SCRAPE_DAILY_WINDOW_SEC,
  });
  return !day.allowed;
}

/**
 * Step 4 for one Instagram copy, on that copy's own guards. `spent` is true
 * exactly when Looter2 was asked.
 */
async function instagramAnswer(
  post: PostForPlayback,
  request: OrgPlaybackRequest,
  deps: OrgPostPlaybackDeps,
): Promise<{ spent: boolean; answer: PlaybackAnswer }> {
  const input = sharedInput(post, request, deps);
  // No post URL: Looter2 cannot be asked, so answer without spending (the
  // same reason string `recoverFreshMediaUrl` would give).
  if (!input.row.postUrl) {
    return { spent: false, answer: { status: "unsupported", reason: "missing-post-url" } };
  }

  // BLOCKED = a paid attempt on this post already failed inside its lockout:
  // the worker's mirror failed (`videoMirrorAttemptedAt`, 24h) or the Looter2
  // fetch itself failed (the definite 24h / transient 1h markers, below).
  const mirrorFailed = !shouldEnqueueVideoMirror(input.row);
  const scrapeFailed = !mirrorFailed && (await scrapeLockedOut(post.id));

  let forceMirror = false;
  if (mirrorFailed || scrapeFailed) {
    const blocked = {
      status: "unavailable",
      reason: mirrorFailed ? "instagram-mirror-failed" : "instagram-scrape-failed",
    } as const;
    if (!request.retry) return { spent: false, answer: blocked };
    if (await dailyCeilingReached(post.id)) return { spent: false, answer: CAPPED };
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
    if (!postOk) return { spent: false, answer: blocked };
    // The Retry paid for bytes: make sure they become the S3 copy.
    forceMirror = true;
  } else {
    // Per-POST single flight: one Looter2 call per post per window, shared
    // by every coach and by Retry (nothing has failed yet, so Retry is an
    // ordinary open). The loser is waiting on the winner's mirror job, so it
    // answers `preparing` and the player polls into step 3. Fails CLOSED: a
    // Redis outage must answer, not spend. Past the daily ceiling the slot is
    // never taken: the open that hit it would otherwise hold the slot for 10
    // minutes and every open behind it would answer a `preparing` nothing is
    // working on.
    if (await dailyCeilingReached(post.id)) return { spent: false, answer: CAPPED };
    const slot = await checkRateLimit(`org-post-video-scrape:${post.id}`, {
      maxRequests: 1,
      windowSec: IG_SCRAPE_WINDOW_SEC,
      failClosed: true,
    });
    if (!slot.allowed) {
      return { spent: false, answer: { status: "preparing", reason: "instagram-mirror-pending" } };
    }
  }

  // The hard daily ceiling, opens and Retries together. Fails CLOSED.
  const day = await checkRateLimit(igScrapeDayKey(post.id), {
    maxRequests: IG_SCRAPE_DAILY_MAX,
    windowSec: IG_SCRAPE_DAILY_WINDOW_SEC,
    failClosed: true,
  });
  if (!day.allowed) return { spent: false, answer: CAPPED };

  // Past this point Looter2 is asked. A fetch that yields nothing playable
  // enqueues no job, so the worker never stamps the cooldown: record the
  // lockout here, 24h for a definite failure and 1h for a transient one.
  const answer = await resolvePlaybackAnswer({
    ...input,
    ...(forceMirror ? { forceMirror } : {}),
    onResolution: async (resolution) => {
      if (resolution.status === "playable") return;
      const definite = isDefiniteScrapeFailure(resolution);
      await checkRateLimit(definite ? igScrapeFailedKey(post.id) : igScrapeTransientKey(post.id), {
        maxRequests: 1,
        windowSec: definite ? IG_SCRAPE_FAILURE_COOLDOWN_SEC : IG_SCRAPE_TRANSIENT_COOLDOWN_SEC,
      });
    },
  });
  return { spent: true, answer };
}

/** Which copy answered, and what. */
interface OrgPlayResolution {
  readonly answer: PlaybackAnswer;
  readonly played: PostForPlayback;
}

const answers = (answer: PlaybackAnswer) => answer.status === "playable" || answer.status === "preparing";

async function siblingCopies(post: PostForPlayback, deps: OrgPostPlaybackDeps): Promise<SiblingCopies> {
  if (!deps.siblings) return { openedClip: post.id, copies: [] };
  try {
    const read = await deps.siblings();
    return {
      openedClip: read.openedClip,
      copies: read.copies.filter((c) => c.post.id !== post.id && !isStillMediaType(c.post.mediaType)),
    };
  } catch (err) {
    // The opened copy still answers on its own; a failed group read must not 500 the player.
    console.warn(
      `[org-post-play] sibling read failed for post ${post.id}: ${redactLogText(
        err instanceof Error ? err.message : String(err),
      )}`,
    );
    return { openedClip: post.id, copies: [] };
  }
}

/** The whole resolution for one opened post: its own bytes, its siblings' free bytes, then the platforms. */
async function resolveOrgPlay(
  post: PostForPlayback,
  request: OrgPlaybackRequest,
  deps: OrgPostPlaybackDeps,
): Promise<OrgPlayResolution> {
  if (isStillMediaType(post.mediaType)) {
    return { answer: { status: "unsupported", reason: "not-a-video" }, played: post };
  }

  // a. FREE: the opened copy's own bytes first (no group read when it has them).
  const own = await ownedBytes(post, deps);
  if (own?.status === "playable") return { answer: own, played: post };
  let presignFailed = own !== null;

  const { openedClip, copies } = await siblingCopies(post, deps);
  for (const c of copies) {
    const owned = await ownedBytes(c.post, deps);
    if (owned?.status === "playable") return { answer: owned, played: c.post };
    if (owned) presignFailed = true;
  }
  // We own bytes for this video and S3 refused them: never pay for them again.
  if (presignFailed) {
    return { answer: { status: "unavailable", reason: "presign-failed" }, played: post };
  }

  // b-c. The platforms: one candidate per clip, TikTok before Instagram.
  const usedClips = new Set<string>();
  const candidates: PostForPlayback[] = [];
  for (const c of [{ post, clip: openedClip }, ...copies]) {
    if (!FROM_PLATFORM.has(platformOf(c.post)) || usedClips.has(c.clip)) continue;
    usedClips.add(c.clip);
    candidates.push(c.post);
  }
  const ordered = [
    ...candidates.filter((c) => platformOf(c) === "TIKTOK"),
    ...candidates.filter((c) => platformOf(c) === "INSTAGRAM"),
  ];

  const tried = new Map<string, PlaybackAnswer>();
  for (const c of ordered) {
    if (platformOf(c) === "TIKTOK") {
      const answer = await resolvePlaybackAnswer(sharedInput(c, request, deps));
      if (answers(answer)) return { answer, played: c };
      tried.set(c.id, answer);
      continue;
    }
    const { spent, answer } = await instagramAnswer(c, request, deps);
    // At most ONE paid attempt per request: whatever it yielded is the answer.
    if (spent || answers(answer)) return { answer, played: c };
    tried.set(c.id, answer);
  }

  // Nothing plays. The opened copy's own answer, unless it is a dead end and a
  // sibling's failure is one Retry can reach.
  const free = noBytesAnswer(post);
  const ownAnswer: PlaybackAnswer =
    tried.get(post.id) ??
    (free.status === "from-platform" ? { status: "unavailable", reason: "no-source-video" } : free);
  if (ownAnswer.status !== "unsupported") return { answer: ownAnswer, played: post };
  for (const c of ordered) {
    const a = tried.get(c.id);
    if (c.id !== post.id && a?.status === "unavailable") return { answer: a, played: c };
  }
  return { answer: ownAnswer, played: post };
}

/** A log-safe reason: redacted, with any URL replaced outright, and short. */
function logSafe(text: string): string {
  return redactLogText(text).replace(/\bhttps?:\/\/\S+/gi, "[url]").slice(0, 160);
}

/**
 * The whole answer for one post: its free steps, the same video's other
 * copies, then (Instagram / TikTok only) the spend-bounded platform fetch
 * through the shared play answer. Logs one line per resolution.
 */
export async function playOrgPost(
  post: PostForPlayback,
  request: OrgPlaybackRequest,
  deps: OrgPostPlaybackDeps = {},
): Promise<NextResponse> {
  const { answer, played } = await resolveOrgPlay(post, request, deps);
  const playedOther = played.id !== post.id ? played.id : undefined;
  const reason = answer.status === "playable" ? answer.origin : answer.reason;
  console.info(
    `[org-post-play] post=${post.id} platform=${platformOf(post)}${
      playedOther ? ` played=${playedOther} playedPlatform=${platformOf(played)}` : ""
    } status=${answer.status} reason=${logSafe(reason)}`,
  );
  return orgPlaybackAnswer(answer, request.probe, playedOther);
}
