/**
 * One member post as a coach sees it in the creator-page slideout
 * (GET /api/org/members/[creatorId]/posts/[postId]), plus the gate that route
 * and the feedback POST (lib/org/post-feedback.ts) both run.
 *
 * THE GATE — the progress-log route's (app/api/org/members/[creatorId]/
 * progress-log/route.ts), for both org kinds:
 *  - `?orgKind=brand|community` exactly once, else 400 (the shared parser);
 *  - `requireOrgSession(orgKind)`: the org account or an OWNER/MANAGER seat.
 *    EDITOR / HEAD_EDITOR / VA seats resolve no org session (lib/brand-auth.ts),
 *    so they 403; no session 401s;
 *  - the org row is re-read, and must be role BRAND with `orgType == orgKind`
 *    (requireCommunityLeader's re-check). `requireOrgSession` trusts a
 *    BRAND-role token for the org kind, and the account lens below widens for
 *    a COMMUNITY, so a brand asking with `orgKind=community` is refused here;
 *  - the creator themself (unless the refresh-only allowSelf option is set),
 *    and a creator not on this org's roster, 403;
 *  - the post must sit on an account in this org's DISPLAY lens
 *    (`orgVisibleAccountWhere`), else 404.
 *
 * MONEY-FREE AND EMAIL-FREE: every select names its columns. No pay snapshot,
 * `manualEarningsOverride` or `override*` column, and no email, is read.
 */
import { NextResponse, type NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireOrgSession, type OrgKind } from "@/lib/brand-auth";
import { parseOrgKindParam } from "@/lib/org/member-statuses";
import { orgVisibleAccountWhere } from "@/lib/brand/member-visibility";
import {
  resolveDigestChannelId,
  resolveOrgDiscordConnection,
} from "@/lib/community/discord-digest";
import { getPlatformVideoUrl } from "@/lib/platform-display";
import { clipKey, clipSearchToken } from "@/lib/finances/cross-rail-dedupe";
import { computeEngagementRate } from "@/lib/inspiration/video-insights";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import { reportedOrNull } from "@/lib/platform-metric-support";
import { groupSameVideo, type SameVideoInputRow } from "@/lib/org/video-group";
import type { ViewHistorySeriesInput } from "@/components/posts/ViewsOverTimeChart";

export interface OrgMemberGate {
  /** The acting org's User id (brand or community). */
  orgId: string;
  orgKind: OrgKind;
  orgName: string;
  /** The real signed-in person (a MANAGER seat's id differs from orgId). */
  userId: string;
}

type GateResult =
  | { gate: OrgMemberGate; error: null }
  | { gate: null; error: NextResponse };

function refuse(status: number, message: string): GateResult {
  return { gate: null, error: NextResponse.json({ error: message }, { status }) };
}

/** See the module doc. Runs before any post read or write. */
export async function requireOrgMemberGate(
  req: NextRequest,
  creatorId: string,
  opts?: { allowSelf?: boolean },
): Promise<GateResult> {
  const kind = parseOrgKindParam(req.nextUrl.searchParams.getAll("orgKind"));
  if (kind.error !== null) return refuse(400, kind.error);

  const org = await requireOrgSession(kind.orgKind);
  if (org.error) return { gate: null, error: org.error };
  if (!opts?.allowSelf && org.userId === creatorId) return refuse(403, "Forbidden");

  const [orgRow, membership] = await Promise.all([
    prisma.user.findUnique({
      where: { id: org.brandId },
      select: { role: true, orgType: true, brandName: true, name: true },
    }),
    prisma.brandMembership.findUnique({
      where: { brandId_creatorId: { brandId: org.brandId, creatorId } },
      select: { id: true },
    }),
  ]);
  if (orgRow?.role !== "BRAND" || orgRow.orgType !== kind.orgKind) {
    return refuse(403, "Forbidden");
  }
  if (!membership) return refuse(403, "Not a member of this org");

  return {
    gate: {
      orgId: org.brandId,
      orgKind: kind.orgKind,
      orgName:
        orgRow.brandName ||
        orgRow.name ||
        (kind.orgKind === "COMMUNITY" ? "Your community" : "Your brand"),
      userId: org.userId,
    },
    error: null,
  };
}

/** The post columns the detail read and the feedback write need. Named, never `*`. */
export const POST_IN_LENS_SELECT = {
  id: true,
  platform: true,
  platformPostId: true,
  caption: true,
  mediaUrl: true,
  permalinkUrl: true,
  mediaType: true,
  viewCount: true,
  likeCount: true,
  commentCount: true,
  shareCount: true,
  savedCount: true,
  postedAt: true,
  viewsSyncedAt: true,
  scheduledPostTargetId: true,
  scheduledPostTarget: { select: { scheduledPostId: true } },
  facebookCrosspostTarget: { select: { scheduledPostId: true } },
  unifiedVideoLink: { select: { unifiedVideoId: true } },
  connectedAccount: { select: { username: true } },
} satisfies Prisma.PlatformPostSelect;

export type PostInLens = Prisma.PlatformPostGetPayload<{
  select: typeof POST_IN_LENS_SELECT;
}>;

/**
 * THE account lens for a coach's post reads: the org's DISPLAY lens
 * (`orgVisibleAccountWhere`) for this creator. Exported so the playback read
 * (lib/org/post-playback.ts) runs this exact predicate, never a second copy.
 */
export function postLensWhere(gate: OrgMemberGate, creatorId: string) {
  return orgVisibleAccountWhere(creatorId, { id: gate.orgId, orgType: gate.orgKind });
}

/** The post when it is this creator's and inside the org's display lens, else null (404). */
export async function findPostInLens(
  gate: OrgMemberGate,
  creatorId: string,
  postId: string,
): Promise<PostInLens | null> {
  return prisma.platformPost.findFirst({
    where: { id: postId, connectedAccount: postLensWhere(gate, creatorId) },
    select: POST_IN_LENS_SELECT,
  });
}

export function postVideoUrl(post: {
  platform: string;
  platformPostId: string;
  permalinkUrl: string | null;
  connectedAccount: { username: string };
}): string | null {
  return getPlatformVideoUrl(
    post.platform,
    post.platformPostId,
    post.connectedAccount.username,
    post.permalinkUrl,
  );
}

// The "not reported" platform rule lives in lib/platform-metric-support.ts.
const shares = (platform: string, n: number) => reportedOrNull(platform, "shares", n);
const saves = (platform: string, n: number) => reportedOrNull(platform, "saves", n);

// ─── Feedback rows (shared with lib/org/post-feedback.ts) ───────────────────

export type StoredDiscordStatus = "SENT" | "NOT_CONNECTED" | "NO_CHANNEL" | "FAILED";
const STORED_STATUSES: readonly string[] = ["SENT", "NOT_CONNECTED", "NO_CHANNEL", "FAILED"];

export const FEEDBACK_SELECT = {
  id: true,
  body: true,
  createdAt: true,
  discordStatus: true,
  author: { select: { name: true } },
} satisfies Prisma.PostFeedbackSelect;

export interface PostFeedbackPayload {
  id: string;
  body: string;
  authorName: string | null;
  createdAt: string;
  /** null = the send is still in flight (shown as Pending). */
  discordStatus: StoredDiscordStatus | null;
}

export function toFeedbackPayload(
  row: Prisma.PostFeedbackGetPayload<{ select: typeof FEEDBACK_SELECT }>,
): PostFeedbackPayload {
  return {
    id: row.id,
    body: row.body,
    authorName: row.author?.name ?? null,
    createdAt: row.createdAt.toISOString(),
    discordStatus:
      row.discordStatus && STORED_STATUSES.includes(row.discordStatus)
        ? (row.discordStatus as StoredDiscordStatus)
        : null,
  };
}

// ─── The detail payload (contract A) ────────────────────────────────────────

export interface PostDetailMetrics {
  views: number;
  likes: number;
  comments: number;
  shares: number | null;
  saves: number | null;
  engagementRate: number | null;
}

export interface PostDetailPayload {
  post: {
    postId: string;
    platform: string;
    platformPostId: string;
    username: string;
    caption: string | null;
    thumbnailUrl: string | null;
    videoUrl: string | null;
    mediaType: string | null;
    postedAt: string;
    viewsSyncedAt: string | null;
    importedPost: boolean;
    /** This one platform copy's own counts. */
    metrics: PostDetailMetrics;
  };
  /**
   * The VIDEO's figures: each count is its best platform copy's (max, never a
   * sum; lib/org/video-group.ts), the same figure the Videos card tile shows. Null (or absent from an older
   * payload) when the opened post is the video's only copy.
   */
  combined?: PostDetailMetrics | null;
  copies: {
    postId: string;
    platform: string;
    username: string;
    videoUrl: string | null;
    metrics: {
      views: number;
      likes: number;
      comments: number;
      shares: number | null;
      saves: number | null;
    };
  }[];
  /** 0 series (no snapshots yet) or 1 (this post's PostViewSnapshot rows). */
  history: ViewHistorySeriesInput[];
  /** This org's feedback on every copy of this video ({@link loadSameVideoRows}), newest first. */
  feedback: PostFeedbackPayload[];
  discord: { connected: boolean; channelMapped: boolean };
}

/**
 * The composer's Discord flags, resolved the way the feedback SEND resolves
 * them (lib/org/post-feedback.ts): a connection whose bot token cannot be
 * decrypted (and no env token) is NOT connected, so the slideout never shows
 * "ready" for a send that would answer NOT_CONNECTED. The token never leaves
 * this function.
 */
async function sendPathDiscordStatus(
  orgId: string,
  creatorId: string,
): Promise<{ connected: boolean; channelMapped: boolean }> {
  const conn = await resolveOrgDiscordConnection(orgId);
  if (!conn) return { connected: false, channelMapped: false };
  return { connected: true, channelMapped: !!(await resolveDigestChannelId(conn, creatorId)) };
}

const COPY_SELECT = {
  id: true,
  platform: true,
  platformPostId: true,
  permalinkUrl: true,
  viewCount: true,
  likeCount: true,
  commentCount: true,
  shareCount: true,
  savedCount: true,
  postedAt: true,
  scheduledPostTarget: { select: { scheduledPostId: true } },
  facebookCrosspostTarget: { select: { scheduledPostId: true } },
  unifiedVideoLink: { select: { unifiedVideoId: true } },
  connectedAccount: { select: { username: true } },
  markedIrrelevantAt: true,
} satisfies Prisma.PlatformPostSelect;

export type SameVideoRow = Prisma.PlatformPostGetPayload<{ select: typeof COPY_SELECT }>;

/**
 * Enough hops for rail copy -> UnifiedVideo -> scheduled post -> that leg's
 * UnifiedVideo (each hop is one read, and only while it finds a new edge).
 */
const MAX_GROUP_HOPS = 4;

/** The Ripple post a row went out through (directly, or as a Facebook crosspost leg). */
function scheduledPostOf(r: {
  scheduledPostTarget?: { scheduledPostId: string } | null;
  facebookCrosspostTarget?: { scheduledPostId: string } | null;
}): string | null {
  return r.scheduledPostTarget?.scheduledPostId ?? r.facebookCrosspostTarget?.scheduledPostId ?? null;
}

/** A group-read row in the shape {@link groupSameVideo} takes. */
function toGroupInput(r: SameVideoRow): SameVideoRow & SameVideoInputRow {
  return {
    ...r,
    campaignId: null,
    unifiedVideoId: r.unifiedVideoLink?.unifiedVideoId ?? null,
    scheduledPostId: scheduledPostOf(r),
  };
}

/**
 * What {@link loadSameVideoRows} needs of the opened post: its identities and
 * counts. The detail read's row and the playback read's row both carry them.
 */
export type SameVideoSeed = Pick<
  PostInLens,
  | "id"
  | "platform"
  | "platformPostId"
  | "permalinkUrl"
  | "viewCount"
  | "likeCount"
  | "commentCount"
  | "shareCount"
  | "savedCount"
  | "postedAt"
  | "unifiedVideoLink"
  | "connectedAccount"
> & {
  scheduledPostTarget?: { scheduledPostId: string } | null;
  facebookCrosspostTarget?: { scheduledPostId: string } | null;
};

/**
 * Every row in this lens that is the SAME video as `post`, `post` first: the
 * union of the three identities lib/org/video-group.ts groups copies by, so
 * the Videos card's tile and this slideout read one group. Its UnifiedVideo,
 * its clip (a boosted deal's PARTNER and Post-for-Me rows of one clip share a
 * permalink but can never share a UnifiedVideo), and its Ripple scheduled
 * post (one post published to several platforms, a Facebook crosspost leg
 * included). Followed transitively, so whichever copy a surface picked as its
 * representative opens the same group.
 */
export async function loadSameVideoRows(
  gate: OrgMemberGate,
  creatorId: string,
  post: SameVideoSeed,
): Promise<SameVideoRow[]> {
  const lens = postLensWhere(gate, creatorId);
  const target = (t: { scheduledPostId: string } | null | undefined) =>
    t ? { scheduledPostId: t.scheduledPostId } : null;
  const seed: SameVideoRow = {
    id: post.id,
    platform: post.platform,
    platformPostId: post.platformPostId,
    permalinkUrl: post.permalinkUrl,
    viewCount: post.viewCount,
    likeCount: post.likeCount,
    commentCount: post.commentCount,
    shareCount: post.shareCount,
    savedCount: post.savedCount,
    postedAt: post.postedAt,
    scheduledPostTarget: target(post.scheduledPostTarget),
    facebookCrosspostTarget: target(post.facebookCrosspostTarget),
    unifiedVideoLink: post.unifiedVideoLink,
    connectedAccount: post.connectedAccount,
    // The opened post is always in its own video ({@link videoOf} keeps it).
    markedIrrelevantAt: null,
  };
  const rows = new Map<string, SameVideoRow>([[post.id, seed]]);
  const uvs = new Set<string>();
  const clips = new Set<string>();
  const scheds = new Set<string>();
  let frontier: SameVideoRow[] = [seed];

  for (let hop = 0; hop < MAX_GROUP_HOPS && frontier.length > 0; hop++) {
    const newUvs: string[] = [];
    const newClips: { platform: SameVideoRow["platform"]; token: string }[] = [];
    const newScheds: string[] = [];
    for (const r of frontier) {
      const uv = r.unifiedVideoLink?.unifiedVideoId;
      if (uv && !uvs.has(uv)) {
        uvs.add(uv);
        newUvs.push(uv);
      }
      const clip = clipKey(r.platform, r.permalinkUrl);
      const token = clipSearchToken(r.permalinkUrl);
      if (clip && token && !clips.has(clip)) {
        clips.add(clip);
        newClips.push({ platform: r.platform, token });
      }
      const sp = scheduledPostOf(r);
      if (sp && !scheds.has(sp)) {
        scheds.add(sp);
        newScheds.push(sp);
      }
    }
    if (newUvs.length === 0 && newClips.length === 0 && newScheds.length === 0) break;
    const found = await prisma.platformPost.findMany({
      where: {
        connectedAccount: lens,
        OR: [
          ...(newUvs.length ? [{ unifiedVideoLink: { unifiedVideoId: { in: newUvs } } }] : []),
          ...newClips.map((c) => ({ platform: c.platform, permalinkUrl: { contains: c.token } })),
          ...(newScheds.length
            ? [
                { scheduledPostTarget: { scheduledPostId: { in: newScheds } } },
                { facebookCrosspostTarget: { scheduledPostId: { in: newScheds } } },
              ]
            : []),
        ],
      },
      select: COPY_SELECT,
    });
    frontier = [];
    for (const r of found) {
      if (rows.has(r.id)) continue;
      const uv = r.unifiedVideoLink?.unifiedVideoId;
      const clip = clipKey(r.platform, r.permalinkUrl);
      const sp = scheduledPostOf(r);
      // `contains` only narrows the read; a row joins on an exact identity.
      if (!(uv && uvs.has(uv)) && !(clip && clips.has(clip)) && !(sp && scheds.has(sp))) continue;
      rows.set(r.id, r);
      frontier.push(r);
    }
  }
  return [...rows.values()];
}

/**
 * The opened post's video as {@link groupSameVideo} resolves it over the
 * group read: its `copies` are the OTHER clips (one row per clip, its
 * most-viewed rail copy, oldest first; a rail duplicate of the opened clip is
 * the same post, never a copy of it), and `combined` is the video's
 * best-platform figures (max per count, never a sum) when it has any other copy.
 *
 * BRAND: a brand-marked-irrelevant copy is dropped BEFORE grouping, exactly
 * as the brand Videos card's read drops it (`hideMarkedIrrelevant`,
 * lib/community/dashboard/content.ts), so `combined` reads the tile's rows and
 * such a copy can never bridge two videos. Feedback still reads the whole
 * group ({@link loadSameVideoRows}). The opened post itself always counts.
 *
 * `openedVideoGroup` is that group; the coach play route
 * (lib/org/post-playback.ts) plays from its members, so a copy this slideout
 * would not count is never played either.
 */
export function openedVideoGroup(gate: OrgMemberGate, postId: string, rows: readonly SameVideoRow[]) {
  const counted =
    gate.orgKind === "BRAND"
      ? rows.filter((r) => r.id === postId || r.markedIrrelevantAt == null)
      : rows;
  return groupSameVideo(counted.map(toGroupInput)).find((g) => g.memberIds.includes(postId)) ?? null;
}

function videoOf(gate: OrgMemberGate, post: PostInLens, rows: readonly SameVideoRow[]) {
  const group = openedVideoGroup(gate, post.id, rows);
  if (!group) return { copies: [] as SameVideoRow[], combined: null };
  const copies = group.clips.filter((_, i) => !group.clipMemberIds[i].includes(post.id));
  return { copies, combined: copies.length > 0 ? group.totals : null };
}

/** Build contract A for a post `findPostInLens` already resolved. */
export async function loadPostDetail(
  gate: OrgMemberGate,
  creatorId: string,
  post: PostInLens,
): Promise<PostDetailPayload> {
  const [group, snapshots, discord] = await Promise.all([
    loadSameVideoRows(gate, creatorId, post),
    prisma.postViewSnapshot.findMany({
      where: { platformPostId: post.id },
      orderBy: { capturedAt: "asc" },
      select: { capturedAt: true, views: true },
    }),
    sendPathDiscordStatus(gate.orgId, creatorId),
  ]);
  // Feedback is stored on the row it was written from, but the Videos card
  // and the calendar can pick different copies of one video as its
  // representative. Read across the whole group, so the history is the same
  // whichever copy is opened.
  const feedbackRows = await prisma.postFeedback.findMany({
    where: { orgId: gate.orgId, creatorId, platformPostId: { in: group.map((r) => r.id) } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: FEEDBACK_SELECT,
  });
  const { copies: copyRows, combined } = videoOf(gate, post, group);

  const username = post.connectedAccount.username;
  return {
    post: {
      postId: post.id,
      platform: post.platform,
      platformPostId: post.platformPostId,
      username,
      caption: post.caption,
      thumbnailUrl: selfHealingThumbUrl(post.id, "PLATFORM_POST", post.mediaUrl),
      videoUrl: postVideoUrl(post),
      mediaType: post.mediaType,
      postedAt: post.postedAt.toISOString(),
      viewsSyncedAt: post.viewsSyncedAt?.toISOString() ?? null,
      importedPost: post.scheduledPostTargetId == null,
      metrics: {
        views: post.viewCount,
        likes: post.likeCount,
        comments: post.commentCount,
        shares: shares(post.platform, post.shareCount),
        saves: saves(post.platform, post.savedCount),
        engagementRate: computeEngagementRate(
          post.likeCount,
          post.commentCount,
          post.viewCount,
        ),
      },
    },
    combined,
    copies: copyRows.map((c) => ({
      postId: c.id,
      platform: c.platform,
      username: c.connectedAccount.username,
      videoUrl: postVideoUrl(c),
      metrics: {
        views: c.viewCount,
        likes: c.likeCount,
        comments: c.commentCount,
        shares: shares(c.platform, c.shareCount),
        saves: saves(c.platform, c.savedCount),
      },
    })),
    history:
      snapshots.length === 0
        ? []
        : [
            {
              id: post.id,
              platform: post.platform,
              username,
              points: snapshots.map((s) => ({
                capturedAt: s.capturedAt.toISOString(),
                views: s.views,
              })),
            },
          ],
    feedback: feedbackRows.map(toFeedbackPayload),
    discord,
  };
}
