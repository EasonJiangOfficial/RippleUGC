/**
 * The ONE input builder for the creator trend evaluator. Both the daily trend
 * alerts (worker/creator-trend-alerts.ts) and the weekly coaching email
 * (worker/creator-performance-emails.ts) judge a creator through it, so the
 * two can never disagree about what a "post" is:
 *
 *  - one input per VIDEO, not per PlatformPost row: a creator's rows are
 *    grouped with `groupSameVideo` (cross-posts, twin accounts, provider and
 *    rail duplicates), counts are the best platform copy's, `postedAt` is the
 *    video's first post;
 *  - video media types only (`VIDEO_MEDIA_TYPES`);
 *  - lifetime counts are distinct videos (the same `groupSameVideo` edges);
 *  - same-age prior views: each prior-cohort video's views as they stood at
 *    `now − 7 days` (latest PostViewSnapshot at or before then, max over its
 *    copies), read in ONE batched query per call.
 *
 * Money-free: the select carries metrics and grouping edges only.
 * Server-only (imports prisma); the grouping helpers below are pure.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { groupSameVideo, type SameVideoGroup, type SameVideoInputRow } from "@/lib/org/video-group";
import { VIDEO_MEDIA_TYPES } from "@/lib/targets/daily-target";
import { utcDaysAgo } from "./evaluate";
import type { CreatorLifetimeStats, TrendPostInput } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Scan horizon: the deepest window is the consistency baseline
 * (`utcDaysAgo(34) <= postedAt < utcDaysAgo(6)`), so one scan feeds every rule.
 */
export const TREND_SCAN_DAYS_AGO = 34;

// ponytail: mirrors content.ts CREATOR_VIDEOS_SELECT; switch to lib/org/same-video-rows.ts once it exists
export const TREND_VIDEOS_SELECT = {
  id: true,
  connectedAccountId: true,
  connectedAccount: { select: { userId: true, campaignId: true } },
  platformPostId: true,
  platform: true,
  permalinkUrl: true,
  mediaType: true,
  unifiedVideoLink: { select: { unifiedVideoId: true } },
  scheduledPostTarget: { select: { scheduledPostId: true } },
  facebookCrosspostTarget: { select: { scheduledPostId: true } },
  viewCount: true,
  likeCount: true,
  commentCount: true,
  shareCount: true,
  savedCount: true,
  postedAt: true,
} satisfies Prisma.PlatformPostSelect;

export type TrendVideoRow = Prisma.PlatformPostGetPayload<{
  select: typeof TREND_VIDEOS_SELECT;
}>;

/** Minimal lifetime select: identity and grouping edges only (counts read as 0). */
export const LIFETIME_VIDEOS_SELECT = {
  id: true,
  connectedAccountId: true,
  platform: true,
  platformPostId: true,
  permalinkUrl: true,
  unifiedVideoLink: { select: { unifiedVideoId: true } },
  scheduledPostTarget: { select: { scheduledPostId: true } },
  facebookCrosspostTarget: { select: { scheduledPostId: true } },
  postedAt: true,
} satisfies Prisma.PlatformPostSelect;

export type LifetimeVideoRow = Prisma.PlatformPostGetPayload<{
  select: typeof LIFETIME_VIDEOS_SELECT;
}>;

function edges(p: {
  unifiedVideoLink: { unifiedVideoId: string } | null;
  scheduledPostTarget: { scheduledPostId: string } | null;
  facebookCrosspostTarget: { scheduledPostId: string } | null;
}) {
  return {
    unifiedVideoId: p.unifiedVideoLink?.unifiedVideoId ?? null,
    scheduledPostId:
      p.scheduledPostTarget?.scheduledPostId ??
      p.facebookCrosspostTarget?.scheduledPostId ??
      null,
  };
}

/** Pure: each creator's scanned rows grouped into videos. */
export function groupVideosByCreator(
  rows: readonly TrendVideoRow[],
): Map<string, SameVideoGroup[]> {
  const rowsByCreator = new Map<string, SameVideoInputRow[]>();
  for (const p of rows) {
    if (!VIDEO_MEDIA_TYPES.includes(p.mediaType ?? "")) continue;
    const creatorId = p.connectedAccount.userId;
    const list = rowsByCreator.get(creatorId) ?? [];
    list.push({
      id: p.id,
      connectedAccountId: p.connectedAccountId,
      campaignId: p.connectedAccount.campaignId,
      platform: p.platform,
      platformPostId: p.platformPostId,
      permalinkUrl: p.permalinkUrl,
      ...edges(p),
      viewCount: p.viewCount ?? 0,
      likeCount: p.likeCount ?? 0,
      commentCount: p.commentCount ?? 0,
      shareCount: p.shareCount ?? 0,
      savedCount: p.savedCount ?? 0,
      postedAt: p.postedAt,
    });
    rowsByCreator.set(creatorId, list);
  }
  return new Map([...rowsByCreator].map(([id, list]) => [id, groupSameVideo(list)]));
}

/** Prior cohort = UTC days 7–13 ago, the evaluator's prior window. */
function isPriorCohort(postedAt: Date | null, now: Date): boolean {
  return postedAt !== null && postedAt >= utcDaysAgo(13, now) && postedAt < utcDaysAgo(6, now);
}

/** Pure: every copy id of every prior-cohort video (the snapshot read's id list). */
export function priorCohortCopyIds(
  groupsByCreator: ReadonlyMap<string, readonly SameVideoGroup[]>,
  now: Date,
): string[] {
  return [...groupsByCreator.values()].flatMap((groups) =>
    groups.filter((g) => isPriorCohort(g.firstPostedAt, now)).flatMap((g) => g.memberIds),
  );
}

/**
 * Pure: one `TrendPostInput` per video. `priorViewCount` is the best copy's
 * views at `now − 7d`; a video first posted after that instant had 0 views
 * then (known, not missing); no snapshot otherwise means unknown (null).
 */
export function toTrendPostInputs(
  groups: readonly SameVideoGroup[],
  priorViewsByCopy: ReadonlyMap<string, number>,
  now: Date,
): TrendPostInput[] {
  const sameAgeInstant = now.getTime() - 7 * DAY_MS;
  return groups.flatMap((group) => {
    if (!group.firstPostedAt) return [];
    const snapshotViews = group.memberIds.flatMap((id) => {
      const views = priorViewsByCopy.get(id);
      return views === undefined ? [] : [views];
    });
    const priorViewCount = snapshotViews.length > 0
      ? Math.max(...snapshotViews)
      : group.firstPostedAt.getTime() > sameAgeInstant ? 0 : null;
    return [{
      postId: group.representative.id,
      viewCount: group.totals.views,
      likeCount: group.totals.likes,
      commentCount: group.totals.comments,
      postedAt: group.firstPostedAt,
      priorViewCount,
      videoPostIds: group.memberIds,
    }];
  });
}

/** Pure: lifetime video count (grouped like the scan) and newest post per creator. */
export function lifetimeVideosByCreator(
  rows: readonly LifetimeVideoRow[],
  creatorByAccount: ReadonlyMap<string, string>,
): Map<string, CreatorLifetimeStats> {
  const rowsByCreator = new Map<string, SameVideoInputRow[]>();
  for (const row of rows) {
    const creatorId = creatorByAccount.get(row.connectedAccountId);
    if (!creatorId) continue;
    const list = rowsByCreator.get(creatorId) ?? [];
    list.push({
      id: row.id,
      connectedAccountId: row.connectedAccountId,
      campaignId: null,
      platform: row.platform,
      platformPostId: row.platformPostId,
      permalinkUrl: row.permalinkUrl,
      ...edges(row),
      viewCount: 0,
      likeCount: 0,
      commentCount: 0,
      shareCount: 0,
      savedCount: 0,
      postedAt: row.postedAt,
    });
    rowsByCreator.set(creatorId, list);
  }
  return new Map([...rowsByCreator].map(([creatorId, list]) => {
    let lastPostedAt: Date | null = null;
    for (const r of list) {
      if (r.postedAt && (!lastPostedAt || r.postedAt > lastPostedAt)) lastPostedAt = r.postedAt;
    }
    return [creatorId, { lifetimeVideos: groupSameVideo(list).length, lastPostedAt }];
  }));
}

/** Pure: every scanned copy id → its video's representative id. */
export function representativeByPostId(
  groupsByCreator: ReadonlyMap<string, readonly SameVideoGroup[]>,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const groups of groupsByCreator.values()) {
    for (const g of groups) {
      for (const id of g.memberIds) out.set(id, g.representative.id);
    }
  }
  return out;
}

export interface CreatorTrendInputs {
  postsByCreator: Map<string, TrendPostInput[]>;
  lifetimeByCreator: Map<string, CreatorLifetimeStats>;
  /** Creators with at least one live account in the lens. */
  creatorsWithAccounts: Set<string>;
  /** Every scanned copy id → its video's representative id. */
  representativeByPostId: Map<string, string>;
}

/**
 * Load the evaluator's inputs for one lens. `accountWhere` is the caller's
 * account universe (org-canonical for alerts, every live account for the
 * email); `postWhere` adds the lens's row filter (e.g. the brand lens's
 * `markedIrrelevantAt: null`). Four queries, whatever the creator count:
 * accounts, the windowed scan, the lifetime scan, one snapshot read.
 */
export async function loadCreatorTrendInputs({
  accountWhere,
  postWhere = {},
  now,
}: {
  accountWhere: Prisma.ConnectedAccountWhereInput;
  postWhere?: Prisma.PlatformPostWhereInput;
  now: Date;
}): Promise<CreatorTrendInputs> {
  const accounts = await prisma.connectedAccount.findMany({
    where: accountWhere,
    select: { id: true, userId: true },
  });
  const creatorByAccount = new Map(accounts.map((a) => [a.id, a.userId]));

  const posts = await prisma.platformPost.findMany({
    where: {
      connectedAccount: accountWhere,
      postedAt: { gte: utcDaysAgo(TREND_SCAN_DAYS_AGO, now) },
      mediaType: { in: VIDEO_MEDIA_TYPES },
      ...postWhere,
    },
    select: TREND_VIDEOS_SELECT,
  });

  const lifetimeRows = await prisma.platformPost.findMany({
    where: {
      connectedAccountId: { in: accounts.map((a) => a.id) },
      mediaType: { in: VIDEO_MEDIA_TYPES },
      ...postWhere,
    },
    select: LIFETIME_VIDEOS_SELECT,
  });

  const groupsByCreator = groupVideosByCreator(posts);
  const copyIds = priorCohortCopyIds(groupsByCreator, now);
  // ONE batched read: each copy's latest snapshot at or before now − 7d.
  // Bounded below at now − 15d (the cohort is ≤ 14 days old), so Prisma's
  // in-memory `distinct` never grows with a post's whole history.
  const snapshots = copyIds.length === 0 ? [] : await prisma.postViewSnapshot.findMany({
    where: {
      platformPostId: { in: copyIds },
      capturedAt: {
        gte: new Date(now.getTime() - 15 * DAY_MS),
        lte: new Date(now.getTime() - 7 * DAY_MS),
      },
    },
    orderBy: [{ platformPostId: "asc" }, { capturedAt: "desc" }],
    distinct: ["platformPostId"],
    select: { platformPostId: true, views: true },
  });
  const priorViewsByCopy = new Map(snapshots.map((s) => [s.platformPostId, s.views]));

  return {
    postsByCreator: new Map(
      [...groupsByCreator].map(([id, groups]) => [id, toTrendPostInputs(groups, priorViewsByCopy, now)]),
    ),
    lifetimeByCreator: lifetimeVideosByCreator(lifetimeRows, creatorByAccount),
    creatorsWithAccounts: new Set(accounts.map((a) => a.userId)),
    representativeByPostId: representativeByPostId(groupsByCreator),
  };
}
