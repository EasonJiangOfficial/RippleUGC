/**
 * Brand dashboard — CREATOR-SHARE rollups (all-time, per creator).
 *
 * Server-only: imports `prisma`. Feeds the brand dashboard's creator-share
 * donut band ("Top 10 Creators + Others"): video counts, de-duped total
 * views, engagement, and RAW per-platform views — each split BY CREATOR
 * (unlike the Content band's donuts, which split by platform).
 *
 * Brand scope (#244 leak guard): every post is sourced ONLY from accounts on
 * THIS brand's campaigns (`connectedAccount.campaign.brandId ===
 * scopeBrandId`), so a creator shared with another brand never exposes that
 * brand's posts here.
 *
 * Dedup conventions (see {@link CreatorShareRollup}):
 *  - `videos` / `totalViews`: same-video groups and their best copies, using
 *    the shared creator counting rule (identical to the Videos card).
 *  - `viewsByPlatform`: per-platform sums — a platform donut counts that
 *    platform's posts, cross-posts included. One `groupSameVideo` clip (the
 *    same identity the totals use: provider twins, same-permalink rail pairs)
 *    counts once, at its best copy: per creator for `viewsByPlatform` and
 *    `engagement`, brand-wide for `postsByPlatform`.
 *  - `engagement`: likes + comments over every clip (each platform's
 *    interactions are distinct events).
 *
 * Output order is TOTAL and deterministic (totalViews desc, videos desc,
 * creatorId asc) so the client's color assignment is stable between fetches.
 */
import { countMemberViewStats, type CountablePlatformPost } from "@/lib/brand-view-stats";
import { SAME_VIDEO_SELECT, groupSameVideoRows } from "@/lib/org/same-video-rows";
import { prisma } from "@/lib/prisma";
import type {
  CreatorSharePlatform,
  CreatorShareRollup,
  CreatorSharesData,
} from "@/lib/community/dashboard-types";

/** Raw rows retain every grouping edge until the shared rule groups them. */
export type CreatorSharePostRow = CountablePlatformPost;

/** A fresh all-zero per-platform record (never share one mutable instance). */
function zeroByPlatform(): Record<CreatorSharePlatform, number> {
  return { INSTAGRAM: 0, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0 };
}

/** Per-creator accumulator during the rollup. */
interface CreatorAgg {
  creatorId: string;
  engagement: number;
  viewsByPlatform: Record<CreatorSharePlatform, number>;
}

/**
 * Pure rollup: posts → per-creator {@link CreatorShareRollup}s + brand-wide
 * per-platform post counts. Creators with zero rows are omitted (they have no
 * share of anything). Ordered totalViews desc, videos desc, creatorId asc.
 *
 * @param rows     normalized brand-scoped posts.
 * @param nameById creator display names; missing ids resolve to `null`.
 */
export function rollupCreatorShares(
  rows: readonly CreatorSharePostRow[],
  nameById: ReadonlyMap<string, string | null>,
): CreatorSharesData {
  const postsByPlatform = zeroByPlatform();
  // Videos / totalViews count EVERY row (a Snapchat copy can be a video's
  // best copy, or its only one), matching the Videos card. Only the
  // per-platform breakdown below skips platforms the chart has no slot for.
  const stats = countMemberViewStats(rows, { orgWide: false }).byCreator;
  const supportedRows = rows.filter((r) => Object.prototype.hasOwnProperty.call(postsByPlatform, r.platform));
  const byCreator = new Map<string, CreatorAgg>();
  for (const creatorId of stats.keys()) {
    byCreator.set(creatorId, { creatorId, engagement: 0, viewsByPlatform: zeroByPlatform() });
  }

  // The breakdown uses the totals' identity: one groupSameVideo CLIP is one
  // platform post (provider twins and same-permalink rail pairs collapse to
  // their most-viewed copy). Brand-wide, a collab two creators share is one post.
  // ponytail: this brand-wide grouping is a second pass over every row (the
  // org-wide cost countMemberViewStats skips: ~1.35 s / +170 MB at 100k rows);
  // fine at one brand's row count. Upgrade: count distinct clip keys instead.
  for (const g of groupSameVideoRows(supportedRows)) {
    for (const c of g.clips) postsByPlatform[c.platform as CreatorSharePlatform] += 1;
  }

  const rowsByCreator = new Map<string, CreatorSharePostRow[]>();
  for (const r of supportedRows) {
    const list = rowsByCreator.get(r.connectedAccount.userId) ?? [];
    list.push(r);
    rowsByCreator.set(r.connectedAccount.userId, list);
  }
  for (const [creatorId, list] of rowsByCreator) {
    const agg = byCreator.get(creatorId)!;
    // Per-platform views + engagement: each clip once, at its best copy.
    for (const g of groupSameVideoRows(list)) {
      for (const c of g.clips) {
        agg.viewsByPlatform[c.platform as CreatorSharePlatform] += c.viewCount;
        agg.engagement += c.likeCount + c.commentCount;
      }
    }
  }

  const creators: CreatorShareRollup[] = [...byCreator.values()].map((a) => ({
    creatorId: a.creatorId,
    name: nameById.get(a.creatorId) ?? null,
    videos: stats.get(a.creatorId)!.videosPosted,
    totalViews: stats.get(a.creatorId)!.totalViews,
    engagement: a.engagement,
    viewsByPlatform: a.viewsByPlatform,
  }));

  creators.sort((a, b) => {
    if (b.totalViews !== a.totalViews) return b.totalViews - a.totalViews;
    if (b.videos !== a.videos) return b.videos - a.videos;
    return a.creatorId < b.creatorId ? -1 : a.creatorId > b.creatorId ? 1 : 0;
  });

  return { creators, postsByPlatform };
}

/**
 * All-time creator-share rollups for a brand.
 *
 * @param memberIds    the brand's member creator ids (already brand-resolved).
 * @param identities   `{creatorId, name}` for legend labels; creators missing
 *                     here still roll up (name null).
 * @param scopeBrandId BRAND scope — pins every post to this brand's campaign
 *                     accounts (#244). Omit only in pure rollup tests.
 * @param window       optional postedAt bounds. Omit for all-time so
 *                     null-postedAt legacy rows remain included.
 */
export async function aggregateCreatorShares(
  memberIds: readonly string[],
  identities: ReadonlyArray<{ creatorId: string; name: string | null }>,
  scopeBrandId?: string,
  window?: { gte?: Date; lte?: Date },
): Promise<CreatorSharesData> {
  if (memberIds.length === 0) {
    return { creators: [], postsByPlatform: zeroByPlatform() };
  }

  const postedAtFilter =
    window?.gte || window?.lte
      ? {
          postedAt: {
            ...(window.gte ? { gte: window.gte } : {}),
            ...(window.lte ? { lte: window.lte } : {}),
          },
        }
      : {};

  const rows: CreatorSharePostRow[] = (
    await prisma.platformPost.findMany({
      where: {
        connectedAccount: {
          userId: { in: [...memberIds] },
          disconnectedAt: null,
          // BRAND scope: pin to THIS brand's campaign accounts (#244).
          ...(scopeBrandId ? { campaign: { brandId: scopeBrandId } } : {}),
        },
        ...postedAtFilter,
      },
      select: SAME_VIDEO_SELECT,
    })
  );

  const nameById = new Map(identities.map((m) => [m.creatorId, m.name]));
  return rollupCreatorShares(rows, nameById);
}
