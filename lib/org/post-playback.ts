/**
 * Inline playback of one member post in the coach slideout
 * (GET /api/org/members/[creatorId]/posts/[postId]/play).
 *
 * Owner, 2026-10-24, verbatim: "I should be able to play these videos on
 * ripple, why is this a differnet slideout component I swear theres already a
 * slideout component that shows this for isnpraitoni posts, just use that but
 * wihtout the add to planner thing".
 *
 * THE GATE is the post-detail read's, exactly: `requireOrgMemberGate`, then a
 * lens-scoped `findFirst` through `postLensWhere` (lib/org/post-detail.ts). No
 * second copy of either exists here.
 *
 * RESOLUTION (money-free; nothing here calls a paid API):
 *  1. IMAGE / CAROUSEL -> unsupported "not-a-video" (the slideout shows the
 *     poster and never probes; this answers a stray probe honestly).
 *  2. The posted cut, while it still exists: the Ripple publish path posts
 *     `ScheduledPost.videoId` (never `editedVideo`: "Use this video" moves the
 *     editor's cut INTO `videoId`), reached through `scheduledPostTarget` or,
 *     for a Facebook crosspost, `facebookCrosspostTarget`. The clip retention
 *     sweep (worker/clip-retention-sweep.ts) deletes those bytes about 7 days
 *     after posting and stamps `Video.clipsDeletedAt`, so a stamped clip is
 *     never presigned. Playable via a 1h presigned GET.
 *  3. FACEBOOK / YOUTUBE with no live clip -> unsupported
 *     "no-playable-media-for-<PLATFORM>" (no recovery path; Retry is hidden).
 *  4. Otherwise unavailable, "no-source-video" or "source-clip-deleted".
 *
 * NEVER LOGS A URL: a presign failure logs the post id and a redacted error.
 * `PlatformPost.mediaUrl` is a THUMBNAIL and is never selected here.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";
import { redactLogText } from "@/lib/log-redact";
import type { PlaybackResolution } from "@/lib/inspiration/media-proxy";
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

export interface OrgPostPlaybackDeps {
  /** Presign one storage key for GET (default: `createSignedDownloadUrl`, 1h). */
  readonly presign?: (storagePath: string) => Promise<string>;
}

/** Media types that are stills: there is nothing to play. */
const STILL_MEDIA = new Set(["IMAGE", "CAROUSEL", "CAROUSEL_ALBUM"]);

export function isStillMediaType(mediaType: string | null | undefined): boolean {
  return STILL_MEDIA.has((mediaType ?? "").toUpperCase());
}

/** Platforms with no path to playable bytes once the posted clip is gone. */
const NO_RECOVERY = new Set(["FACEBOOK", "YOUTUBE"]);

export async function resolveOrgPostPlayback(
  post: PostForPlayback,
  deps: OrgPostPlaybackDeps = {},
): Promise<OrgPostPlayback> {
  if (isStillMediaType(post.mediaType)) {
    return { status: "unsupported", reason: "not-a-video" };
  }

  const platform = String(post.platform).toUpperCase();
  const video =
    post.scheduledPostTarget?.scheduledPost?.video ??
    post.facebookCrosspostTarget?.scheduledPost?.video ??
    null;

  if (video?.storagePath && video.clipsDeletedAt == null) {
    const presign = deps.presign ?? ((key: string) => createSignedDownloadUrl(key));
    try {
      const url = await presign(video.storagePath);
      if (url) return { status: "playable", url, origin: "source-clip" };
      return { status: "unavailable", reason: "presign-failed" };
    } catch (err) {
      console.warn(
        `[org-post-play] presign failed for post ${post.id}: ${redactLogText(
          err instanceof Error ? err.message : String(err),
        )}`,
      );
      return { status: "unavailable", reason: "presign-failed" };
    }
  }

  if (NO_RECOVERY.has(platform)) {
    return { status: "unsupported", reason: `no-playable-media-for-${platform}` };
  }
  return {
    status: "unavailable",
    reason: video?.storagePath ? "source-clip-deleted" : "no-source-video",
  };
}
