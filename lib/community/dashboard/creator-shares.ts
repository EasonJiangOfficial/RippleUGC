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
 *  - `videos` / `totalViews`: de-duped per UnifiedVideo (one cross-posted
 *    video = one video; its reach counts once, on its best-viewed copy) —
 *    identical to `aggregateTopCreators`.
 *  - `viewsByPlatform`: RAW per-platform sums — a platform donut counts that
 *    platform's posts, cross-posts included.
 *  - `engagement`: raw likes + comments over every row (each platform's
 *    interactions are distinct events).
 *
 * Output order is TOTAL and deterministic (totalViews desc, videos desc,
 * creatorId asc) so the client's color assignment is stable between fetches.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type {
  CreatorSharePlatform,
  CreatorShareRollup,
  CreatorSharesData,
} from "@/lib/community/dashboard-types";

/** Columns the creator-share read selects — metric/dedup/identity fields. */
const CREATOR_SHARES_SELECT = {
  platform: true,
  viewCount: true,
  likeCount: true,
  commentCount: true,
  connectedAccount: { select: { userId: true } },
  unifiedVideoLink: { select: { unifiedVideoId: true } },
} satisfies Prisma.PlatformPostSelect;

type RawRow = Prisma.PlatformPostGetPayload<{
  select: typeof CREATOR_SHARES_SELECT;
}>;

/** Normalized post row for the rollup (exported for pure rollup tests). */
export interface CreatorSharePostRow {
  platform: CreatorSharePlatform;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  creatorId: string;
  unifiedVideoId: string | null;
}

function toPostRow(p: RawRow): CreatorSharePostRow {
  return {
    platform: p.platform as CreatorSharePlatform,
    viewCount: p.viewCount ?? 0,
    likeCount: p.likeCount ?? 0,
    commentCount: p.commentCount ?? 0,
    creatorId: p.connectedAccount.userId,
    unifiedVideoId: p.unifiedVideoLink?.unifiedVideoId ?? null,
  };
}

/** A fresh all-zero per-platform record (never share one mutable instance). */
function zeroByPlatform(): Record<CreatorSharePlatform, number> {
  return { INSTAGRAM: 0, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0 };
}

/** Per-creator accumulator during the rollup. */
interface CreatorAgg {
  creatorId: string;
  /** Distinct UnifiedVideo ids (cross-posted video = one video). */
  unified: Set<string>;
  standaloneVideos: number;
  /** Standalone posts contribute their raw views to the de-duped total. */
  standaloneViews: number;
  /** Best (max) views per UnifiedVideo — the de-dup for `totalViews`. */
  bestViewsByVideo: Map<string, number>;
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
  const byCreator = new Map<string, CreatorAgg>();

  for (const r of rows) {
    // A platform this chart has no slot for (SNAPCHAT, or anything newer) is
    // skipped whole: `+= 1` on a missing key is NaN, and NaN spreads to totals.
    if (!Object.prototype.hasOwnProperty.call(postsByPlatform, r.platform)) continue;
    postsByPlatform[r.platform] += 1;

    let agg = byCreator.get(r.creatorId);
    if (!agg) {
      agg = {
        creatorId: r.creatorId,
        unified: new Set<string>(),
        standaloneVideos: 0,
        standaloneViews: 0,
        bestViewsByVideo: new Map<string, number>(),
        engagement: 0,
        viewsByPlatform: zeroByPlatform(),
      };
      byCreator.set(r.creatorId, agg);
    }

    // RAW per-platform views + engagement: every row counts.
    agg.viewsByPlatform[r.platform] += r.viewCount;
    agg.engagement += r.likeCount + r.commentCount;

    // De-duped videos + total views: a UnifiedVideo counts once, on its
    // best-viewed copy; standalone posts each count themselves.
    if (r.unifiedVideoId) {
      agg.unified.add(r.unifiedVideoId);
      const prev = agg.bestViewsByVideo.get(r.unifiedVideoId);
      if (prev === undefined || r.viewCount > prev) {
        agg.bestViewsByVideo.set(r.unifiedVideoId, r.viewCount);
      }
    } else {
      agg.standaloneVideos += 1;
      agg.standaloneViews += r.viewCount;
    }
  }

  const creators: CreatorShareRollup[] = [...byCreator.values()].map((a) => {
    let totalViews = a.standaloneViews;
    for (const v of a.bestViewsByVideo.values()) totalViews += v;
    return {
      creatorId: a.creatorId,
      name: nameById.get(a.creatorId) ?? null,
      videos: a.unified.size + a.standaloneVideos,
      totalViews,
      engagement: a.engagement,
      viewsByPlatform: a.viewsByPlatform,
    };
  });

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
      select: CREATOR_SHARES_SELECT,
    })
  ).map(toPostRow);

  const nameById = new Map(identities.map((m) => [m.creatorId, m.name]));
  return rollupCreatorShares(rows, nameById);
}
